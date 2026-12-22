const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDocIndexService } = require('../electron/services/docIndexService.cjs');
const { resolvePythonRuntime } = require('../electron/services/business/pythonBridge.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-index-browse-batch-'));
  const app = path.join(root, 'app');
  fs.mkdirSync(app);
  fs.writeFileSync(path.join(app, 'catalog.py'), String.raw`
import sqlite3
from pathlib import Path, PureWindowsPath

STORED_ROOT = 'F:\\'
ROOT = Path.cwd() / 'sources'
PRIORITY = "CASE kind WHEN 'pdf' THEN 0 WHEN 'image' THEN 2 ELSE 1 END"

def connect(writable):
    assert not writable
    db = sqlite3.connect(':memory:')
    db.row_factory = sqlite3.Row
    db.executescript(r"""
        CREATE TABLE file(id INTEGER PRIMARY KEY, path TEXT UNIQUE, kind, size, mtime, present, sha256);
        CREATE VIEW source_file AS
            SELECT *, CASE WHEN sha256 IS NOT NULL THEN 's:' || sha256
                      ELSE 'f:' || id || ':' || mtime || ':' || size END AS identity
            FROM file WHERE present=1;
        CREATE TABLE document(id INTEGER PRIMARY KEY, identity, doc_type, subject_hint, pages, brief, expiry_date);
        CREATE TABLE document_alias(id INTEGER PRIMARY KEY, doc_id);
        INSERT INTO file VALUES
            (1,'F:\人员%_!\甲.pdf','pdf',10,11,1,'pdf'),
            (2,'F:\人员%_!\甲.png','image',10,11,1,'photo'),
            (3,'F:\人员%_!\证书\乙.png','image',10,11,1,'photo'),
            (4,'F:\人员%_!\已删除.png','image',10,11,0,'removed'),
            (5,'F:\人员ZZ!\外部.png','image',10,11,1,'photo'),
            (6,'F:\人员%_!其他\外部.png','image',10,11,1,'photo'),
            (7,'F:\人员%_!\甲同件预览.png','image',10,11,1,'pdf');
        INSERT INTO document VALUES
            (10,'s:pdf','营业执照','甲公司',3,'执照摘要',NULL),
            (20,'s:photo','人员证书','甲',NULL,'证书摘要','2030-01'),
            (30,'s:removed','人员证书','乙',NULL,'已删除摘要',NULL);
        INSERT INTO document_alias VALUES (99,20);
    """)
    return db

def actual_path(stored):
    return str(ROOT.joinpath(*PureWindowsPath(stored).relative_to(STORED_ROOT).parts))

def candidate_path(stored, size, mtime):
    assert (size, mtime) == (10, 11)
    if stored.endswith('甲.png'):
        raise OSError('preferred copy is offline')
    return actual_path(stored)
`);
  fs.writeFileSync(path.join(app, 'docidx.py'), `
from catalog import actual_path

CONFIG = {}

def search(db, args):
    assert db.execute('PRAGMA query_only').fetchone()[0] == 1
    row = db.execute("SELECT path FROM source_file WHERE id=1").fetchone()
    return [dict(doc_id=10, brief='执照摘要', sample_path=actual_path(row['path']))]

def document(db, doc_id):
    return db.execute("""
        SELECT * FROM document WHERE id=coalesce((SELECT doc_id FROM document_alias WHERE id=?),?)
    """, (doc_id, doc_id)).fetchone()

def info(db, args):
    assert db.execute('PRAGMA query_only').fetchone()[0] == 1
    if args.doc_id == 50:
        return dict(doc_id=50, doc_type='标书方案', subject='历史方案', copies=[],
                    evidence=[{'text':'施工准备'},{'text':'质量控制：检查材料。'},{'text':'工期安排'}])
    return dict(doc_id=args.doc_id, doc_type='人员证书', copies=[], evidence=[])

def sources(db, identity):
    return db.execute('SELECT * FROM source_file WHERE identity=? ORDER BY id', (identity,)).fetchall()
`);
  fs.writeFileSync(path.join(app, 'media.py'), `
from contextlib import contextmanager
from pathlib import Path
from PIL import Image
import pymupdf

@contextmanager
def pdf_source(path, kind, ext, *, work_dir):
    assert kind == 'pdf' and ext == '.pdf'
    assert 'yibiao-doc-index-' in Path(work_dir).parent.name
    with pymupdf.open(path) as doc:
        yield doc

def pdf_image(pdf, page, edge):
    assert edge in (430,3600) and 1 <= page <= pdf.page_count
    pix = pdf[page-1].get_pixmap()
    return Image.frombytes('RGB', (pix.width, pix.height), pix.samples)

def read_image(path, edge):
    assert edge in (430,3600)
    return Image.open(path), 1

def montage(images, columns):
    width, height = images[0].size
    sheet = Image.new('RGB', (width * columns, height * ((len(images) + columns - 1) // columns)))
    for i, image in enumerate(images):
        sheet.paste(image, ((i % columns) * width, (i // columns) * height))
    return sheet
`);
  const service = createDocIndexService({ root, tempRoot: root });
  t.after(async () => {
    await service.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, app, service };
}

test('browses immediate entries and enriches search while sources are offline', async t => {
  const { service } = fixture(t);
  assert.equal((await service.health()).sourceMounted, false);
  const top = await service.browseDir({ limit: 1 });
  assert.deepEqual(top, { dirs: [{ name: '人员%_!', path: '人员%_!', file_count: 4 }], files: [] });
  const dir = await service.browseDir({ prefix: '人员%_!\\' });
  assert.deepEqual(dir.dirs, [{ name: '证书', path: '人员%_!/证书', file_count: 1 }]);
  assert.deepEqual(dir.files.map(({ doc_id, relative_path, page_count }) => [doc_id, relative_path, page_count]),
    [[10, '人员%_!/甲.pdf', 3], [20, '人员%_!/甲.png', 1]]);
  assert.equal(dir.files[1].expiry_date, '2030-01');
  assert.deepEqual(dir.files.map(file => file.kind), ['pdf', 'image']);
  assert.equal((await service.browseDir({ prefix: dir.dirs[0].path })).files[0].relative_path, '人员%_!/证书/乙.png');
  const [hit] = await service.search({ keyword: '执照' });
  assert.deepEqual([hit.file_name, hit.relative_path, hit.brief], ['甲.pdf', '人员%_!/甲.pdf', '执照摘要']);
  await assert.rejects(service.batchSheet([{ doc_id: 10, page: 1 }]), /原件盘未挂载/);
});

test('composes ordered, numbered tiles and reports the copy used and requested ID', async t => {
  const { root, app, service } = fixture(t);
  execFileSync(process.env.YIBIAO_PYTHON || 'python', ['-B', '-X', 'utf8', '-c', [
    'from pathlib import Path', 'from PIL import Image', 'import pymupdf',
    'folder = Path("sources") / "人员%_!"', '(folder / "证书").mkdir(parents=True)',
    'Image.new("RGB", (60, 60), "yellow").save(folder / "证书" / "乙.png")',
    'with pymupdf.open() as doc:',
    '    for color in [(1,0,0), (0,1,0), (0,0,1)]:',
    '        page = doc.new_page(width=60, height=60)',
    '        page.draw_rect(page.rect, color=None, fill=color)',
    '    doc.save(folder / "甲.pdf")',
  ].join('\n')], { cwd: app, windowsHide: true });
  const items = [{ doc_id: 10, page: 3 }, { doc_id: 99, page: 1 }, { doc_id: 10, page: 1 }];
  const result = await service.batchSheet(items);
  assert.deepEqual(result.items, [
    { index: 1, ...items[0], file_name: '甲.pdf', relative_path: '人员%_!/甲.pdf' },
    { index: 2, ...items[1], file_name: '乙.png', relative_path: '人员%_!/证书/乙.png' },
    { index: 3, ...items[2], file_name: '甲.pdf', relative_path: '人员%_!/甲.pdf' },
  ]);
  assert.match(result.data, /^data:image\/png;base64,/);
  const input = Buffer.from(result.data.split(',')[1], 'base64');
  const output = execFileSync(process.env.YIBIAO_PYTHON || 'python', ['-B', '-c', `
import io, json, sys
from PIL import Image
with Image.open(io.BytesIO(sys.stdin.buffer.read())) as image:
    assert image.format == 'PNG'
    labels = [sum(max(image.getpixel((x, y))) < 128
                  for x in range(cx-50, cx+50) for y in range(top, top+62)) > 300
              for cx, top in [(300,0),(900,0),(300,122)]]
    print(json.dumps([image.size, [image.getpixel(p) for p in [(300,92),(900,92),(300,214)]], labels]))
`], { input, windowsHide: true });
  assert.deepEqual(JSON.parse(output), [[1200, 244], [[0, 0, 255], [255, 255, 0], [255, 0, 0]], [true, true, true]]);
  const mixed = await service.batchSheet([items[0], { doc_id: 10, page: 4 }, { doc_id: 99, page: 2 }, { doc_id: 30, page: 1 }]);
  assert.deepEqual(mixed.items.map(({index, doc_id, page}) => [index, doc_id, page]), [[1, 10, 3], [2, 99, 1]]);
  assert.deepEqual(mixed.skipped.map(({doc_id, page}) => [doc_id, page]), [[10, 4], [30, 1]]);
  assert.match(mixed.skipped[0].reason, /第 4 页超出总页数 3/);
  await assert.rejects(service.batchSheet([{ doc_id: 10, page: 4 }]), /没有可拼图.*总页数 3/);
  for (const [id, total] of [[10, 3], [99, 1]]) {
    const sheet = await service.sheet(id, 1, 12);
    assert.deepEqual([sheet.first_page, sheet.last_page, sheet.clamped, sheet.total_pages], [1, total, true, total]);
    assert.match(sheet.note, /截断/);
    assert.match(sheet.data, /^data:image\/png;base64,/);
  }
  await assert.rejects(service.sheet(10, 4, 12), /第 4 页超出总页数 3/);
  await assert.rejects(service.render(10, 4), /第 4 页超出总页数 3/);
  const scratch = fs.readdirSync(root).filter(name => name.startsWith('yibiao-doc-index-'));
  assert.equal(scratch.length, 1);
  assert.deepEqual(fs.readdirSync(path.join(root, scratch[0])), []);
  assert.equal((await service.batchSheet([items[0]])).items[0].index, 1);
  const six = await service.batchSheet([...items, ...items]);
  assert.deepEqual(six.items.map(item => item.index), [1, 2, 3, 4, 5, 6]);
  fs.writeFileSync(path.join(app, 'sources', '人员%_!', '证书', '乙.png'), 'corrupted image');
  const damaged = await service.batchSheet([items[1], items[0]]);
  assert.deepEqual(damaged.items.map(({index, doc_id}) => [index, doc_id]), [[1, 10]]);
  assert.deepEqual(damaged.skipped.map(({doc_id, page}) => [doc_id, page]), [[99, 1]]);
  assert.ok(damaged.skipped[0].reason);
});

test('validates arguments and forwards the final abort option', async t => {
  const { service } = fixture(t);
  for (const prefix of ['../人员', 'D:\\人员', '/人员', '人员/../其他']) {
    await assert.rejects(service.browseDir({ prefix }), /相对路径/);
  }
  await assert.rejects(service.browseDir({ limit: 0 }), /条数/);
  await assert.rejects(service.batchSheet([]), /候选页/);
  await assert.rejects(service.batchSheet(Array(7).fill({ doc_id: 10, page: 1 })), /1 至 6/);
  await assert.rejects(service.batchSheet([{ doc_id: 0, page: 1 }]), /材料编号/);
  await assert.rejects(service.batchSheet([{ doc_id: 1, page: 0 }]), /页码/);
  const options = { signal: AbortSignal.abort() };
  await assert.rejects(service.browseDir({}, options), { name: 'AbortError' });
  await assert.rejects(service.batchSheet([{ doc_id: 10, page: 1 }], options), { name: 'AbortError' });
});

test('Codex CLI uses read-only SELECT, lists directories, writes numbered sheets and audits only full renders', t => {
  const {root, app} = fixture(t);
  const workspace = path.join(root, 'workspace');
  for (const folder of ['inputs','tools','work']) fs.mkdirSync(path.join(workspace,folder), {recursive:true});
  const services = path.resolve(__dirname, '../electron/services');
  for (const script of ['codex/doc_tools.py', 'docIndexReader.py']) {
    fs.copyFileSync(path.join(services, script), path.join(workspace, 'tools', path.basename(script)));
  }
  fs.writeFileSync(path.join(workspace,'inputs','env.json'), JSON.stringify({docIndexRoot:root}));
  // The mock uses the same SQLite/browse schema as docIndexReader, but the SQL
  // CLI targets a real on-disk database opened mode=ro.
  const { python } = resolvePythonRuntime();
  execFileSync(python,['-X','utf8','-c',`
import sqlite3, sys
from pathlib import Path
from PIL import Image
import pymupdf
with sqlite3.connect(sys.argv[1]) as db:
    db.execute('create table document(id)')
    db.execute('insert into document values (123)')
    db.execute('insert into document values (456)')
folder = Path('sources') / '人员%_!'
(folder / '证书').mkdir(parents=True)
Image.new('RGB',(80,80),'yellow').save(folder / '证书' / '乙.png')
with pymupdf.open() as doc:
    doc.new_page()
    doc.save(folder / '甲.pdf')
`, path.join(root,'documents.sqlite3')],{cwd:app});
  const media = path.join(app,'media.py');
  fs.writeFileSync(media, fs.readFileSync(media,'utf8')
    .replace("assert 'yibiao-doc-index-' in Path(work_dir).parent.name", "assert Path(work_dir).parent.name == 'tmp'")
    .replace("and edge == 430", "and edge in (430,3600)"));
  const work = path.join(workspace,'work');
  const cli = (command, args) => JSON.parse(execFileSync(python,
    ['-B','-X','utf8',path.join(workspace,'tools','doc_tools.py'),command,JSON.stringify(args)],{cwd:app}));
  const before = fs.readFileSync(path.join(root,'documents.sqlite3'));
  assert.deepEqual(cli('excerpt', { doc_id: 50, keyword: '质量控制', max_chars: 4 }),
    { doc_id: 50, label: '历史方案', text: '质量控制' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(work, 'excerpt-audit.jsonl'), 'utf8')),
    { doc_id: 50, keyword: '质量控制' });
  assert.throws(() => cli('excerpt', { doc_id: 20 }), { status: 1 });
  const limited = cli('sql',{query:'WITH ids AS (SELECT id FROM document) SELECT * FROM ids ORDER BY id',limit:1});
  assert.deepEqual(limited.rows,[{id:123}]);
  assert.equal(limited.truncated,true);
  assert.match(limited.hint,/limit=1.*WHERE/);
  assert.equal(cli('sql',{query:'SELECT id FROM document'}).hint,undefined);
  for (const query of ['DELETE FROM document','WITH a AS (SELECT 1) DELETE FROM document',
    'SELECT id FROM document; DROP TABLE document','SELECT load_extension(?)']) {
    assert.throws(() => cli('sql',{query,params:query.endsWith('(?)')?['disabled']:[]}), {status:1});
  }
  assert.deepEqual(fs.readFileSync(path.join(root,'documents.sqlite3')), before);
  assert.equal(cli('browse',{}).dirs[0].path,'人员%_!');
  assert.equal(cli('browse',{prefix:'人员%_!/证书'}).files[0].doc_id,20);
  assert.equal(cli('search',{keyword:'执照'})[0].file_name, '甲.pdf');
  const items = [{doc_id:10,page:1},{doc_id:20,page:1}];
  const batch = cli('batch-sheet',{items:[...items,...items,...items]});
  assert.equal(batch.legend[1],'[2] doc_id=20 | 人员%_!/证书/乙.png | P1');
  assert.equal(fs.readFileSync(path.join(work,batch.path)).subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  const partial = cli('batch-sheet',{items:[items[0], {doc_id:10,page:2}, {doc_id:20,page:9}, ...Array(4).fill(items[0])]});
  assert.equal(partial.truncated,true);
  assert.equal(partial.total_requested,7);
  assert.match(partial.note,/前 6 项/);
  assert.equal(partial.items.length,5);
  assert.deepEqual(partial.skipped.map(({doc_id,page}) => [doc_id,page]),[[10,2]]);
  assert.equal(partial.legend[1],'[2] doc_id=20 | 人员%_!/证书/乙.png | P1');
  assert.throws(() => cli('batch-sheet',{items:[{doc_id:10,page:2}]}), {status:1});
  assert.equal(fs.existsSync(path.join(work,'render-audit.jsonl')),false);
  const rendered = cli('render',{doc_id:20,page:5});
  assert.equal(rendered.view_path, rendered.path, 'small renders are reused without recompression');
  assert.deepEqual([rendered.first_page,rendered.last_page,rendered.clamped,rendered.total_pages],[1,1,true,1]);
  assert.match(rendered.note,/第 1 页/);
  const audit = JSON.parse(fs.readFileSync(path.join(work,'render-audit.jsonl'),'utf8'));
  assert.equal(audit.path,rendered.path);
  assert.equal(audit.doc_id,20);
  assert.equal(audit.page,1);
  assert.match(audit.sha256,/^[0-9a-f]{64}$/u);

  // Use distinct halves to verify that crop coordinates select the intended region.
  execFileSync(python, ['-X', 'utf8', '-c', [
    'from pathlib import Path', 'from PIL import Image',
    'im = Image.new("RGB", (3200, 1600), "red")',
    'im.paste((0, 0, 255), (1600, 0, 3200, 1600))',
    'im.save(Path("sources") / "人员%_!" / "证书" / "乙.png")',
  ].join('; ')], {cwd:app});
  const full = cli('render', {doc_id:20, page:1});
  assert.equal(full.view_path, full.path.replace('.png', '.view.jpg'));
  const crop = cli('view-prep', {path: full.path, max_edge: 800, crop: [0.5, 0, 1, 1]});
  assert.deepEqual([crop.width, crop.height], [800, 800]);
  assert.equal(crop.bytes, fs.statSync(path.join(work, crop.path)).size);
  const scaled = cli('view-prep', {path: full.path, max_edge: 9999});
  assert.deepEqual([scaled.width, scaled.height], [2400,1200]);
  assert.throws(() => cli('view-prep', {path: '../inputs/env.json'}), {status:1});
  assert.throws(() => cli('view-prep', {path: full.path, crop: [0.5,0,0.5,1]}), {status:1});
  execFileSync(python, ['-X','utf8','-c', [
    'from PIL import Image', 'from pathlib import Path', 'import sys, json, hashlib',
    'raw, view, crop = [Image.open(p) for p in sys.argv[1:4]]',
    'assert (raw.format, raw.size) == ("PNG", (3200, 1600))',
    'assert (view.format, view.mode, view.size) == ("JPEG", "RGB", (1600, 800))',
    'r, g, b = crop.getpixel((400, 400))', 'assert r < 10 and g < 10 and b > 245',
    'audit = json.loads(Path(sys.argv[4]).read_text().splitlines()[-1])',
    'assert audit["sha256"] == hashlib.sha256(Path(sys.argv[1]).read_bytes()).hexdigest()',
  ].join('; '), ...[full.path, full.view_path, crop.path, 'render-audit.jsonl'].map(p => path.join(work,p))]);
});
