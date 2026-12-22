const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDocIndexService } = require('../electron/services/docIndexService.cjs');

const installed = 'D:/doc-index/app';
const available = process.platform === 'win32' && ['docidx.py', 'media.py'].every(file =>
  fs.existsSync(path.join(installed, file)));

// The reader imports catalog first from its temporary cwd. Never import the
// installation's catalog (which loads production config and database paths).
const catalog = `
import os, sqlite3, sys, tempfile
from pathlib import Path

HOME = Path(__file__).resolve().parent
DATA = HOME.parent
ROOT = DATA / 'sources'
PDF = ROOT / 'sample.pdf'
SCRATCH = DATA / 'scratch'
DEFAULT = DATA / 'unused-render-dir'
CONFIG = {'render_dir': str(DEFAULT)}
PRIORITY = 'id'
if not sys.dont_write_bytecode or Path.cwd().resolve() != HOME:
    raise RuntimeError('expected isolated cwd and -B')
tempfile.tempdir = str(SCRATCH)
WORKER_SCRATCH = Path(sys.argv[1]).resolve()
if WORKER_SCRATCH.parent != SCRATCH:
    raise RuntimeError('worker scratch must be isolated')
created = set()

def guard(event, args):
    if event == 'sqlite3.connect' and args[0] != ':memory:':
        raise RuntimeError('only in-memory SQLite allowed')
    if event in ('tempfile.mkdtemp', 'os.mkdir'):
        folder = Path(args[0]).resolve()
        if folder != WORKER_SCRATCH and folder.parent != WORKER_SCRATCH:
            raise RuntimeError('unexpected preview directory')
        if event == 'tempfile.mkdtemp':
            created.add(folder)
    if event == 'open' and not isinstance(args[0], int):
        writing = args[2] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC)
        if not writing and not str(args[0]).endswith('.png'):
            return
        target = Path(args[0]).resolve()
        if writing and (target.parent not in created or target.suffix != '.png'):
            raise RuntimeError('unexpected preview write')
        if not writing and target.parent in created and (DATA / 'fail-read').exists() and target.stat().st_size:
            raise RuntimeError('injected PNG read failure')

sys.addaudithook(guard)

def connect(writable=False):
    if writable:
        raise RuntimeError('writable catalog requested')
    db = sqlite3.connect(':memory:')
    db.row_factory = sqlite3.Row
    db.executescript('''
        CREATE TABLE document(id, identity);
        CREATE TABLE document_alias(id, doc_id);
        CREATE TABLE source_file(id, identity, kind, path, size, mtime);
        INSERT INTO document VALUES (17, 'fixture');
    ''')
    stat = PDF.stat()
    db.execute("INSERT INTO source_file VALUES (1,'fixture','pdf',?,?,?)",
               (PDF.name, stat.st_size, stat.st_mtime_ns))
    db.commit()
    db.execute('PRAGMA query_only=ON')
    return db

def actual_path(name):
    if name != PDF.name or PDF.resolve() != PDF:
        raise RuntimeError('unexpected document')
    return str(PDF)

def candidate_path(name, size, mtime):
    if docidx.CONFIG is CONFIG or CONFIG['render_dir'] != str(DEFAULT):
        raise RuntimeError('preview must copy the catalog configuration')
    if Path(docidx.CONFIG['render_dir']).resolve() not in created:
        raise RuntimeError('preview must use a fresh temporary directory')
    filename = actual_path(name)
    stat = PDF.stat()
    if (size, mtime) != (stat.st_size, stat.st_mtime_ns):
        raise RuntimeError('fixture modified')
    return filename

def output(data):
    raise RuntimeError('unexpected CLI call')

source = Path('${installed}').resolve()
sys.path.insert(0, str(source))
import docidx, media
for module in (docidx, media):
    if Path(module.__file__).resolve() != source / (module.__name__ + '.py') or module.CONFIG is not CONFIG:
        raise RuntimeError('unexpected preview module or configuration')
`;

test('真实 docidx 预览：高清与缩略图页序和尺寸，成功及异常后清理临时目录', {
  skip: available ? false : '未安装 D:/doc-index/app 下的 Windows docidx 和 media',
}, async t => {
  const temp = fs.realpathSync(os.tmpdir());
  const relative = path.relative(fs.realpathSync(path.dirname(installed)), temp);
  assert.ok(path.isAbsolute(relative) || relative.startsWith('..' + path.sep), '临时目录不得位于索引目录内');
  const root = fs.mkdtempSync(path.join(temp, 'docidx-preview-'));
  const app = path.join(root, 'app');
  const sources = path.join(root, 'sources');
  const scratch = path.join(root, 'scratch');
  fs.mkdirSync(scratch);
  fs.mkdirSync(app);
  fs.mkdirSync(sources);
  fs.writeFileSync(path.join(app, 'catalog.py'), catalog);
  const python = (code, input) => execFileSync('python', ['-B', '-X', 'utf8', '-c', code], {
    cwd: root, windowsHide: true, input, env: { ...process.env, TEMP: root, TMP: root, TMPDIR: root },
  });
  const pdf = python(`
import pymupdf, sys
with pymupdf.open() as doc:
    for color in [(1,0,0), (0,1,0), (0,0,1)]:
        page = doc.new_page(width=400, height=800)
        page.draw_rect(page.rect, color=None, fill=color)
    sys.stdout.buffer.write(doc.tobytes())
`);
  const filename = path.join(sources, 'sample.pdf');
  fs.writeFileSync(filename, pdf);
  const service = createDocIndexService({ root, tempRoot: scratch });
  t.after(async () => {
    await service.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });
  function assertClean() {
    for (const workerDir of fs.readdirSync(scratch)) {
      assert.deepEqual(fs.readdirSync(path.join(scratch, workerDir)), [], '预览临时目录及 PNG 应在返回前删除');
    }
    assert.equal(fs.existsSync(path.join(root, 'unused-render-dir')), false);
  }
  function check(result, first, last, size, colors) {
    assertClean();
    const { data, ...metadata } = result;
    assert.deepEqual(metadata, { doc_id: 17, first_page: first, last_page: last });
    assert.ok(data.startsWith('data:image/png;base64,'));
    const png = Buffer.from(data.split(',')[1], 'base64');
    const image = JSON.parse(python(`
import io, json, sys
from PIL import Image
with Image.open(io.BytesIO(sys.stdin.buffer.read()), formats=['PNG']) as image:
    count = ${colors.length}
    print(json.dumps([image.size, [image.getpixel(((2*i+1)*image.width//(2*count), image.height//2)) for i in range(count)]]))
`, png));
    assert.deepEqual(image, [size, colors]);
  }
  check(await service.render(17, 2), 2, 2, [1800, 3600], [[0,255,0]]);
  check(await service.sheet(17, 2, 3), 2, 3, [430, 430], [[0,255,0], [0,0,255]]);
  await assert.rejects(service.render(17, 4), /第 4 页超出总页数 3/);
  assertClean();
  fs.writeFileSync(path.join(root, 'fail-read'), '');
  await assert.rejects(service.sheet(17, 1, 2), /injected PNG read failure/);
  assertClean();
  assert.deepEqual(fs.readFileSync(filename), pdf);
  assert.deepEqual(fs.readdirSync(app), ['catalog.py']);
});
