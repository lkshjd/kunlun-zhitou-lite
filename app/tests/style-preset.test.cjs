const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createStylePresetStore, normalizeStyle } = require('../electron/services/export/styleStore.cjs');
const { applyTemplateStyle } = require('../electron/services/export/stylePreset.cjs');

const preset = { id: 'one', name: '个人模板', header: '单位甲', footer: '保密页脚', watermark: '内部 & <初稿>',
  page: { landscape: true, left: 25.4 }, body: { font: '仿宋', size: 14, indent: 2 }, headings: [{font:'楷体'}] };

test('旧模板填充新字段默认值，固定行距和标题缩进单独校验', () => {
  const style = normalizeStyle(preset);
  assert.equal(style.body.lineRule, 'multiple');
  assert.equal(style.body.line, 1.5);
  assert.deepEqual(style.headings.map(row => row.indent), [0, 0, 0, 0, 0, 0]);
  assert.equal(style.table.linePt, 0);
  assert.equal(style.table.center, false);
  assert.deepEqual(style.cover, { enabled: false, text: '', font: '黑体', size: 26, linePt: 28 });
  assert.equal(style.strictBlind, false);
  assert.equal(normalizeStyle({ body: { lineRule: 'exact', line: 120 } }).body.line, 120);
  assert.throws(() => normalizeStyle({ body: { lineRule: 'exact', line: 9 } }), /10 至 120/);
  assert.throws(() => normalizeStyle({ body: { line: 28 } }), /0.5 至 6/);
  assert.throws(() => normalizeStyle({ headings: [{ indent: 13 }] }), /0 至 12/);
});

test('个人模板按 ID 持久化、更新与删除；非法参数及损坏文件不覆盖', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'style-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = { getPath: key => { assert.equal(key, 'userData'); return dir; } };
  const store = createStylePresetStore(app);
  assert.deepEqual(store.list(), []);
  assert.equal(store.save(preset)[0].headings.length, 6);
  store.save({ ...preset, id: 'two', name: '副本' });
  assert.equal(store.save({ ...preset, name: '新版' }).length, 2);
  assert.deepEqual(createStylePresetStore(app).list().map(p => p.name), ['新版','副本']);
  assert.throws(() => store.save({ ...preset, page: { left: 120, right: 120 } }), /页边距/);
  assert.throws(() => store.save({ ...preset, blind: 'false' }));
  assert.deepEqual(store.remove('two').map(p => p.name), ['新版']);
  const file = path.join(dir, 'export-style-presets.json');
  fs.writeFileSync(file, '{');
  assert.throws(() => store.save(preset), /未覆盖/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
});

function python(code, input) {
  return execFileSync(process.env.YIBIAO_PYTHON || 'python', ['-B','-X','utf8','-c', `
import sys, io, json
from docx import Document
from docx.shared import Mm
${code}`], {input, windowsHide:true});
}
function fixture(hidden = false) {
  return python(`
d = Document()
d.core_properties.author = '原作者'
d.add_paragraph().add_run('原件正文').bold = True
d.paragraphs[0].runs[0].font.hidden = ${hidden ? 'True' : 'False'}
t = d.add_table(rows=2, cols=2)
t.cell(0,0).merge(t.cell(0,1)).text = '合并行'
s = d.sections[0]
s.left_margin = Mm(41)
s.header.paragraphs[0].text = '旧页眉'
s.first_page_header.paragraphs[0].text = '首页身份'
s.different_first_page_header_footer = True
s.footer.paragraphs[0].text = '旧页脚'
d.add_section()
b = io.BytesIO()
d.save(b)
sys.stdout.buffer.write(b.getvalue())`);
}
function inspect(buffer) {
  return JSON.parse(python(`
b = sys.stdin.buffer.read()
d = Document(io.BytesIO(b))
s = d.sections[0]
print(json.dumps(dict(body=d._element.body.xml.split('<w:sectPr')[0], sections=len(d.sections),
    margin=s.left_margin.mm, author=d.core_properties.author, header=s.header._element.xml,
    first=s.first_page_header._element.xml, footer=s.footer._element.xml,
    merged=d.tables[0].cell(0,0)._tc is d.tables[0].cell(0,1)._tc)))`, buffer));
}
test('商务标经真实 Python 桥保留原版式、合并表格、分节和共享页眉；暗标清除身份', async () => {
  const source = fixture();
  const before = inspect(source);
  const styled = await applyTemplateStyle(source, preset);
  const normal = inspect(styled);
  const again = inspect(await applyTemplateStyle(styled, { pageNumber: 'page' }));
  assert.equal(again.footer, normal.footer);
  const blind = inspect(await applyTemplateStyle(source, {...preset, blind:true}));
  for (const result of [normal, blind]) {
    assert.equal(result.body, before.body);
    assert.equal(result.sections, 2);
    assert.equal(result.margin, before.margin);
    assert.ok(result.merged);
    assert.match(result.footer, /PAGE.*NUMPAGES/s);
  }
  assert.equal(normal.author, '原作者');
  assert.equal(normal.header.match(/单位甲/g)?.length, 1);
  assert.match(normal.header, /旧页眉.*初稿/s);
  assert.match(normal.first, /首页身份.*单位甲/s);
  assert.match(normal.footer, /旧页脚.*保密页脚/s);
  assert.doesNotMatch(JSON.stringify(blind), /旧页眉|首页身份|旧页脚|原作者|单位甲|初稿|保密页脚/);
  await assert.rejects(applyTemplateStyle(fixture(true), {...preset, blind:true}), /隐藏内容/);
});
