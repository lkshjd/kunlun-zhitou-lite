const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createDocIndexService} = require('../electron/services/docIndexService.cjs');

test('原件索引：离线可查，参数校验先于子进程，绝不写索引',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'doc-index-'));
  const api=createDocIndexService({root});
  t.after(async()=>{
    await api.dispose();
    fs.rmSync(root,{recursive:true,force:true});
  });
  assert.equal((await api.health()).available,false);
  await assert.rejects(api.sheet(1,1,65),/64/);
  await assert.rejects(api.render(1,0),/页码/);
  await assert.rejects(api.search({keyword:'证',after:'2026-13'}),/月份/);
  await assert.rejects(api.virtualTree({view:'credit',expiryBefore:'2026-02-30'}),/日期/);
  const dir=path.join(root,'app'); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'catalog.py'),`import sqlite3
from pathlib import Path
ROOT=Path('offline')
PRIORITY='id'
def actual_path(p):return p
def connect(writable):
 assert not writable
 db=sqlite3.connect(':memory:'); db.row_factory=sqlite3.Row
 db.executescript("""create table document(id,identity,doc_type,subject_hint,pages,expiry_date,status,brief,date_source,embedded_date);
 create table source_file(id,identity,kind,path);
 insert into document values(1,'a','证照','甲',null,'2026-01','ok','证照',null,null),(2,'b','标书方案','乙',23,null,'ok','方案',null,null);
 insert into source_file values(1,'a','image','a.png'),(2,'a','image','b.png'),(3,'b','pdf','c.pdf');""")
 return db
`);
  fs.writeFileSync(path.join(dir,'store.py'),`METADATA_SQL="('metadata')"\nSEARCHABLE_SQL="('ok')"`);
  fs.writeFileSync(path.join(dir,'docidx.py'),`def search(db,args):
 assert db.execute('PRAGMA query_only').fetchone()[0]==1
 return [args.keyword,args.min_pages,args.after]
def info(db,args):return dict(doc_id=args.doc_id,copies=[dict(path='a.png',kind='image')])`);
  assert.equal((await api.health()).sourceMounted,false);
  assert.deepEqual(await api.search({keyword:'监理',minPages:10,after:'2025-01'}),['监理',10,'2025-01']);
  assert.equal((await api.info(1)).page_count,1);
  assert.equal((await api.virtualTree({view:'credit',expiryBefore:'2026-02'})).total,1);
  assert.equal((await api.virtualTree({view:'solution',minPages:10})).items[0].doc_id,2);
  await assert.rejects(api.render(1,1),/未挂载/);
  await assert.rejects(api.sheet(1,1,1),/未挂载/);
});
