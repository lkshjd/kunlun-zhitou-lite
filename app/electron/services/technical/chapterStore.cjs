const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const AdmZip = require('adm-zip');
const { Type } = require('typebox');
const { Value } = require('typebox/value');
const { extractRawText } = require('mammoth');
const { quickCheck } = require('../business/quickCheck.cjs');
const { matchesRevision } = require('../studioStore.cjs');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function emptyChapter(buffer, text, titles) {
  const content = text.trim();
  if (content && !titles.some(title => content === title?.trim())) return false;
  const xml = new AdmZip(buffer).readAsText('word/document.xml');
  return !/<(?:[\w.-]+:)?(?:tbl|drawing|pict|object)(?=[\s/>])/u.test(xml);
}

const id = Type.String({pattern:'^[a-zA-Z0-9_-]{1,80}$'});
const text = Type.String();
const chapterSchema = Type.Object({id,title:Type.String({pattern:'\\S'}),level:Type.Integer({minimum:1,maximum:6}),
  mode:Type.String({pattern:'^(ai_free|manual|reference)$'}), strength:Type.String({pattern:'^(exact|moderate|light)$'}),reference:text,
  targetWords:Type.Optional(Type.Integer({minimum:0})), guidance:Type.Optional(text)});
const preference = Type.Union([text, Type.Integer({minimum:0})]);
const positiveInt = Type.Integer({minimum:1});
const schema = Type.Object({
  chapters:Type.Array(chapterSchema),
  clauses:Type.Array(Type.Object({title:text,detail:text,quote:text})), analysis:text,
  preferences:Type.Optional(Type.Object({
    length:Type.Optional(preference),
    tableDensity:Type.Optional(preference),
    targetPages:Type.Optional(positiveInt),
    maxPages:Type.Optional(positiveInt),
  })),
});

function createChapterStore(studio) {
  const lastAi = new Map();
  function file(project, token) {
    if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('无效的章节版本');
    return path.join(studio.directory(project),'technical_docs',token+'.docx');
  }
  function check(project, revision) {
    const state = studio.load(project);
    if (!matchesRevision(state, 'technical', revision)) throw new Error('项目已更新，未覆盖已有修改，请重新打开');
    return state;
  }
  async function read(project, chapterId, revision) {
    const {technical} = check(project,revision);
    const chapter = technical?.chapters.find(c=>c.id===chapterId);
    if (!chapter) throw new Error('未找到章节');
    const token = technical.documents[chapterId]?.token;
    if (!token) return require('./wordExport.cjs').createChapter({...chapter,text:'',stylePreset:technical.stylePreset});
    const bytes = await fs.readFile(file(project,token));
    if (digest(bytes) !== token) throw new Error(`「${chapter.title}」文档已损坏或被外部修改，未加载`);
    return bytes;
  }
  function snapshot(project, revision) {
    const state = check(project,revision);
    return {project, revision:state.revisions, technical:structuredClone(state.technical ?? {chapters:[],clauses:[],analysis:'',documents:{}})};
  }
  function canUndo(project, revision) {
    const state = check(project,revision);
    const previous = lastAi.get(project);
    return !!previous && matchesRevision(state, 'technical', previous.revision);
  }
  function undo(project, revision) {
    check(project,revision);
    if (!canUndo(project,revision)) throw new Error('没有可撤销的 AI 修改，或项目在该轮之后已更新');
    const state = studio.update(project,{technical:lastAi.get(project).technical},revision);
    lastAi.delete(project);
    return state;
  }
  async function save(project, technical, revision, edits=[], { undoSnapshot, signal } = {}) {
    signal?.throwIfAborted();
    const current = check(project,revision);
    const {technical:prev,tender} = current;
    if (undoSnapshot && (undoSnapshot.project !== project || !matchesRevision(current, 'technical', undoSnapshot.revision))) throw new Error('AI 修改快照已失效');
    if (!Value.Check(schema,technical)) throw new Error('技术标目录或条款格式无效');
    if (prev?.stale && !technical.stale && (!technical.clauses.length ||
      technical.clauses.some(c=>c.quote.trim() && !tender.text.includes(c.quote)))) {
      throw new Error('招文已变更，条款引文与当前招文不符，请重新解析');
    }
    const titles = new Map(technical.chapters.map(c=>[c.id,c.title]));
    const previousTitles = new Map(prev?.chapters.map(c=>[c.id,c.title]));
    if (titles.size!==technical.chapters.length || [...titles.keys()].some(key=>key in Object.prototype)) throw new Error('章节标识无效或重复');
    const documents = Object.fromEntries(Object.entries(prev?.documents || {}).filter(([key])=>titles.has(key)));
    for (const edit of edits) {
      signal?.throwIfAborted();
      const bytes = edit.bytes;
      if (!titles.has(edit.id) || !(bytes instanceof Uint8Array) || bytes.length>100*1024*1024 || bytes[0]!==80 || bytes[1]!==75) throw new Error('无效的 Word 章节');
      const buffer = Buffer.from(bytes);
      let empty;
      try {
        const {value} = await extractRawText({buffer});
        empty = emptyChapter(buffer,value,[titles.get(edit.id),previousTitles.get(edit.id)]);
      }
      catch { throw new Error('无效的 Word 章节，未覆盖原稿'); }
      const token = digest(bytes);
      const target = file(project,token);
      await fs.mkdir(path.dirname(target),{recursive:true});
      const tmp = `${target}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(tmp,bytes,{flag:'wx'});
        await fs.rename(tmp,target);
      } finally { await fs.rm(tmp,{force:true}); }
      const sources = edit.sources ?? documents[edit.id]?.sources;
      documents[edit.id] = {token,...(sources && {sources}),...(empty && {empty:true})};
    }
    // Publish pointers last. A lost revision race never overwrites another draft.
    signal?.throwIfAborted();
    const state = studio.update(project,{technical:{...technical,documents}},revision);
    if (undoSnapshot) lastAi.set(project,{revision:state.revisions,technical:undoSnapshot.technical});
    else lastAi.delete(project);
    return state;
  }
  async function build(project,revision) {
    const {technical} = check(project,revision);
    if (!technical?.chapters.length) throw new Error('请先建立技术标目录');
    if (technical.stale) throw new Error('招文已变更，请重新解析后导出');
    const chapters=[];
    for (const chapter of technical.chapters) {
      const buffer = await read(project,chapter.id,revision);
      chapters.push({...chapter,buffer});
    }
    const buffer = await require('./wordExport.cjs').exportChapters(chapters,technical.stylePreset);
    const {value} = await extractRawText({buffer});
    const {business} = check(project,revision);
    const keywords = [business?.companyName, ...(business?.people ?? []).map(person => person?.name)]
      .filter(word => typeof word === 'string' && word.trim());
    const issues = quickCheck({documents:[{name:'技术标',text:value}],
      blind:technical.stylePreset?.blind || technical.stylePreset?.strictBlind,
      fields:business?.fields,keywords,
      missing:chapters.filter(c=>!technical.documents[c.id] || technical.documents[c.id].empty).map(c=>`${c.title} 尚无正文`)});
    return {buffer,issues};
  }
  return {read,save,build,check,snapshot,undo,canUndo};
}
module.exports = {createChapterStore,chapterSchema};
