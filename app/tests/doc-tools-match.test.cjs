const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { resolvePythonRuntime } = require('../electron/services/business/pythonBridge.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-tools-match-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  for (const folder of ['inputs', 'tools', 'index', 'offline']) fs.mkdirSync(path.join(root, folder));
  const services = path.join(__dirname, '../electron/services');
  for (const script of ['codex/doc_tools.py', 'docIndexReader.py']) {
    fs.copyFileSync(path.join(services, script), path.join(root, 'tools', path.basename(script)));
  }
  const { python } = resolvePythonRuntime();
  const db = path.join(root, 'index', 'documents.sqlite3');
  const people = [
    {id:'p1', fields:{姓名:'李洁', 专业:'铁路通信', 注册专业:'铁路工程', 职称:'高级', 岗位:'Director'}},
    {id:'p2', fields:{人员姓名:'王强8204', 专业:'铁路通信', 职称:'副高级', 岗位:'DIRECTOR'}},
    {id:'p3', fields:{姓名:'张立', 专业:'铁路通信', 职称:'高级', 状态:'辞职', 岗位:'Director'}},
    {id:'p4', fields:{姓名:'赵立', 专业:'公路', 职称:'高级', 岗位:'Director'}},
  ];
  const performance = [
    {id:'f1', fields:{项目名称:'青峰铁路专用线监理项目', 项目简称:'青峰铁路专用线', 合同编号:'HT-5001', 总监:'王强', '监理费（万元）':'570万', 签订日期:'2025年3月'}},
    {id:'f2', fields:{项目名称:'南河铁路扩建', 合同编号:'HT-6002', 总监:'王强', '合同金额（元）':'1,500,000元', 签订日期:'2024/09/08'}},
    {id:'f3', fields:{项目名称:'老线铁路工程', 合同金额:'200万', 签订日期:'2020-10'}},
    {id:'f4', fields:{项目名称:'小河铁路工程', 合同金额:'50万', 签订日期:'2025-05'}},
    {id:'f5', fields:{项目名称:'铁路测试排除', 合同金额:'200万', 签订日期:'2025-05'}},
    {id:'f6', fields:{项目名称:'北河铁路工程', 合同金额:'300万', 签订日期:'2025-08'}},
  ];
  const person = 'F:/2026.1.4人员证件-新/';
  const indexed = [
    [101,person+'王强8204/王强身份证.jpg','人员证书',null,'2026-06','image'],
    [101,person+'不常用/王强身份证.jpg','人员证书',null,'2026-06','image'],
    [102,person+'王强8204/王强注册证.pdf','人员证书',3,'2029-01-02','pdf'],
    [103,person+'王强8204/王强社保.pdf','财务社保',2,null,'pdf'],
    [104,person+'王强8204/王强学历.pdf','人员证书',2,'2025-12-31','pdf'],
    [105,person+'辞职/王强职称证.jpg','人员证书',1,null,'image'],
    [106,person+'王强8204/王强职称证照片.jpg','现场照片',1,null,'image'],
    [107,person+'李洁/李洁社保.pdf','财务社保',2,null,'pdf'],
    [108,person+'王强9001/王强劳动合同.pdf','人员证书',2,null,'pdf'],
    [109,'F:/监理板块/王强学历.pdf','人员证书',2,null,'pdf'],
    [110,person+'王强8204/王强注册证-副本A.pdf','人员证书',2,null,'pdf'],
    [111,person+'王强8204/王强注册证-副本B.pdf','人员证书',2,null,'pdf'],
    [112,person+'王强8204/王强注册证-副本C.pdf','人员证书',2,null,'pdf'],
    [201,'F:/中标通知书/青峰铁路专用线.jpg','业绩合同',null,null,'image'],
    [202,'F:/监理板块/青峰铁路专用线/合同/Page0004.jpg','业绩合同',null,null,'image'],
    [203,'F:/监理板块/HT-5001/验收证明.pdf','业绩合同',3,null,'pdf'],
    [204,'F:/监理板块/南河铁路扩建/监理合同.pdf','业绩合同',25,null,'pdf'],
    [205,'F:/监理板块/作废/南河铁路扩建/中标通知书.pdf','业绩合同',5,null,'pdf'],
    [206,'F:/监理板块/其他铁路项目/王强验收证明.pdf','业绩合同',4,null,'pdf'],
    [207,'F:/监理板块/HT-50010/验收证明.pdf','业绩合同',4,null,'pdf'],
  ];
  execFileSync(python, ['-B', '-X', 'utf8', '-c',
    'import json, sqlite3, sys\n' +
    'with sqlite3.connect(sys.argv[1]) as db:\n' +
    '    db.executescript("create table document(id,identity,doc_type,pages,expiry_date,subject_hint,brief); create table sources(identity,path,kind); create view source_file as select * from sources;")\n' +
    '    for i,p,t,n,e,k in json.load(sys.stdin):\n' +
    '        if not db.execute("select 1 from document where id=?", (i,)).fetchone():\n' +
    '            db.execute("insert into document values (?,?,?,?,?,null,null)", (i,str(i),t,n,e))\n' +
    '        db.execute("insert into sources values (?,?,?)", (str(i),p,k))\n', db], {input: JSON.stringify(indexed)});
  const snapshot = fs.readFileSync(db);
  fs.writeFileSync(path.join(root, 'inputs', 'registry.json'), JSON.stringify({tables:{people,performance}}));
  function cli(command, args, offline = false) {
    fs.writeFileSync(path.join(root, 'inputs', 'env.json'), JSON.stringify({docIndexRoot:path.join(root, offline ? 'offline' : 'index')}));
    const result = JSON.parse(execFileSync(python, ['-B','-X','utf8',path.join(root,'tools','doc_tools.py'),command,'-'],
      {input:JSON.stringify(args)}));
    assert.deepEqual(fs.readFileSync(db), snapshot, 'index remains unchanged');
    assert.equal(fs.existsSync(path.join(root, 'offline', 'documents.sqlite3')), false, 'read-only never creates a DB');
    return result;
  }
  return cli;
}

test('按专业列优先找人，粗糙台账不淘汰；按名单批量查证支持归档后缀', t => {
  const cli = fixture(t);
  const result = cli('match-people', {prefer:{注册专业:['铁路','轨道']}, ids:['p1','p2']});
  assert.deepEqual(result.items.map(x => x.id), ['p1','p2']);
  assert.deepEqual(result.items[0].matched_columns, ['注册专业']);
  assert.deepEqual(result.items[1].unknown_columns, ['注册专业']);
  assert.ok(result.items[1].doc_score > result.items[0].doc_score);
  assert.deepEqual(cli('match-people',{names:['王强','赵立']}).items.map(x=>x.id),['p2','p4']);
  assert.deepEqual(cli('match-people',{names:['王强8204']}).items.map(x=>x.id),['p2']);
});

test('match-people filters every field, checks expiry, rejects archived copies and ranks before limiting', t => {
  const cli = fixture(t);
  const args = {must:['铁路','director'], any:['高级','博士'], exclude:['辞职'], as_of:'2026-06-15'};
  const result = cli('match-people', {...args, limit:1});
  assert.equal(result.total_matched, 2);
  assert.equal(result.truncated, true);
  const [person] = result.items;
  assert.equal(person.id, 'p2');
  assert.equal(person.name, '王强');
  assert.match(person.summary, /副高级/u);
  assert.equal(person.doc_score, 3);
  assert.deepEqual(person.docs.身份证, [{doc_id:101,pages:1,expiry:'2026-06',file:'王强身份证.jpg'}]);
  assert.deepEqual(person.docs.注册证.map(x => x.doc_id), [102,110,111]);
  assert.deepEqual(person.missing, ['学历','职称','劳动合同']);
  const offline = cli('match-people', args, true);
  assert.match(offline.index_note, /未检查/u);
  assert.deepEqual(offline.items.map(x => [x.id,x.doc_score,x.missing]), [['p1',0,[]],['p2',0,[]]]);
  assert.equal(cli('match-people', {...args,check_docs:false}, true).index_note, undefined);
});

test('match-performance combines keywords, date and ten-thousand-yuan amount with indexed candidate classes', t => {
  const cli = fixture(t);
  const args = {must:['铁路'], any:['青峰','南河','北河','老线','小河','测试'], exclude:['测试'], after:'2021', min_amount:100};
  const result = cli('match-performance', args);
  assert.equal(result.total_matched, 3);
  assert.deepEqual(result.items.map(x => [x.id,x.doc_score]), [['f1',3],['f2',1],['f6',0]]);
  const [best, second] = result.items;
  assert.equal(best.amount, '570万');
  assert.equal(best.date, '2025-03');
  assert.deepEqual(best.docs, {
    中标通知书:[{doc_id:201,pages:1,file:'青峰铁路专用线.jpg'}],
    合同:[{doc_id:202,pages:1,file:'Page0004.jpg'}],
    验收:[{doc_id:203,pages:3,file:'验收证明.pdf'}],
  });
  assert.deepEqual(second.missing, ['中标通知书','验收']);
  assert.deepEqual(cli('match-performance', {...args,after:'2025-04',check_docs:false}).items.map(x=>x.id), ['f6']);
});
