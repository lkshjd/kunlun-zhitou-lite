const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { withDiagramBridge } = require('../electron/services/technical/diagramRenderer.cjs');
const { runTechnical } = require('../electron/services/technical/codexTechnicalRunner.cjs');
const { createChapter } = require('../electron/services/technical/wordExport.cjs');
const { resolvePythonRuntime, pythonEnvironment, pythonScriptArgs, isolatedPathSetup } = require('../electron/services/business/pythonBridge.cjs');

const exec = promisify(execFile);
const { python, sitePackages } = resolvePythonRuntime();
const env = pythonEnvironment(sitePackages);
const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><svg viewBox="0 0 960 180" width="960" height="180"><text x="24" y="80">材料进场验收流程</text></svg></html>';
const source = 'work/diagrams/acceptance.html';
const caption = '图 1-1 材料进场验收流程';
const chapter = {id:'quality',title:'质量控制',level:1,mode:'ai_free',strength:'moderate',reference:''};
const manual = {...chapter,id:'locked',title:'手写章节',mode:'manual'};

async function setup(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'technical-diagram-')));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const png = (await exec(python, ['-B','-c', isolatedPathSetup +
    'import sys\nfrom PIL import Image\nImage.new("RGB", (2200, 360), "white").save(sys.stdout.buffer,"PNG")'],
  {cwd:root,env,encoding:'buffer'})).stdout;
  const calls = [];
  const render = async (markup, options) => {
    assert.equal(markup, html);
    assert.equal(options.width,1100);
    assert.equal(options.scale,2);
    assert.equal(options.signal.aborted,false);
    calls.push(markup);
    return png;
  };
  async function kit(workspace,id=chapter.id) {
    const entry = path.join(workspace,'tools/tech_kit.py');
    const args = pythonScriptArgs(entry,'insert-diagram','--id',id,'--html',source,'--caption',caption);
    try { return JSON.parse((await exec(python,args,{cwd:workspace,env})).stdout); }
    catch (error) { if (error.stdout?.trim()) throw new Error(JSON.parse(error.stdout).error); throw error; }
  }
  async function inspect(workspace, file) {
    const code = [
      'import sys,json,base64', 'from docx import Document', 'd=Document(sys.argv[1])',
      'shape=d.inline_shapes[-1]', 'p=d.paragraphs[-2]', 'label=d.paragraphs[-1]',
      'rid=shape._inline.graphic.graphicData.pic.blipFill.blip.embed',
      'print(json.dumps(dict(images=len(d.inline_shapes), tables=len(d.tables), width=shape.width.mm, imageAlign=int(p.alignment),',
      ' caption=label.text, captionAlign=int(label.alignment), bold=label.runs[0].bold, image=base64.b64encode(d.part.related_parts[rid].blob).decode())))',
    ].join('\n');
    return JSON.parse((await exec(python,['-B','-X','utf8','-c',isolatedPathSetup + code,file],{cwd:workspace,env})).stdout);
  }
  return {root,png,calls,render,kit,inspect};
}

test('bridge exposes only local POST, returns mocked 2x PNG and closes when the job fails', async t => {
  const f = await setup(t);
  let url;
  await assert.rejects(withDiagramBridge(async ({diagramBridgeUrl}) => {
    url = diagramBridgeUrl + '/render-diagram';
    assert.equal((await fetch(url)).status,403);
    assert.equal((await fetch(diagramBridgeUrl + '/other', {method:'POST'})).status,403);
    const post = (body,extra={}) => fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...extra},body:JSON.stringify(body)});
    assert.equal((await post({html},{Origin:'http://foreign.invalid'})).status,403);
    assert.equal((await post({html,width:20000})).status,400);
    assert.equal(f.calls.length,0);
    const result = await (await post({html})).json();
    assert.deepEqual(result,{ok:true,pngBase64:f.png.toString('base64'),width:2200,height:360});
    throw new Error('stop fixture');
  },{render:f.render}), /stop fixture/);
  await assert.rejects(fetch(url));
});

test('chat copies the skill, renders via Python, inserts an audited DOCX image, and refuses manual chapters', async t => {
  const f = await setup(t);
  const original = await createChapter({...chapter,text:'用户已有正文\n\n| 措施 | 记录 |\n|---|---|\n|核验|归档|'});
  const locked = await createChapter({...manual,text:'保持手写'});
  const technical = {chapters:[chapter,manual],clauses:[],analysis:'',documents:{quality:{token:'q'},locked:{token:'m'}}};
  let bridge;
  const result = await runTechnical({projectDir:f.root,input:{action:'chat',prompt:'为质量控制章配图'},tender:'须验收进场材料',technical,
    readChapter:async id=>id === chapter.id ? original : locked}, {renderDiagram:f.render, async runTurn(options) {
    const {workspace,threadOptions} = options;
    assert.equal(threadOptions.networkAccessEnabled,true);
    const skill = path.join(workspace,'skills/diagram-design/SKILL.md');
    const handbook = await fs.readFile(skill,'utf8');
    assert.match(handbook,/insert-diagram/);
    assert.match(handbook,/鱼骨图/);
    assert.ok(handbook.split('\n').length <= 90);
    assert.equal((await fs.stat(skill)).mode & 0o200,0);
    const config = JSON.parse(await fs.readFile(path.join(workspace,'inputs/env.json'),'utf8'));
    assert.equal(config.kbMode,'local');
    bridge = config.diagramBridgeUrl;
    await fs.mkdir(path.join(workspace,'work/diagrams'),{recursive:true});
    await fs.writeFile(path.join(workspace,source),html);
    await assert.rejects(f.kit(workspace,manual.id),/manual 手写锁定/);
    assert.equal(f.calls.length,0);
    assert.deepEqual(await fs.readFile(path.join(workspace,'work/chapters/locked.docx')),locked);
    const output = await f.kit(workspace);
    assert.deepEqual(output,{ok:true,chapter_id:chapter.id,png_path:'work/diagrams/acceptance.png',caption});
    assert.deepEqual(await fs.readFile(path.join(workspace,output.png_path)),f.png);
    await fs.writeFile(path.join(workspace,'work/reply.md'),'已插入材料进场验收流程图。');
    return {completed:true};
  }});
  assert.equal(f.calls.length,1);
  assert.deepEqual(result.changedChapterIds,[chapter.id]);
  assert.match(result.reply,/已插入/);
  const exported = path.join(f.root,'verify.docx');
  await fs.writeFile(exported,result.edits[0].bytes);
  const word = await f.inspect(f.root,exported);
  assert.deepEqual(word,{images:1,tables:1,width:150,imageAlign:1,caption,captionAlign:1,bold:true,image:f.png.toString('base64')});
  await assert.rejects(fetch(bridge + '/render-diagram'));
});
