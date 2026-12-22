const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {runCodexBusiness} = require('../electron/services/business/codexBusinessRunner.cjs');
const {resolvePythonRuntime, pythonEnvironment, pythonScriptArgs, isolatedPathSetup} =
  require('../electron/services/business/pythonBridge.cjs');

test('本项目补件优先核验，图片和多页 PDF 经真实渲染审计装入带导航的分册，变化后重选', async t => {
  const templates = path.resolve(__dirname, '../../docs/11-其它材料(1)');
  if (!fs.existsSync(templates)) return t.skip('local business templates not installed');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bid-supplement-')));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const {python, sitePackages} = resolvePythonRuntime();
  const options = {cwd:root, env:pythonEnvironment(sitePackages), stdio:'pipe'};
  const py = (code, ...args) => execFileSync(python, ['-B','-X','utf8','-c',isolatedPathSetup + code,...args], options);
  const directory = path.join(root, '补件');
  fs.mkdirSync(path.join(directory, '当期'), {recursive:true});
  fs.writeFileSync(path.join(directory, '.隐藏.jpg'), 'ignored');
  fs.writeFileSync(path.join(directory, '说明.txt'), 'ignored');
  const image = '当期/信用.PNG';
  const pdf = '回单.pdf';
  py(`
from PIL import Image
import fitz
Image.new('RGB', (640,480), 'white').save('补件/当期/信用.PNG')
with fitz.open() as doc:
    for number in (1,2):
        page = doc.new_page()
        page.insert_text((60,60), 'Receipt %s' % number)
        if number == 1:
            for x in (60,200,340):
                page.draw_line((x,150 if x == 200 else 100),(x,200))
            for y in (100,150,200):
                page.draw_line((60,y),(340,y))
            page.insert_text((70,130),'Name')
    doc.save('补件/回单.pdf')`);
  const name = fs.readdirSync(templates).find(n => /^07-.*\.docx$/u.test(n));
  const file = path.join(root, name);
  const original = fs.readFileSync(path.join(directory,pdf));
  const tenderSource = createHash('sha256').update(original).digest('hex') + '.pdf';
  fs.writeFileSync(path.join(root,'tender-' + tenderSource),original);
  py(`
from docx import Document
doc = Document(sys.argv[1])
header = doc.sections[0].header.paragraphs[0]
header.add_run('旧工程').bold = True
header.add_run('名称 · 资格资料')
doc.save(sys.argv[2])`, path.join(templates, name), file);
  const ctx = {
    tenderSource,
    projectDir:root, signal:new AbortController().signal, templates:[{name,path:file,buffer:fs.readFileSync(file)}],
    input:{companyId:'a',projectId:'p',tender:'原件核验\n第六章 投标文件格式\n投标函',supplementDir:directory},
    registry:{id:'a',name:'测试单位',revision:1,tables:{company:[],finance:[],people:[],performance:[],equipment:[]}},
    config:{base_url:'https://codex.example/v1',api_key:'test',model_name:'test'},
  };
  const turns = [];
  const deps = {
    runtimeOptions: (_r, dir) => ({codexPathOverride:process.execPath, env:{CODEX_HOME:path.join(dir,'runtime')}}),
    createReviewClient: async () => ({startThread:options => options}),
    streamReviewTurn: async (thread, prompt, _signal, onEvent) => {
      const work = thread.workingDirectory;
      turns.push(work);
      await onEvent({type:'thread.started', thread_id:'supplement-mock'});
      const cli = (tool, ...args) => JSON.parse(execFileSync(python,
        pythonScriptArgs(path.resolve(work, '../tools',tool + '.py'), ...args), {...options,cwd:work}));
      const preview = (command, args) => cli('doc_tools',command,JSON.stringify(args));
      assert.match(prompt,/经验丰富的商务标编制人员/);
      assert.match(prompt,/约两倍/);
      const context = cli('docx_kit','inspect-project','--file',name,'--find','旧工程名称');
      assert.match(context.excerpt,/第六章 投标文件格式/);
      assert.equal(context.locations.length,1);
      assert.match(context.locations[0].part,/header/);
      if (ctx.tenderSource.endsWith('.pdf')) {
        assert.match(prompt,/tender\.pdf/);
        const originalPage = cli('docx_kit','tender-original','--page','2');
        assert.equal(originalPage.pages,2);
        assert.ok(fs.statSync(path.join(work,originalPage.path)).size);
      } else {
        assert.match(prompt,/tender\.docx/);
        const listing = cli('docx_kit','tender-original','--table','-1');
        const table = cli('docx_kit','tender-original','--table','0');
        assert.equal(table.rows.length,listing.tables[0].rows);
      }
      const inputs = path.resolve(work, '../inputs');
      const {items} = JSON.parse(fs.readFileSync(path.join(inputs,'supplements.json')));
      assert.match(prompt,/优先检查 .*supplements\.json/u);
      assert.deepEqual(items.map(i => i.supplement).sort(), [image,pdf].sort());
      for (const item of items) {
        const bytes = fs.readFileSync(path.join(inputs,'supplements',item.supplement));
        assert.deepEqual(bytes, fs.readFileSync(path.join(directory,item.supplement)));
        assert.equal(item.sha256,createHash('sha256').update(bytes).digest('hex'));
        assert.equal(item.size,bytes.length);
      }
      const first = {supplement:image,page:1};
      const second = {supplement:pdf,page:2};
      const sheet = preview('sheet',{supplement:pdf,pages:'1-3'});
      assert.equal(sheet.last_page,2);
      assert.equal(preview('sheet',first).total_pages,1);
      assert.equal(preview('batch-sheet',{items:[first,second]}).legend.length,2);
      assert.throws(() => preview('render',{supplement:'../env.json',page:1}),
        error => error.stdout.toString().includes('安全相对路径'));
      const log = path.join(work,'render-audit.jsonl');
      assert.ok(!fs.existsSync(log));
      const batch = preview('batch-render',{items:[{...first,group:'当期补件',heading:'信用截图'},
        {supplement:image,page:9}, {...second,group:'当期补件',heading:'保证金回单'}, first]});
      assert.deepEqual(batch.skipped.map(x=>x.index),[1]);
      assert.equal(batch.items[0].path,batch.items[2].path);
      const pages = batch.items.slice(0,2).map(rendered => {
        assert.notEqual(rendered.path,rendered.view_path);
        assert.ok(fs.statSync(path.join(work,rendered.view_path)).size);
        return rendered;
      });
      const audit = fs.readFileSync(log,'utf8').trim().split('\n').map(row => JSON.parse(row));
      assert.deepEqual(audit,pages.map(p => ({source_supplement:p.source_supplement,page:p.source_page,path:p.path,
        sha256:createHash('sha256').update(fs.readFileSync(path.join(work,p.path))).digest('hex')})));
      const {volumes} = cli('docx_kit','analyze');
      volumes[0].project_edits = [{...context.locations[0],find:'旧工程名称',replace:'本项目'}];
      const {items:structure} = cli('docx_kit','inspect','--file',name);
      assert.ok(structure.some(item => item.table === 0 && item.rows.length));
      const anchor = structure.find(item => item.paragraph === 0);
      volumes[0].edits = [{paragraph:0,expect:anchor.text,mode:'after',blocks:[
        {type:'heading',text:'单独核验',level:2},
        {type:'image',...pages[0],label:'证明补件'},
      ]}];
      const slot = volumes[0].slots.find(s => s.kind === 'C' && s.label === '营业执照');
      const savePlan = entries => fs.writeFileSync(path.join(work,'assembly_plan.json'),JSON.stringify({
        version:1,volumes,fields:{},tables:{},sections:{},images:{[slot.id]:entries},
      }));
      savePlan([{...pages[1],path:sheet.path}]);
      assert.throws(() => cli('docx_kit','assemble'),error => error.stderr.toString().includes('高清渲染记录'));
      volumes[0].edits[0].blocks[1].path = sheet.path;
      savePlan(pages);
      assert.throws(() => cli('docx_kit','assemble'),error => error.stderr.toString().includes('高清渲染记录'));
      volumes[0].edits[0].blocks[1].path = pages[0].path;
      savePlan(pages);
      if (turns.length > 1) {
        const pdfForm = ctx.tenderSource.endsWith('.pdf');
        if (pdfForm) {
          const grid = cli('docx_kit','tender-original','--page','1','--table','0');
          assert.equal(grid.cells[0].end_col,1);
        }
        fs.writeFileSync(path.join(work,'assembly_plan.json'),JSON.stringify({
          version:1,format_mode:'tender',fields:{},tables:{},sections:{},images:{},
          volumes:[{template:'01-投标函.docx',blocks:[
            {type:'heading',level:1,text:'新投标函'},
            {type:'tender_table',table:0,...(pdfForm ? {page:1,cells:[{row:1,col:1,text:'本次填写'}]} : {})},
          ]},{template:'02-附件.docx',blocks:[
            {type:'heading',level:2,text:'资格附件'},
            {type:'image',...pages[0],rotate:90,max_width_mm:85},
          ]}],
        }));
      }
      await onEvent({type:'turn.completed'});
    },
  };
  const result = await runCodexBusiness(ctx,deps);
  assert.deepEqual(result.sources.map(s => [s.source_supplement,s.source_page]), [[image,1],[image,1],[pdf,2]]);
  assert.equal(result.sources[0].label,'证明补件');
  py(`
from docx import Document
doc = Document(sys.argv[1])
assert doc.sections[0].header.paragraphs[0].text.endswith('本项目 · 资格资料')
assert len(doc.inline_shapes) == 3
assert [(p.text,p._p.xpath('./w:pPr/w:outlineLvl/@w:val')) for p in doc.paragraphs
        if p.text in ('当期补件','信用截图','保证金回单')] == [('当期补件',['1']),('信用截图',['2']),('保证金回单',['2'])]`, result.files[0]);
  await runCodexBusiness(ctx,deps);
  assert.equal(turns.length,1);
  py("from PIL import Image; Image.new('RGB',(640,480),'blue').save('补件/当期/信用.PNG')");
  const rebuilt = await runCodexBusiness(ctx,deps);
  assert.deepEqual(rebuilt.files.map(f=>path.basename(f)),['01-投标函.docx','02-附件.docx','合并投标文件.docx']);
  assert.equal(rebuilt.sources.length,1);
  py(`
from docx import Document
doc = Document(sys.argv[1])
assert '旧工程' not in doc.sections[0].header.paragraphs[0].text
assert 'PAGE' in doc.sections[0].footer._element.xml
assert doc.tables[0].cell(0,1).text == 'Name'
assert doc.tables[0].cell(1,1).text == '本次填写'
pic = doc.inline_shapes[0]
assert pic.width <= 85*36000 and pic.height > pic.width`,rebuilt.files[2]);
  assert.equal(turns.length,2);
  assert.notEqual(turns[0],turns[1]);
  ctx.tenderSource = createHash('sha256').update(fs.readFileSync(file)).digest('hex') + '.docx';
  fs.copyFileSync(file,path.join(root,'tender-' + ctx.tenderSource));
  const word = await runCodexBusiness(ctx,deps);
  assert.equal(word.layout.tables,1);
  assert.equal(turns.length,3);
  assert.notEqual(turns[1],turns[2]);
});
