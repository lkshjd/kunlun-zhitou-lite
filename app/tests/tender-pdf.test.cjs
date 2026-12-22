const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runPython } = require('../electron/services/business/pythonBridge.cjs');

const script = path.resolve(__dirname, '../electron/services/business/tenderPdf.py');
const packages = path.resolve(__dirname, '../resources/review-harness/site-packages');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), '招文 PDF-'));
const read = name => runPython(script, { path: path.join(folder, name) });

after(() => fs.rmSync(folder, { recursive: true, force: true }));
before(() => {
  execFileSync(process.env.YIBIAO_PYTHON || 'python', ['-B', '-X', 'utf8', '-c', `
import pymupdf as fitz
with fitz.open() as doc:
    page = doc.new_page()
    page.insert_text((50, 50), '招标公告', fontname='china-s')
    image = page.get_pixmap().tobytes('png')
    doc.new_page()
    doc.save('正文含空白页.pdf')
    scan = doc[1]
    scan.insert_image(scan.rect, stream=image)
    with fitz.open() as scanned:
        scanned.insert_pdf(doc, from_page=1, to_page=1)
        scanned.save('扫描件.pdf')
    page = doc.new_page()
    page.insert_text((50, 55), 'Pricing rules')
    for y in (80, 110, 140, 190):
        page.draw_line((40, y), (400, y))
    for x in (40, 160, 280, 400):
        page.draw_line((x, 110 if x == 280 else 80), (x, 190))
    for x, y, value in [(50,100,'Lot'), (170,100,'Prices'), (170,130,'Net'), (290,130,'Gross'),
                        (50,160,'Power'), (50,176,'station'), (170,160,'100.00'), (290,160,'106.00')]:
        page.insert_text((x,y), value)
    page.insert_text((50, 225), 'End of rules')
    page.set_cropbox(fitz.Rect(20, 20, 550, 780))
    doc.save('招标 文件.pdf')
`], { cwd: folder, windowsHide: true, env: { ...process.env, PYTHONPATH: packages } });
});

test('正文和合并表头、多行单元格按原页定位，不重复表内金额，不修改原件', async () => {
  const file = path.join(folder, '招标 文件.pdf');
  const original = fs.readFileSync(file);
  const result = await read('招标 文件.pdf');
  assert.equal(result.needsOcr, true);
  assert.match(result.text, /^【第1页】\n招标公告\n\n【第3页】\nPricing rules\n【表格1】/);
  assert.match(result.text, /Lot \| Prices \| *\n *\| Net \| Gross\nPower station \| 100\.00 \| 106\.00\nEnd of rules$/);
  assert.equal(result.text.match(/106\.00/g).length, 1);
  assert.deepEqual(fs.readFileSync(file), original);
});

test('正文夹空白页不触发 OCR', async () => {
  assert.deepEqual(await read('正文含空白页.pdf'), { text: '【第1页】\n招标公告' });
});

test('整份图片扫描件返回空字符串供 OCR 接管', async () => {
  assert.deepEqual(await read('扫描件.pdf'), { text: '' });
});

test('缺失文件报错，不伪装为扫描件', async () => {
  await assert.rejects(read('不存在.pdf'), /不存在/);
});
