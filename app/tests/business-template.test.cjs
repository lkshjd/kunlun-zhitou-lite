const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { analyze } = require('../electron/services/business/docxTemplateAnalyzer.cjs');
const { assemble } = require('../electron/services/business/docxTemplateAssembler.cjs');
const { mergeDocx } = require('../electron/services/business/mergeDocx.cjs');
const { resolvePythonRuntime, pythonEnvironment, pythonScriptArgs, isolatedPathSetup } = require('../electron/services/business/pythonBridge.cjs');
const { python, sitePackages } = resolvePythonRuntime();

const dir = path.resolve(__dirname, '../../docs/11-其它材料(1)');
const hasVolumes = fs.existsSync(dir);
const names = (hasVolumes ? fs.readdirSync(dir) : []).filter(n => /^\d\d-.*\.docx$/i.test(n)).sort();
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const page = { data: png, source_doc_id: 7, source_page: 2 };

// Re-open the actual output independently; do not rely only on the returned text.
function inspect(buffer) {
  const code = `
import json, sys
from io import BytesIO
from docx import Document
from docx.table import Table
from docx.text.paragraph import Paragraph
from docx.oxml.ns import qn
doc = Document(BytesIO(sys.stdin.buffer.read()))
boxes = doc.element.body.xpath('.//w:txbxContent')
print(json.dumps(dict(
    paragraphs=[p.text for p in doc.paragraphs],
    tables=[len(t.rows) for t in doc.tables],
    nested=[[c.text for r in Table(t, doc).rows for c in r.cells] for b in boxes for t in b.findall(qn('w:tbl'))],
    pictures=[len(b.findall('.//' + qn('w:drawing'))) for b in boxes],
    images=len(doc.inline_shapes),
    layout=[(s.page_width, s.page_height, s.left_margin, s.right_margin) for s in doc.sections],
    styles=[p.style.style_id for p in doc.paragraphs],
    underline=sum(bool(r.underline) for p in doc.paragraphs for r in p.runs)
)))`;
  return JSON.parse(execFileSync(python, ['-B', '-X', 'utf8', '-c', code], {
    input: buffer, env: pythonEnvironment(sitePackages),
  }));
}

const fields = {
  项目名称: '样本工程A&B', 投标人名称: '测试单位', 招标人名称: '采购方', 投标日期: '2026-12-13',
  法定代表人或其委托代理人: '王甲', 法定代表人: '李乙', 委托代理人: '王甲', 法定代表人身份证号码: '证号A', 委托代理人身份证号码: '证号B',
  投标保证金: '3000', 投标保证金大写: '叁仟元整', 投标有效期: '90天', 地址: '样本地址', 电话: '010-123', 标段: '第一标段',
};
const tables = {
  company: [{ 开户银行: '样本银行', 银行账号: '001234', 注册资金: '800万' }],
  finance: [2023, 2024, 2025].map(年度 => ({ 年度: String(年度), 总资产: `资产${年度}` })),
  people: Array.from({ length: 9 }, (_, i) => ({ 姓名: `组员${i}`, 岗位: '工程师', 证书编号: `编号Z${i}`, 毕业学校: '样本大学' })),
  performance: Array.from({ length: 4 }, (_, i) => ({ 项目名称: `既往工程${i}`, 建设单位: '业主单位' })),
  quote: [{ 标段名称: '第一标段', 不含税价: '1000', 增值税税额: '60', 含税金额: '1060', 报价大写: '壹仟零陆拾元整', 税率: '6%' }],
  equipment: [{ 名称及编号: '测量仪器A', 数量: '3' }], deviation: [{ 偏差描述: '无偏差' }], litigation: [{ 案由: '样本案由' }],
};

test('11 真实分册经 JS → python-docx 分析装配并重新打开，保留版式、原文件及跨册唯一槽位', { skip: !hasVolumes && 'local business templates not installed' }, async t => {
  assert.equal(names.length, 11);
  const ids = new Set();
  for (const name of names) await t.test(name, async () => {
    const file = path.join(dir, name);
    const buffer = fs.readFileSync(file);
    const slots = await analyze(buffer, name);
    assert.ok(slots.length);
    for (const slot of slots) {
      assert.ok(slot.id.includes(name) && !ids.has(slot.id) && slot.label);
      assert.ok(['A', 'B', 'C', 'D'].includes(slot.kind));
      ids.add(slot.id);
    }
    const images = {}, sections = {};
    for (const slot of slots) {
      if (slot.kind === 'C' && /身份证[正反]面|营业执照|投标保证金凭证/.test(slot.label)) images[slot.id] = [page];
      if (slot.kind === 'D') sections[slot.id] = '第一段：核对要求。\n第二段：记录结果。';
    }
    const result = await assemble(buffer, slots, { fields, tables, images, sections });
    assert.ok(Buffer.isBuffer(result.buffer));
    assert.deepEqual(fs.readFileSync(file), buffer);
    assert.ok(result.unfilled.every(id => slots.some(s => s.id === id)));
    for (const id of [...Object.keys(images), ...Object.keys(sections)]) assert.ok(!result.unfilled.includes(id));
    const before = inspect(buffer), after = inspect(result.buffer);
    assert.deepEqual(after.layout, before.layout);
    if (!name.startsWith('07')) assert.deepEqual(after.styles, before.styles);
    const text = after.paragraphs.join('\n');
    switch (name.slice(0, 2)) {
      case '01':
        assert.match(text, /样本工程A&B/);
        assert.match(text, /投标人：测试单位（盖单位章）法定代表人或其委托代理人：王甲（签字）/);
        assert.match(text, /2026年12月13日/);
        assert.equal(after.underline, before.underline);
        break;
      case '02':
        assert.match(text, /￥1060（大写：壹仟零陆拾元整），税率：6%/);
        assert.match(text, /投标有效期90天/);
        assert.match(result.text, /小写：¥1060/);
        assert.ok(result.unfilled.includes(slots.find(s => s.label === '第二标段报价').id));
        break;
      case '03':
        assert.deepEqual(slots.filter(s => s.kind === 'C').map(s => s.label), ['法定代表人身份证正面', '法定代表人身份证反面', '委托代理人身份证正面', '委托代理人身份证反面']);
        assert.deepEqual(after.pictures, [2, 2, 2, 2]);
        assert.match(text, /本人李乙系测试单位的法定代表人，现委托王甲/);
        assert.match(text, /身份证号码：证号A委托代理人：王甲（签字）身份证号码：证号B/);
        break;
      case '04':
        assert.match(text, /投标人名称（盖公章）：测试单位地址：样本地址/);
        assert.match(result.text, /001234/);
        assert.deepEqual(after.pictures, [1, 1]);
        break;
      case '05':
        assert.match(result.text, /1000 \| 60 \| 1060/);
        assert.match(result.text, /测量仪器A/);
        assert.doesNotMatch(text, /第\*标段/);
        break;
      case '06':
        assert.equal(after.nested.length, 2);
        assert.ok(after.nested.every(values => values.includes('无偏差')));
        break;
      case '07':
        assert.deepEqual(slots.filter(s => s.kind === 'B').map(s => s.table), ['company', 'finance', 'performance', 'people', 'people', 'litigation']);
        assert.ok(after.nested.length === 2 && after.nested.every(values => values.includes('资产2025') && values.includes('2023年')));
        assert.deepEqual(after.tables, [17, 7, 7, 11, ...Array(9).fill(14), 4]);
        assert.equal(result.text.match(/组员8/g).length, 2);
        for (const value of ['样本大学', '编号Z8', '既往工程3', '800万', '样本案由']) assert.ok(result.text.includes(value), value);
        assert.equal(after.images, 1);
        break;
      case '09':
        assert.match(text, /我单位测试单位/);
        assert.match(text, /反商业贿赂/);
        break;
      default:
        assert.equal(slots.filter(s => s.kind === 'D').length, 1);
        assert.match(text, /第一段：核对要求。\n第二段：记录结果。/);
        assert.doesNotMatch(text, /自行编写/);
    }
  });
});

test('缺值或无有效来源页的图片不写入，不把签章提示当作已签署', { skip: !hasVolumes && 'local business templates not installed' }, async () => {
  const name = names[2];
  const input = fs.readFileSync(path.join(dir, name));
  const slots = await analyze(input, name);
  const faces = slots.filter(s => s.kind === 'C');
  const result = await assemble(input, slots, { images: {
    [faces[0].id]: [{ ...page, source_page: 0 }], [faces[1].id]: [{ data: png }],
    [faces[2].id]: [{ ...page, data: 'data:image/png;base64,AAAA' }],
  } });
  assert.deepEqual(result.unfilled, slots.map(s => s.id));
  assert.deepEqual(inspect(result.buffer), inspect(input));
});

test('普通插图槽按组和连续证照生成导航标题，装配后再应用格式规则', { skip: !hasVolumes && 'local business templates not installed' }, async () => {
  const name = names.find(item => item.startsWith('07-'));
  const template = fs.readFileSync(path.join(dir, name));
  const slots = await analyze(template, name);
  const slot = slots.find(item => item.kind === 'C' && item.label === '营业执照');
  const first = {...page, group:'岗位甲', heading:'身份证'};
  const {buffer} = await assemble(template, slots, {
    images: {[slot.id]: [first, first, {...first, heading:'注册证'}, {
      ...first, group:'岗位乙', group_level:3, heading:'注册证', level:4,
    }]},
    format_rules: [{selector:{regex:'^岗位乙$'}, style:{bold:true}}],
  });
  const code = `
from io import BytesIO
from docx import Document
import json
doc = Document(BytesIO(sys.stdin.buffer.read()))
rows = []
for p in doc.paragraphs:
    if p.text in ('岗位甲','岗位乙','身份证','注册证'):
        assert p.paragraph_format.keep_with_next
        if p.text.startswith('岗位'):
            assert p.runs[0].font.name == '黑体' and p.runs[0].font.size.pt == 14
            assert p.paragraph_format.space_before.pt > 0
        if p.text == '岗位乙':
            assert p.runs[0].bold
        rows.append([p.text, p._p.xpath('./w:pPr/w:outlineLvl/@w:val')])
    elif p._p.xpath('./w:r/w:drawing'):
        rows.append('图')
print(json.dumps(rows))`;
  assert.deepEqual(JSON.parse(execFileSync(python, ['-B','-X','utf8','-c',isolatedPathSetup + code],
    {input:buffer, env:pythonEnvironment(sitePackages)})), [
    ['岗位甲',['1']], ['身份证',['2']], '图', '图', ['注册证',['2']], '图',
    ['岗位乙',['2']], ['注册证',['3']], '图',
  ]);
});

test('共享格式 CLI、商务标和技术标只修改命中段落，保护工作区与 manual 章', t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bid-format-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const work = path.join(root, 'work');
  const tools = path.join(root, 'tools');
  fs.mkdirSync(tools);
  fs.mkdirSync(path.join(work, 'chapters'), {recursive:true});
  for (const file of ['business/cli/docx_kit.py','business/docxTemplate.py','business/mergeDocx.py',
    'technical/tech_kit.py','technical/wordExport.py','export/templateStyle.py','export/paragraphFormat.py','export/wordCore.py']) {
    fs.copyFileSync(path.resolve(__dirname, '../electron/services', file), path.join(tools, path.basename(file)));
  }
  const options = {cwd:root, env:pythonEnvironment(sitePackages), stdio:'pipe'};
  const py = code => execFileSync(python, ['-B','-X','utf8','-c',isolatedPathSetup + code], options);
  const run = (name, ...args) => JSON.parse(execFileSync(python,
    pythonScriptArgs(path.join(tools, name + '.py'), ...args), options));
  fs.writeFileSync(path.join(work,'book.json'), JSON.stringify({chapters:[
    {id:'edit',mode:'ai'}, {id:'locked',mode:'manual'},
  ]}));
  py(`
from docx import Document
doc = Document()
doc.add_paragraph('保留正文').runs[0].italic = True
p = doc.add_paragraph('驻场')
p.add_run('承诺书').underline = True
doc.add_paragraph('响应正文')
doc.add_paragraph('保留正文')
for name in ['outside','work/direct','work/volume','work/chapters/edit','work/chapters/locked']:
    doc.save(name+'.docx')`);
  const rules = JSON.stringify([
    {selector:{contains:'承诺书'},style:{outline_level:1,font:'黑体',size_pt:16,bold:true,align:'center'}},
    {selector:{indices:[1,2]},style:{page_break_before:true,outline_level:2}},
    {selector:{regex:'正文$',range:[1,2],style_name:'Normal'},style:{outline_level:null,
      font:'宋体',first_line_indent_chars:2,line_spacing:1.5,italic:false,color_hex:'123456',
      space_before_pt:6,space_after_pt:3,keep_with_next:false}},
  ]);
  fs.writeFileSync(path.join(work,'rules.json'),rules);
  const expected = {ok:true,matched:2};
  assert.deepEqual(run('paragraphFormat','--file','work/direct.docx','--rules',rules),expected);
  assert.deepEqual(run('docx_kit','format','--file','volume.docx','--rules','rules.json'),expected);
  assert.deepEqual(run('tech_kit','format','--id','edit','--rules',rules),expected);
  assert.throws(() => run('tech_kit','format','--id','locked','--rules',rules),
    error => error.stdout.toString().includes('manual'));
  assert.throws(() => run('docx_kit','format','--file','../outside.docx','--rules',rules),
    error => error.stderr.toString().includes('商务标工作目录'));
  assert.throws(() => run('docx_kit','format','--file','volume.docx','--rules',
    '[{"selector":{},"style":{"bold":true}}]'), error => error.stderr.toString().includes('selector'));
  py(`
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
original = Document('outside.docx').paragraphs
assert [p._p.xml for p in Document('work/chapters/locked.docx').paragraphs] == [p._p.xml for p in original]
for name in ['direct','volume','chapters/edit']:
    ps = Document('work/'+name+'.docx').paragraphs
    assert [p.text for p in ps] == [p.text for p in original]
    assert all(ps[i]._p.xml == original[i]._p.xml for i in (0,3))
    title, body = ps[1:3]
    assert title._p.xpath('./w:pPr/w:outlineLvl/@w:val') == ['2']
    assert title.alignment == WD_ALIGN_PARAGRAPH.CENTER and title.runs[1].underline
    assert all(r.bold and r.font.name == '黑体' and r.font.size.pt == 16 and
               r._r.xpath('./w:rPr/w:rFonts/@w:eastAsia') == ['黑体'] for r in title.runs)
    assert title.paragraph_format.page_break_before and not body._p.xpath('./w:pPr/w:outlineLvl')
    fmt = body.paragraph_format
    assert fmt.first_line_indent.pt == 24 and fmt.line_spacing == 1.5 and fmt.page_break_before
    assert fmt.space_before.pt == 6 and fmt.space_after.pt == 3 and fmt.keep_with_next is False
    assert body.runs[0].italic is False and str(body.runs[0].font.color.rgb) == '123456'`);
});

test('陌生模板可定位改写、按人复制履历、混排图片与多篇承诺书，合并后保留目录域', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bid-layout-')));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const code = `
import json, sys, os
from io import BytesIO
from pathlib import Path
from docx import Document
sys.path.insert(0,sys.argv[1])
from docxTemplate import assemble, analyze
from docxLayout import check_layout
from mergeDocx import merge_docx
def save(d):
    b=BytesIO()
    d.save(b)
    return b.getvalue()
doc=Document()
doc.add_paragraph('封面')
doc.add_paragraph('人员附件')
t=doc.add_table(rows=1,cols=2)
t.cell(0,0).text='姓名'
t.cell(0,1).text='原型'
doc.add_paragraph('投标人认为需要提供的其他材料。')
doc.add_paragraph('末尾')
original=save(doc)
slots=analyze(original,'样本.docx')
sid=next(s['id'] for s in slots if s['kind']=='D')
items={}
for person in ['甲','乙']:
    items[person]=[dict(type='heading',level=2,text={'record_field':'姓名'}),
        dict(type='table',template=0,cells=[dict(row=0,col=1,text={'record_field':'姓名'})]),
        dict(type='image',data=sys.argv[2],source_doc_id=1,source_page=1)]
blocks=[dict(type='records',table='people',items=items)]
edits=[dict(paragraph=0,mode='after',blocks=[dict(type='toc')]),
       dict(paragraph=1,mode='set',expect='人员附件',text='人员资料',style=dict(outline_level=0,page_break_before=True)),
       dict(table=0,mode='replace',blocks=blocks),
       dict(paragraph=3,mode='set',text={'field':'日期'})]
sections={sid:[dict(type='heading',text='资格承诺书'),dict(type='paragraph',text='致招标人'),
               dict(type='table',rows=[['条款','响应'],['一','满足']]),dict(type='page_break'),
               dict(type='heading',text='驻场承诺书'),dict(type='paragraph',text='特此承诺')]}
people=[dict(id=s,fields={'姓名':s}) for s in ['乙','甲']]
out=assemble(original,slots,dict(edits=edits,sections=sections,records=dict(people=people),fields={'日期':'新日期'}))
assert not out['unfilled']
result=Document(BytesIO(out['buffer']))
assert [t.cell(0,1).text for t in result.tables]==['乙','甲','响应']
assert [getattr(b,'text','表') for b in result.iter_inner_content()][2:9]==['人员资料','乙','表','','甲','表','']
assert result.paragraphs[-1].text=='新日期'
assert len(result.inline_shapes)==2
for bad in [dict(paragraph=1,mode='set',expect='错误',text='新'),dict(table=0,mode='set',cells=[dict(row=2,col=0,text='越界')])]:
    try: assemble(original,slots,dict(edits=[bad]))
    except ValueError: pass
    else: raise AssertionError('bad anchor accepted')
nextdoc=Document()
nextdoc.add_heading('第二册',1)
nextdoc.add_paragraph('正文')
path=Path.cwd()/'final.docx'
path.write_bytes(merge_docx([out['buffer'],save(nextdoc)]))
issues=[]
stats=check_layout(path,issues,False)
assert stats['toc']==1 and stats['tables']==3 and stats['images']==2 and issues
if os.name=='nt':
    issues=[]
    stats=check_layout(path,issues,True)
    assert (stats.get('pages',0)>1 and stats['pageRefs']>0) if stats['refreshed'] else bool(issues)
print(json.dumps(dict(stats=stats,issues=issues),ensure_ascii=False))
`;
  t.diagnostic(execFileSync(python, ['-B','-X','utf8','-c',isolatedPathSetup + code,
    path.resolve(__dirname,'../electron/services/business'),png],
    {env:pythonEnvironment(sitePackages),cwd:root,encoding:'utf8'}).trim());
});

test('17 册 752 张小图逐页读取并按文件合并，连续分页写入核验提醒', () => {
  const code = `
import sys, tempfile
from pathlib import Path
from io import BytesIO
from docx import Document
from PIL import Image
sys.path.insert(0,sys.argv[1])
from docxTemplate import insert_images
from docxLayout import check_layout
from mergeDocx import compose_volumes
with tempfile.TemporaryDirectory() as root:
    files=[]
    count=0
    def image():
        global count
        count+=1
        b=BytesIO()
        Image.new('RGB',(24,24),(count%32*8,count//32*8,100)).save(b,'PNG')
        return b.getvalue()
    for i in range(17):
        d=Document()
        p=d.add_heading('章节'+str(i),1)
        entries=[dict(source_doc_id=i+1,source_page=n+1,data=image) for n in range(44+(i<4))]
        assert insert_images((p,None,''),entries,d,set())
        if i==16:
            d.add_page_break()
            d.add_page_break()
        files.append(Path(root)/f'{i}.docx')
        d.save(files[-1])
    dest=Path(root)/'all.docx'
    compose_volumes(files).save(dest)
    issues=[]
    stats=check_layout(dest,issues)
    assert count==stats['images']==752 and len(Document(dest).sections)==17
    assert stats['consecutiveBreaks'] and issues[0]['code']=='layout'
`;
  execFileSync(python, ['-B','-X','utf8','-c',isolatedPathSetup + code,
    path.resolve(__dirname,'../electron/services/business')], {env:pythonEnvironment(sitePackages)});
});

test('真实资格审查分册和合并成品嵌入高清 JPEG，小图不放大', { skip: !hasVolumes && 'local business templates not installed' }, async t => {
  const name = names.find(item => item.startsWith('07-'));
  const template = fs.readFileSync(path.join(dir, name));
  const slots = await analyze(template, name);
  const slot = slots.find(item => item.kind === 'C' && item.label === '营业执照');
  const source = execFileSync(python, ['-B', '-c', [
    'import io, random, sys',
    'from PIL import Image',
    'with Image.frombytes("L", (3600, 2400), random.Random(7).randbytes(3600*2400)) as im:',
    '    buffer = io.BytesIO()',
    '    im.save(buffer, format="PNG")',
    '    sys.stdout.buffer.write(buffer.getvalue())',
  ].join('\n')], { maxBuffer: 16 * 1024 ** 2 });
  assert.ok(source.length > 5 * 1024 ** 2);
  const data = 'data:image/png;base64,' + source.toString('base64');
  const result = await assemble(template, slots, {
    images: { [slot.id]: [{ ...page, data }, { ...page, source_page: 3 }] },
  });
  assert.ok(!result.unfilled.includes(slot.id));
  const other = fs.readFileSync(path.join(dir, names[0]));
  const merged = await mergeDocx([other, result.buffer]);
  t.diagnostic('PNG / 资格审查分册 / 合并分册（字节） ' + [source.length, result.buffer.length, merged.length].join(' / '));
  for (const output of [result.buffer, merged]) {
    const media = JSON.parse(execFileSync(python, ['-B', '-c', [
      'import io, json, sys, zipfile',
      'from PIL import Image',
      'with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:',
      '    parts = []',
      '    for name in archive.namelist():',
      '        if not name.startswith("word/media/") or not name.endswith(".jpg"):',
      '            continue',
      '        blob = archive.read(name)',
      '        with Image.open(io.BytesIO(blob)) as image:',
      '            parts.append([image.format, image.mode, list(image.size), blob[:2].hex()])',
      '    print(json.dumps(parts))',
    ].join('\n')], { input: output }));
    assert.deepEqual(media.sort((a,b)=>a[2][0]-b[2][0]), [
      ['JPEG','RGB',[1,1],'ffd8'], ['JPEG','RGB',[1800,1200],'ffd8'],
    ]);
    assert.ok(output.length < source.length / 4, output.length + ' / ' + source.length + ' bytes');
  }
});
