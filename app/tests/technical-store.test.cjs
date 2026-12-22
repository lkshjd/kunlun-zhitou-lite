const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const mammoth = require('mammoth');

// 在加载 store 前拦截重审入口，包括模块顶层解构的引用。快检和 Word 链路保持真实。
const reviews = [
  [require('../electron/services/reviewAgentService.cjs'), 'runReviewAgentJob'],
  [require('../electron/services/review/sessionRunner.cjs'), 'runReviewAgentJob'],
  [require('../electron/services/review/evaluateReview.cjs'), 'evaluateReview'],
].map(([service, method]) => test.mock.method(service, method, () => assert.fail(`意外触发重审：${method}`)));
test.after(() => test.mock.restoreAll());

const { createStudioStore } = require('../electron/services/studioStore.cjs');
const { createChapterStore } = require('../electron/services/technical/chapterStore.cjs');
const { createChapter } = require('../electron/services/technical/wordExport.cjs');

const project = 'demo_01';
const first = { id: 'ch-1', title: '施工部署', level: 1, mode: 'manual', strength: 'moderate', reference: '' };
const second = { ...first, id: 'ch_2', title: '质量控制', level: 2 };
const clause = { title: '工期', quote: '工期为30天', detail: '明确工期要求' };
const sources = [{ docId: 17, label: '历史方案', text: '分区组织施工' }];
const body = '先进行测量放线。\n再分区组织施工。';
const flaggedBody = '模拟建设有限公司：{{项目名称}}';
let original, revised;

test.before(async () => {
  original = await createChapter({ ...first, text: body });
  revised = await createChapter({ ...second, text: flaggedBody });
});

function draft(chapters = [first]) {
  return { chapters, clauses: [clause], analysis: '工期分析', documents: {} };
}

async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'technical-store-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const projects = { getProject: id => id === project, getProjectDir: () => dir };
  const studio = createStudioStore(projects);
  return { studio, store: createChapterStore(studio), reopen: () => createChapterStore(createStudioStore(projects)) };
}

async function paragraphs(buffer) {
  assert.ok(Buffer.isBuffer(buffer));
  const { value } = await mammoth.extractRawText({ buffer });
  return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

test('同项目商务标与技术标从同一快照交错写盘，只拒绝过时的同域或招文版本', async t => {
  const { studio, store } = await setup(t);
  const initial = studio.update(project, { tender: { name: '招文', text: clause.quote } }, 0);
  const saving = store.save(project, draft(), initial.revisions, [{ id: first.id, bytes: original }]);
  studio.update(project, { business: { companyName: '投标人' } }, initial.revisions);
  const saved = await saving;
  assert.deepEqual(saved.revisions, { tender: 1, business: 1, technical: 1 });
  assert.equal(saved.business.companyName, '投标人');
  assert.deepEqual(await store.read(project, first.id, saved.revisions), original);

  const edited = await store.save(project, { ...saved.technical, analysis: '复核' }, saved.revisions);
  const assembled = studio.update(project, { business: { companyName: '另一投标人' } }, saved.revision);
  assert.equal(assembled.revision, edited.revision + 1);
  assert.equal(assembled.technical.analysis, '复核');
  assert.throws(() => studio.update(project, { business: {} }, saved.revision), /项目已更新/);
  await assert.rejects(store.save(project, draft(), saved.revisions), /项目已更新/);
  const renamed = studio.update(project, { tender: { name: '新招文', text: '新工期' } }, saved.revisions);
  assert.equal(renamed.business, undefined);
  assert.equal(renamed.technical.stale, true);
  await assert.rejects(store.read(project, first.id, edited.revisions), /项目已更新/);
});

test('真实 DOCX 落盘后重开逐字节回读，空章不落盘，重编目录按 ID 保留正文和来源', async t => {
  const { store, reopen, studio } = await setup(t);
  const data = draft([first, second]);
  data.documents[second.id] = { token: 'a'.repeat(64), sources };
  const saved = await store.save(project, data, 0, [{ id: first.id, bytes: new Uint8Array(original), sources }]);
  assert.equal(saved.revision, 1);
  const token = createHash('sha256').update(original).digest('hex');
  const opened = reopen();
  assert.deepEqual(opened.check(project, 1).technical.documents, { [first.id]: { token, sources } });
  const bytes = await opened.read(project, first.id, 1);
  assert.deepEqual(bytes, original);
  assert.deepEqual(await paragraphs(bytes), [first.title, ...body.split('\n')]);
  assert.deepEqual(await paragraphs(await opened.read(project, second.id, 1)), [second.title]);
  assert.deepEqual(studio.load(project), saved);

  const edited = await opened.save(project, draft([second, first]), 1, [
    { id: first.id, bytes: revised }, { id: second.id, bytes: original },
  ]);
  assert.deepEqual(edited.technical.documents[first.id].sources, sources);
  const renamed = { ...first, title: '修订后的部署' };
  await opened.save(project, draft([renamed]), edited.revision);
  const current = studio.load(project);
  assert.deepEqual(Object.keys(current.technical.documents), [first.id]);
  assert.deepEqual(current.technical.documents[first.id].sources, sources);
  assert.deepEqual(await store.read(project, first.id, current.revision), revised);
  await assert.rejects(store.read(project, second.id, current.revision), /未找到章节/);
});

test('两个编辑器并发保存同一 revision 只能发布一份，旧版本不能再读写或导出', async t => {
  const { store, reopen, studio } = await setup(t);
  const editors = [store, reopen()];
  const versions = [original, revised];
  const results = await Promise.allSettled(editors.map((editor, i) => editor.save(project,
    { ...draft(), analysis: `编辑器${i}` }, 0, [{ id: first.id, bytes: versions[i] }])));
  assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected']);
  const winner = results.findIndex(r => r.status === 'fulfilled');
  assert.match(results[1 - winner].reason.message, /项目已更新/);
  const current = studio.load(project);
  assert.equal(current.revision, 1);
  assert.equal(current.technical.analysis, `编辑器${winner}`);
  assert.deepEqual(await reopen().read(project, first.id, 1), versions[winner]);
  await assert.rejects(store.read(project, first.id, 0), /项目已更新/);
  await assert.rejects(store.save(project, draft(), 0), /项目已更新/);
  await assert.rejects(store.build(project, 0), /项目已更新/);
  assert.deepEqual(studio.load(project), current);
});

test('拒绝非法、重复、原型属性 ID 和目录外编辑，不发布部分修改', async t => {
  const { store, studio } = await setup(t);
  await assert.rejects(store.build(project, 0), /目录/);
  await store.save(project, draft(), 0, [{ id: first.id, bytes: original }]);
  const before = studio.load(project);
  for (const id of ['', '../ch', 'a\\b', 'x'.repeat(81), '__proto__', 'constructor', 'toString', first.id]) {
    await assert.rejects(store.save(project, draft([first, { ...second, id }]), 1), /格式无效|标识无效或重复/, id);
  }
  await assert.rejects(store.save(project, draft(), 1, [
    { id: first.id, bytes: revised }, { id: second.id, bytes: original },
  ]), /无效的 Word 章节/);
  await assert.rejects(store.save(project, draft(), 1, [{ id: first.id, bytes: Buffer.from('bad') }]), /无效的 Word 章节/);
  await assert.rejects(store.read(project, '../ch', 1), /未找到章节/);
  for (const id of ['../demo', 'unknown']) {
    await assert.rejects(store.save(id, draft(), 1), /已有项目/);
  }
  assert.deepEqual(studio.load(project), before);
  assert.deepEqual(await store.read(project, first.id, 1), original);
});

test('伪造 PK 文件和已损坏的哈希版本不得发布或加载', async t => {
  const {store, studio} = await setup(t);
  const saved = await store.save(project, draft(), 0, [{id:first.id,bytes:original}]);
  await assert.rejects(store.save(project, draft(), 1, [{id:first.id,bytes:Buffer.from('PKbad')}]), /无效的 Word/);
  assert.deepEqual(await store.read(project, first.id, 1), original);
  const token = saved.technical.documents[first.id].token;
  await fs.writeFile(path.join(studio.directory(project),'technical_docs',token+'.docx'), revised);
  await assert.rejects(store.read(project, first.id, 1), /损坏/);
  await assert.rejects(store.build(project, 1), /损坏/);
  assert.deepEqual(studio.load(project), saved);
});

test('招文仅改名不失效；正文变更清空分析和条款，保留 DOCX，重新解析前禁止导出', async t => {
  const { store, studio } = await setup(t);
  const tender = { name: '招标文件.docx', text: clause.quote };
  studio.update(project, { tender }, 0);
  const saved = await store.save(project, draft(), 1, [{ id: first.id, bytes: original, sources }]);
  const renamed = studio.update(project, { tender: { ...tender, name: '新文件名.docx' } }, 2);
  assert.deepEqual(renamed.technical, saved.technical);
  const changed = studio.update(project, { tender: { ...renamed.tender, text: '工期为45天' } }, 3);
  assert.deepEqual(changed.technical, { ...saved.technical, analysis: '', clauses: [], stale: true });
  assert.deepEqual(await store.read(project, first.id, changed.revision), original);
  await assert.rejects(store.build(project, changed.revision), /招文已变更.*重新解析/);
  await assert.rejects(store.save(project, {...changed.technical,stale:false},changed.revision), /重新解析/);
  await assert.rejects(store.save(project, draft(),changed.revision), /重新解析/);
  const parsed = await store.save(project, { ...changed.technical, stale: false, analysis: '新工期分析',
    clauses: [{ ...clause, quote: changed.tender.text }] }, changed.revision);
  const { buffer, issues } = await store.build(project, parsed.revision);
  assert.deepEqual(await paragraphs(buffer), [first.title, ...body.split('\n')]);
  assert.deepEqual(issues, []);
});

test('整书按目录合并，快检后章占位符、暗标身份和缺章，不写回项目或触发重审', async t => {
  const { store, studio } = await setup(t);
  const empty = { ...first, id: 'ch3', title: '应急预案' };
  const data = draft([first, second, empty]);
  data.stylePreset = { blind: true, toc: false, numbering: 'none' };
  await store.save(project, data, 0, [{ id: second.id, bytes: revised }, { id: first.id, bytes: original }]);
  const before = studio.load(project);
  const { buffer, issues } = await store.build(project, before.revision);
  assert.deepEqual(await paragraphs(buffer), [first.title, ...body.split('\n'), second.title, flaggedBody, empty.title]);
  assert.deepEqual(issues.map(issue => issue.code).sort(), ['blind', 'missing', 'placeholder']);
  assert.match(issues.find(issue => issue.code === 'placeholder').detail, /项目名称/);
  assert.match(issues.find(issue => issue.code === 'missing').detail, /应急预案.*尚无正文/);
  assert.deepEqual(studio.load(project), before);
  for (const review of reviews) assert.equal(review.mock.callCount(), 0);
});

test('严苛暗标快检复用同项目的主体名和人员姓名', async t => {
  const {store,studio} = await setup(t);
  studio.update(project,{business:{companyName:'星海研究院',people:[{id:'p1',name:'张三'}]}},0);
  const bytes = await createChapter({...first,text:'星海研究院由张 三落实质量责任。'});
  const saved = await store.save(project,{...draft(),stylePreset:{strictBlind:true}},1,[{id:first.id,bytes}]);
  const result = await store.build(project,saved.revision);
  assert.match(result.issues.find(issue=>issue.code==='blind').detail,/星海研究院/);
  assert.match(result.issues.find(issue=>issue.code==='blind').detail,/张三/);
});

test('保存过的纯标题章节仍为空章，补写后自动清除空章状态', async t => {
  const {store} = await setup(t);
  const bytes = await createChapter({...first,text:'  '});
  const saved = await store.save(project,draft(),0,[{id:first.id,bytes}]);
  assert.equal(saved.technical.documents[first.id].empty,true);
  assert.ok((await store.build(project,saved.revision)).issues.some(issue=>issue.code==='missing'));
  const filled = await store.save(project,saved.technical,saved.revision,[{id:first.id,bytes:original}]);
  assert.equal(filled.technical.documents[first.id].empty,undefined);
  assert.ok(!(await store.build(project,filled.revision)).issues.some(issue=>issue.code==='missing'));
});

test('单章合并期间 revision 改变，终检拒绝返回过时整书', async t => {
  const { store, studio } = await setup(t);
  const saved = await store.save(project, draft(), 0, [{ id: first.id, bytes: original }]);
  // 唯一章节已进入异步文件读取，趁其返回前同步发布新版本，无需定时等待。
  const building = store.build(project, saved.revision);
  const next = studio.update(project, { technical: { ...saved.technical, analysis: '更新后的分析' } }, saved.revision);
  await assert.rejects(building, /项目已更新/);
  assert.equal(studio.load(project).technical.analysis, next.technical.analysis);
});

test('preferences.targetPages 支持正整数并拒绝零、负数和非整数', async t => {
  const { store } = await setup(t);
  const saved = await store.save(project, { ...draft(), preferences: { length: 'standard', tableDensity: 'moderate', targetPages: 180 } }, 0);
  assert.equal(saved.technical.preferences.targetPages, 180);
  for (const invalid of [0, -10, 12.5, '200']) {
    await assert.rejects(
      store.save(project, { ...saved.technical, preferences: { targetPages: invalid } }, saved.revision),
      /格式无效/,
    );
  }
});
