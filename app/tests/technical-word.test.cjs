const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { createChapter, styleChapter, exportChapters } = require('../electron/services/technical/wordExport.cjs');
const builtinStyles = require('../electron/services/export/builtinStyles.json');

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
test('公共 Word 底座生成标准标题、目录域和不溢出的重复表头黑框表', async () => {
  const services = path.resolve(__dirname, '../electron/services/export');
  const source = `
import json, sys
from docx.oxml.ns import qn
from docx.shared import Mm
sys.path.insert(0, sys.argv[1])
from wordCore import (create_standard_document, apply_heading_level, add_toc_field, add_center_page_number,
                      ensure_table_grid_style, fit_table_width, property_node, section_width_twips)
doc = create_standard_document()
section = doc.sections[0]
for level in (1,2):
    apply_heading_level(doc, doc.add_paragraph('标题 ' + str(level)), level)
add_toc_field(doc, 2)
add_center_page_number(section)
table = doc.add_table(2, 2)
for i, column in enumerate(table.columns):
    column.width = Mm(160 if i == 0 else 80)
    for cell in column.cells: cell.width = column.width
property_node(table._tbl.tblPr, 'tblInd', w=600, type='dxa')
ensure_table_grid_style(table, center_table=True)
available = section_width_twips(section._sectPr)
fit_table_width(table, available, fixed=True)
styles = [doc.styles[key] for key in ('Normal','Heading 1','Heading 2')]
print(json.dumps(dict(
  fonts=[([s._element.rPr.rFonts.get(qn('w:' + k)) for k in ('ascii','hAnsi','eastAsia','cs')],
          s.font.size.pt, str(s.font.color.rgb), s._element.rPr.xpath('./w:szCs/@w:val'),
          any('theme' in attr.lower() for node in (s._element.rPr.rFonts,s._element.rPr.color) for attr in node.attrib)) for s in styles],
  headings=[(p.style.name,p._p.xpath('./w:pPr/w:outlineLvl/@w:val'),p.paragraph_format.keep_with_next)
            for p in doc.paragraphs[:2]],
  toc=doc.element.xpath('.//w:instrText/text()'), update=doc.settings.element.xpath('./w:updateFields/@w:val'),
  page=section.footer.paragraphs[0]._p.xpath('./w:fldSimple/@w:instr'),
  widths=[column.width.twips for column in table.columns], available=available,
  pref=table._tbl.xpath('./w:tblPr/w:tblW/@w:w'), indent=table._tbl.xpath('./w:tblPr/w:tblInd/@w:w'),
  fixed=table.autofit is False, align=int(table.alignment),
  borders=table._tbl.xpath('./w:tblPr/w:tblBorders/*/@w:val'),
  centered=table._tbl.xpath('.//w:vAlign/@w:val'), rows=[
    [row._tr.xpath('./w:trPr/w:tblHeader/@w:val'),row._tr.xpath('./w:trPr/w:cantSplit/@w:val')]
    for row in table.rows], repeat=ensure_table_grid_style(table, center_table=True))))
`;
  const { resolvePythonRuntime, pythonEnvironment, isolatedPathSetup } = require('../electron/services/business/pythonBridge.cjs');
  const {python, sitePackages} = resolvePythonRuntime();
  const value = JSON.parse(execFileSync(python, ['-B','-X','utf8','-c', isolatedPathSetup + source, services],
    {env:pythonEnvironment(sitePackages), windowsHide:true}));
  assert.deepEqual(value.fonts,[['宋体',12],['黑体',16],['黑体',14]].map(([font,size]) =>
    [Array(4).fill(font),size,'000000',[String(size * 2)],false]));
  assert.deepEqual(value.headings,[['Heading 1',['0'],true],['Heading 2',['1'],true]]);
  assert.deepEqual(value.toc,[' TOC \\o "1-2" \\h \\u ']);
  assert.deepEqual(value.update,['true']);
  assert.deepEqual(value.page,['PAGE']);
  assert.equal(value.widths[0] + value.widths[1], value.available);
  assert.ok(value.widths[0] > value.widths[1]);
  assert.deepEqual(value.pref,[String(value.available)]);
  assert.deepEqual(value.indent,['0']);
  assert.equal(value.fixed,true);
  assert.equal(value.align,1);
  assert.deepEqual(value.borders,Array(6).fill('single'));
  assert.deepEqual(value.centered,Array(4).fill('center'));
  assert.deepEqual(value.rows,[[['1'],['1']],[['0'],['1']]]);
  assert.deepEqual(value.repeat,[false,0]);
});

function word(buffer, code) {
  return execFileSync(process.env.YIBIAO_PYTHON || 'python', ['-B', '-X', 'utf8', '-c', `
import base64, sys, json
from io import BytesIO
from docx import Document
from docx.shared import Mm
from docx.oxml.ns import qn
d = Document(BytesIO(sys.stdin.buffer.read()))
${code}`], { input: buffer, windowsHide: true });
}

function edited(buffer) {
  return word(buffer, `
d.paragraphs[0].add_run('旧标题尾巴')
p = d.add_paragraph()
p.add_run('加粗').bold = True
p.add_run('斜体').italic = True
d.add_picture(BytesIO(base64.b64decode('${png}')), width=Mm(15))
t = d.add_table(rows=2, cols=2)
t.cell(0,0).merge(t.cell(0,1)).text = '合并表头'
t.cell(1,0).text = '表格数据'
d.sections[0].header.paragraphs[0].text = '原单位'
d.sections[0].left_margin = Mm(38.1)
d.core_properties.author = '原作者'
out = BytesIO()
d.save(out)
sys.stdout.buffer.write(out.getvalue())`);
}

function read(buffer) {
  assert.ok(Buffer.isBuffer(buffer));
  return JSON.parse(word(buffer, `
ps = d.paragraphs
def summary(p):
    ids = p._p.xpath('./w:pPr/w:numPr/w:numId/@w:val')
    if ids:
        assert d.part.numbering_part.element.xpath('./w:num[@w:numId="%s"]' % ids[0])
    return dict(text=p.text, style=p.style.name, num=ids,
        level=p._p.xpath('./w:pPr/w:numPr/w:ilvl/@w:val'),
        font=p.runs[0].font.name if p.runs else None,
        rich=[(r.bold, r.italic) for r in p.runs])
print(json.dumps(dict(paragraphs=[summary(p) for p in ps],
    images=[base64.b64encode(d.part.related_parts[r].blob).decode() for r in d.element.xpath('.//a:blip/@r:embed')],
    tables=[dict(merged=t.cell(0,0)._tc is t.cell(0,1)._tc, text=t.cell(1,0).text,
        repeat=t.rows[0]._tr.xpath('./w:trPr/w:tblHeader/@w:val')) for t in d.tables],
    margins=[s.left_margin.twips for s in d.sections],
    headers=[s.header._element.xml for s in d.sections], footer=d.sections[-1].footer._element.xml,
    toc=d.element.xpath('.//w:instrText/text()'), entries=d.element.xpath('.//w:sdt//w:t/text()'),
    author=d.core_properties.author,
    numbering=d.part.numbering_part.element.xpath('.//w:lvlText/@w:val'))))`));
}

test('新建原生 DOCX：段落、空章、六级标题，单章不产生目录或封面', async () => {
  const doc = read(await createChapter({ title:'工程 & <范围>', level:6, text:'甲\r\n乙\n\n丙', stylePreset:{toc:true} }));
  assert.deepEqual(doc.paragraphs.map(p => p.text), ['工程 & <范围>', '甲', '乙', '', '丙']);
  assert.equal(doc.paragraphs[0].style, 'Heading 6');
  assert.deepEqual(doc.toc, []);
  const empty = read(await createChapter({ title:'空章', level:1, text:'' }));
  assert.deepEqual(empty.paragraphs.map(p => p.text), ['空章', '']);
});

test('单章创建和重排都同步标题与正文的内置样式，保留可编辑结构', async () => {
  const preset = builtinStyles.find(row => row.id === 'builtin-blind-standard');
  const chapter = { title:'施工 组织', level:1,
    text:['## 质量 控制', '', '**正文** 内容', '', '| 表 头 | 数值 |', '| --- | --- |', '| 试验 | 5 |'].join('\n') };
  const original = await createChapter(chapter);
  assert.equal(await styleChapter(original), original);
  const fresh = await createChapter({ ...chapter, stylePreset:preset });
  const restyled = await styleChapter(original, preset);
  const inspect = buffer => JSON.parse(word(buffer, `
def typography(owner, props):
    font = owner.font
    names = [props.rFonts.get(qn('w:' + attr)) for attr in ('ascii', 'hAnsi', 'eastAsia')]
    theme = any('theme' in attr.lower() for node in [props.rFonts, props.color] for attr in node.attrib)
    return [names, font.size.pt, font.bold, font.italic, str(font.color.rgb), theme]
def layout(p):
    f = p.paragraph_format
    return [int(f.alignment), f.first_line_indent.pt, f.line_spacing.pt, int(f.line_spacing_rule)]
styles = [d.styles[key] for key in ('Normal', 'Heading 1', 'Heading 2')]
table = d.tables[0]
cell = table.cell(0, 0).paragraphs[0]
print(json.dumps(dict(styles=[typography(s, s._element.rPr) for s in styles], layout=[layout(s) for s in styles],
    next=[s.next_paragraph_style.name for s in styles],
    text=[p.text for p in d.paragraphs], names=[p.style.name for p in d.paragraphs],
    runs=[[typography(r, r._r.rPr) for r in p.runs if r.text] for p in d.paragraphs if p.text],
    cell=[cell.text, typography(cell.runs[0], cell.runs[0]._r.rPr), cell.paragraph_format.line_spacing.pt],
    table=[int(table.alignment), table._tbl.xpath('./w:tblPr/w:tblBorders/w:top/@w:sz')],
    margin=[d.sections[0].left_margin.twips, d.sections[0].top_margin.twips],
    fields=d.element.xpath('.//w:instrText/text()'))))`));
  const expected = (size,bold) => [Array(3).fill('宋体'), size, bold, false, '000000', false];
  assert.deepEqual(inspect(fresh), inspect(restyled));
  const doc = inspect(restyled);
  assert.deepEqual(doc.styles, [expected(14,false), expected(16,true), expected(14,false)]);
  assert.deepEqual(doc.layout, [[3,28,28,4], [0,0,28,4], [3,28,28,4]]);
  assert.deepEqual(doc.next, ['Normal', 'Normal', 'Normal']);
  assert.deepEqual(doc.text, ['施工 组织', '质量 控制', '', '正文 内容', '']);
  assert.deepEqual(doc.names, ['Heading 1', 'Heading 2', 'Normal', 'Normal', 'Normal']);
  assert.deepEqual(doc.runs, [[expected(16,true)], [expected(14,false)], [expected(14,false), expected(14,false)]]);
  assert.deepEqual(doc.cell, ['表 头', expected(10.5,false), 28]);
  assert.deepEqual(doc.table, [1, ['4']]);
  assert.deepEqual(doc.margin, [1134,1134]);
  assert.deepEqual(doc.fields, []);
  const switched = await styleChapter(restyled,{ body:{font:'仿宋',size:12,line:1.5} });
  const summary = JSON.parse(word(switched,`
style = d.styles['Normal']
print(json.dumps([style.font.name, style.paragraph_format.line_spacing, [p.style.name for p in d.paragraphs]]))`));
  assert.deepEqual(summary, ['仿宋', 1.5, doc.names]);
});

test('Markdown 转为可编辑 Word 表格、子标题、列表及粗体，样式化整书保留结构', async () => {
  const title = '质量控制';
  const text = [
    '# **质量控制**', '按**检验批**验收，形成**记录**。', '# 材料进场', '##### 见证取样', '',
    '| 控制点 | 责任人 | 验收要求 |', '| :---: | ---: | :--- |',
    '| **进场** | 试验员 | 查验**合格证** |', '| 复检 |', '| 末项 | 工长 | 书面 | 不入表 |', '',
    '- **核验**材料批次', '+ 补齐台账', '* **归档**记录', '3. **复核**签认', '',
    '纯文本 | 说明', '| 不是表格 | 没有分隔行 |',
  ].join('\n');
  const buffer = await createChapter({ title, level: 2, text });
  const book = await exportChapters([{ title, level: 2, buffer }], {
    toc: false, numbering: 'none', table: { border: 1, repeatHeader: true, font: '仿宋' },
  });
  for (const [index, bytes] of [buffer, book].entries()) {
    const structure = JSON.parse(word(bytes, String.raw`
from docx.text.paragraph import Paragraph
def runs(p): return [[r.text,r.bold] for r in p.runs]
t = d.tables[0]
print(json.dumps(dict(paragraphs=[[p.text,p.style.name,runs(p)] for p in d.paragraphs],
    order=[part.text if isinstance(part,Paragraph) else 'TABLE' for part in d.iter_inner_content()],
    tables=len(d.tables), grid=[[cell.text for cell in row.cells] for row in t.rows],
    header=[runs(cell.paragraphs[0]) for cell in t.rows[0].cells],
    alignment=[int(cell.paragraphs[0].alignment) for cell in t.rows[0].cells],
    cell=runs(t.cell(1,2).paragraphs[0]), font=t.cell(1,2).paragraphs[0].runs[-1].font.name,
    repeat=t.rows[0]._tr.xpath('./w:trPr/w:tblHeader/@w:val'),
    border=t._tbl.xpath('./w:tblPr/w:tblBorders/w:insideV/@w:val'),
    borderWidth=t._tbl.xpath('./w:tblPr/w:tblBorders/w:insideV/@w:sz'))))`));
    const paragraphs = structure.paragraphs.filter(([value]) => value);
    assert.deepEqual(paragraphs.map(([value, style]) => [value, style]), [
      [title, 'Heading 2'], ['按检验批验收，形成记录。', 'Normal'], ['材料进场', 'Heading 3'], ['见证取样', 'Heading 5'],
      ['• 核验材料批次', 'Normal'], ['• 补齐台账', 'Normal'], ['• 归档记录', 'Normal'], ['3. 复核签认', 'Normal'],
      ['纯文本 | 说明', 'Normal'], ['| 不是表格 | 没有分隔行 |', 'Normal'],
    ]);
    assert.deepEqual(paragraphs[1][2], [['按', null], ['检验批', true], ['验收，形成', null], ['记录', true], ['。', null]]);
    assert.deepEqual(paragraphs[4][2], [['• ', null], ['核验', true], ['材料批次', null]]);
    assert.deepEqual(paragraphs[7][2], [['3. ', null], ['复核', true], ['签认', null]]);
    assert.equal(structure.tables, 1);
    assert.ok(structure.order.indexOf('TABLE') < structure.order.indexOf('• 核验材料批次'));
    assert.deepEqual(structure.grid, [['控制点','责任人','验收要求'], ['进场','试验员','查验合格证'], ['复检','',''], ['末项','工长','书面']]);
    assert.deepEqual(structure.header, [[['控制点',true]], [['责任人',true]], [['验收要求',true]]]);
    assert.deepEqual(structure.alignment, [1,2,0]);
    assert.deepEqual(structure.cell, [['查验',null], ['合格证',true]]);
    assert.deepEqual(structure.repeat, ['1']);
    assert.deepEqual(structure.border, ['single']);
    assert.deepEqual(structure.borderWidth, [index ? '8' : '4']);
    if (index) assert.equal(structure.font, '仿宋');
  }
  const deepest = read(await createChapter({ title:'六级章', level:6, text:'## 试验要求' }));
  assert.deepEqual(deepest.paragraphs.map(p => [p.text, p.style]), [['六级章', 'Heading 6'], ['试验要求','Normal']]);
  assert.deepEqual(deepest.paragraphs[1].rich, [[true,null]]);
});

test('按目录刷新分段标题和顺序，连续合并保留第二章图片引用、富文本、表格及首章原页眉与边距', async () => {
  const first = edited(await createChapter({ title:'旧章', level:2, text:'甲正文' }));
  const second = edited(await createChapter({ title:'旧节', level:1, text:'乙正文' }));
  const chapters = [{ title:'最新章', level:1, buffer:first }, { title:'最新节', level:2, buffer:second }];
  const doc = read(await exportChapters(chapters));
  assert.deepEqual(doc.paragraphs.filter(p => p.text).map(p => p.text), ['最新章','甲正文','加粗斜体','最新节','乙正文','加粗斜体']);
  assert.deepEqual(doc.paragraphs.filter(p => p.text.startsWith('最新')).map(p => p.style), ['Heading 1','Heading 2']);
  assert.deepEqual(doc.images, [png, png]);
  assert.deepEqual(doc.tables, [
    { merged:true, text:'表格数据', repeat:[] },
    { merged:true, text:'表格数据', repeat:[] },
  ]);
  assert.deepEqual(doc.paragraphs.find(p => p.text === '加粗斜体').rich, [[true,null],[null,true]]);
  assert.match(doc.headers[0], /原单位/);
  assert.deepEqual(doc.margins, [2160]);
  assert.match(read(second).paragraphs[0].text, /旧节旧标题尾巴/);

  const styled = read(await exportChapters(chapters, { numbering:'chinese', tocDepth:2, header:'全书页眉',
    watermark:'内部', page:{left:25.4}, headings:[{font:'楷体'}], body:{font:'仿宋'} }));
  assert.equal(styled.toc.filter(code => /TOC.*1-2/.test(code)).length, 1);
  assert.deepEqual(styled.entries, ['最新章', '最新节']);
  const headings = styled.paragraphs.filter(p => p.text.startsWith('最新'));
  assert.equal(headings[0].font, '楷体');
  assert.equal(headings[0].num.length, 1);
  assert.deepEqual(headings[0].num, headings[1].num);
  assert.deepEqual(headings.map(p => p.level), [['0'],['1']]);
  assert.ok(styled.numbering.includes('第%1章'));
  assert.deepEqual(styled.margins, [1440]);
  assert.equal(styled.paragraphs.find(p => p.text === '乙正文').font, '仿宋');
  assert.deepEqual(styled.paragraphs.find(p => p.text === '加粗斜体').rich, [[true,null],[null,true]]);
  assert.deepEqual(styled.images, [png, png]);
  assert.deepEqual(styled.tables, [
    { merged:true, text:'表格数据', repeat:['1'] },
    { merged:true, text:'表格数据', repeat:['1'] },
  ]);
  for (const header of styled.headers) {
    assert.match(header, /全书页眉.*内部/s);
    assert.doesNotMatch(header, /原单位/);
  }
  assert.match(styled.footer, /PAGE.*NUMPAGES/s);
});

test('暗标清理原件和模板身份，关闭目录和编号仍保留图片与页码', async () => {
  const buffer = edited(await createChapter({ title:'旧', level:1, text:'段落', stylePreset:{} }));
  const doc = read(await exportChapters([{ title:'新', level:3, buffer }], {
    blind:true, toc:false, numbering:'none', header:'模板单位', footer:'模板页脚', watermark:'身份水印', pageNumber:'page',
  }));
  assert.doesNotMatch(JSON.stringify(doc), /原单位|模板单位|模板页脚|身份水印|原作者|NUMPAGES/);
  assert.match(doc.footer, /PAGE/);
  assert.deepEqual(doc.images, [png]);
  assert.deepEqual(doc.toc, []);
  assert.deepEqual(doc.paragraphs[0].num, []);
  assert.equal(doc.paragraphs[0].style, 'Heading 3');
});

test('手动删除标题后，合并补建标题而不覆盖首段正文', async () => {
  const source = await createChapter({ title:'原标题', level:1, text:'第一段正文\n第二段正文' });
  const buffer = word(source, `
d._element.body.remove(d.paragraphs[0]._p)
out = BytesIO()
d.save(out)
sys.stdout.buffer.write(out.getvalue())`);
  const doc = read(await exportChapters([{ title:'新标题', level:2, buffer }]));
  assert.deepEqual(doc.paragraphs.map(p=>p.text), ['新标题','第一段正文','第二段正文']);
});

test('标准暗标整书导出按规范生成封面、顿号编号、黑白正文和表格', async () => {
  const preset = builtinStyles.find(row => row.id === 'builtin-blind-standard');
  const first = { title:'第一章 工程 部署', level:1 };
  const second = { title:'二、 质量控制', level:1 };
  const source = await createChapter({ ...first, text:'## 9、 施工 流程\n### 9.8. 进场 准备\n#### 9.8.2、检查\n\n**施工**　措施\n\n' });
  const preview = read(await createChapter({ ...first, stylePreset:preset, text:'内容 保留\n\n## 9、 子标题' }));
  assert.deepEqual(preview.paragraphs.map(p => p.text), [first.title, '内容 保留', '', '9、 子标题']);
  assert.equal(preview.paragraphs.at(-1).style, 'Heading 2');
  const editedSource = word(source, `
from docx.enum.text import WD_BREAK
from docx.oxml import OxmlElement
from docx.shared import RGBColor
p = next(p for p in d.paragraphs if '措施' in p.text)
p.paragraph_format.page_break_before = True
ind = p._p.get_or_add_pPr().get_or_add_ind()
ind.set(qn('w:firstLineChars'), '100')
ind.set(qn('w:hangingChars'), '100')
p.runs[0].italic = True
p.runs[0].font.color.rgb = RGBColor(255, 0, 0)
props = p.runs[0]._r.rPr
for tag in ('w:w', 'w:spacing'):
    prop = OxmlElement(tag); prop.set(qn('w:val'), '120'); props.append(prop)
p.add_run().add_break(WD_BREAK.PAGE)
t = d.add_table(rows=1, cols=1)
cell = t.cell(0, 0)
cell._tc.get_or_add_tcPr().append(OxmlElement('w:shd'))
r = cell.paragraphs[0].add_run('表 内 空 格'); r.bold = r.italic = True
d.sections[0].header.paragraphs[0].text = '原页眉'
d.sections[0].footer.paragraphs[0].text = '原页脚'
d.core_properties.author = '原作者'
try:
    from PIL import Image
except ImportError:
    pass
else:
    for fmt in ('PNG', 'JPEG'):
        b = BytesIO(); Image.new('RGB', (2, 2), 'red').save(b, fmt); b.seek(0)
        d.add_picture(b, width=Mm(15))
out = BytesIO(); d.save(out); sys.stdout.buffer.write(out.getvalue())
`);
  const next = await createChapter({ ...second, text:'## 2. 第二章下的小节\n### 2.3、下一项' });
  const result = await exportChapters([{ ...first, buffer:editedSource }, { ...second, buffer:next }], preset);
  const doc = JSON.parse(word(result, `
def row(p):
    fmt = p.paragraph_format
    return dict(text=p.text, style=p.style.name, align=fmt.alignment, indent=getattr(fmt.first_line_indent, 'pt', None),
        line=fmt.line_spacing.pt, rule=p._p.xpath('./w:pPr/w:spacing/@w:lineRule'),
        space=[fmt.space_before.pt, fmt.space_after.pt], page=fmt.page_break_before,
        outline=p._p.xpath('./w:pPr/w:outlineLvl/@w:val'),
        runs=[[r.font.name, r._r.rPr.rFonts.get(qn('w:eastAsia')), r.font.size.pt, r.bold, r.italic, str(r.font.color.rgb)]
            for r in p.runs if r.text])
t = d.tables[0]
s = d.sections[0]
images = None
try:
    from PIL import Image
except ImportError:
    pass
else:
    images = [[im.format, im.mode] for rid in d.element.xpath('.//a:blip/@r:embed')
        if (im := Image.open(BytesIO(d.part.related_parts[rid].blob)))]
print(json.dumps(dict(rows=[row(p) for p in d.paragraphs if p.text],
    empty=sum(not p.text and not p._p.xpath('.//w:drawing') for p in d.paragraphs),
    margins=[getattr(s, edge + '_margin').twips for edge in ('top','bottom','left','right')],
    paper=[s.page_width.twips, s.page_height.twips], sections=len(d.sections),
    distances=[s.header_distance.twips, s.footer_distance.twips], author=d.core_properties.author,
    align=int(t.alignment), cell=row(t.cell(0,0).paragraphs[0]),
    borders=[t._tbl.xpath('./w:tblPr/w:tblBorders/*/@w:' + key) for key in ('val', 'sz', 'color')],
    extras=[e.tag for e in d.element.xpath('.//w:headerReference | .//w:footerReference | .//w:numPr | .//w:instrText | .//w:br[@w:type="page"] | .//w:shd | .//w:w | .//w:rPr/w:spacing')],
    wps=d.element.xpath('.//w:ind/@w:firstLineChars | .//w:ind/@w:hangingChars'), images=images)))
`));
  assert.deepEqual(doc.rows.map(row => row.text), [
    '监理大纲（正本）', '一、工程部署', '1、施工流程', '1.1、进场准备', '1.1.1、检查',
    '施工措施', '二、质量控制', '1、第二章下的小节', '1.1、下一项',
  ]);
  for (const [index, row] of doc.rows.entries()) {
    const cover = index === 0;
    const heading = index === 1 || index === 6;
    const font = cover ? '黑体' : '宋体';
    assert.equal(row.style, heading ? 'Heading 1' : 'Normal');
    assert.deepEqual(row.outline, heading ? ['0'] : []);
    assert.equal(row.align, cover ? 1 : heading ? 0 : 3);
    assert.equal(row.indent, cover || heading ? 0 : 28);
    assert.deepEqual(row.space, [0, 0]);
    assert.equal(row.line, 28);
    assert.deepEqual(row.rule, ['exact']);
    assert.equal(row.page, index === 1 ? true : null);
    for (const run of row.runs) assert.deepEqual(run, [font, font, cover ? 26 : heading ? 16 : 14, heading, false, '000000']);
  }
  assert.equal(doc.empty, 0);
  assert.equal(doc.sections, 1);
  assert.deepEqual(doc.paper, [11906, 16838]);
  assert.deepEqual(doc.margins, [1134, 1134, 1134, 1134]);
  assert.deepEqual(doc.distances, [0, 0]);
  assert.equal(doc.align, 1);
  assert.deepEqual(doc.borders, ['single', '4', '000000'].map(value => Array(6).fill(value)));
  assert.equal(doc.cell.text, '表 内 空 格');
  assert.equal(doc.cell.line, 28);
  assert.deepEqual(doc.cell.rule, ['exact']);
  assert.deepEqual(doc.cell.space, [0, 0]);
  assert.deepEqual(doc.cell.runs, [['宋体', '宋体', 10.5, false, false, '000000']]);
  assert.deepEqual(doc.extras, []);
  assert.deepEqual(doc.wps, []);
  if (doc.images) assert.deepEqual(doc.images, [['PNG', 'L'], ['JPEG', 'L']]);
  assert.notEqual(doc.author, '原作者');
});

test('合并多个二级及以下子章时不生成多余分节与强制换页符，仅按规则控制一级章分页', async () => {
  const specs = [
    { title:'施工部署', level:1, text:'第一章概述' },
    { title:'测量放线', level:2, text:'二级小节一' },
    { title:'基坑支护', level:2, text:'二级小节二' },
    { title:'降水方案', level:3, text:'三级小节一' },
    { title:'质量保证体系', level:1, text:'第二章概述' },
    { title:'检验批控制', level:2, text:'二级小节三' },
    { title:'实测实量', level:2, text:'二级小节四' },
  ];
  const chapters = await Promise.all(specs.map(async spec => ({
    title: spec.title, level: spec.level, buffer: await createChapter(spec),
  })));
  const inspectBreaks = buffer => JSON.parse(word(buffer, `
print(json.dumps(dict(
    sectPr=len(d.element.body.xpath('.//w:sectPr')),
    pageBreaks=len(d.element.body.xpath('.//w:br[@w:type="page"]')),
    breakBefore=[p.text for p in d.paragraphs if p.paragraph_format.page_break_before],
)))`));

  const normal = inspectBreaks(await exportChapters(chapters, { toc:false, numbering:'none' }));
  assert.equal(normal.sectPr, 1);
  assert.equal(normal.pageBreaks, 0);
  assert.deepEqual(normal.breakBefore, ['质量保证体系']);

  const strictPreset = builtinStyles.find(row => row.id === 'builtin-blind-standard');
  const strict = inspectBreaks(await exportChapters(chapters, strictPreset));
  assert.equal(strict.sectPr, 1);
  assert.equal(strict.pageBreaks, 0);
  assert.deepEqual(strict.breakBefore, ['一、施工部署']);
});

test('拒绝空目录、越界层级和损坏原件，不静默丢章', async () => {
  await assert.rejects(exportChapters([]), /至少/);
  await assert.rejects(createChapter({ title:'章节', level:7, text:'' }), /层级/);
  await assert.rejects(exportChapters([{ title:'章节', level:1, buffer:Buffer.from('bad') }]), /无法处理文档/);
});
