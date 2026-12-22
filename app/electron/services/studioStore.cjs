const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { clearCheckpoint } = require('./business/businessCheckpoint.cjs');

const emptyRevisions = () => ({ tender: 0, business: 0, technical: 0 });

function matchesRevision(data, domain, expected) {
  const domains = domain === 'tender' ? ['tender'] : ['tender', domain];
  if (Number.isSafeInteger(expected)) {
    return expected <= data.revision && domains.every(key => expected >= data.revisionAt[key]);
  }
  return !!expected && domains.every(key => expected[key] === data.revisions[key]);
}

function createStudioStore(projects) {
  function directory(id) {
    if (typeof id !== 'string' || !/^[a-z0-9_-]{1,80}$/i.test(id) || !projects.getProject(id)) throw new Error('请先选择已有项目');
    return projects.getProjectDir(id);
  }
  function load(id) {
    const file = path.join(directory(id), 'bid_studio.json');
    if (!fs.existsSync(file)) return { version: 1, revision: 0, revisions: emptyRevisions(),
      revisionAt: emptyRevisions(), tender: { name: '', text: '' } };
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.version !== 1 || !Number.isSafeInteger(data.revision)) throw new Error('工作台数据版本不匹配，未覆盖原文件');
    data.revisions ??= emptyRevisions();
    // A legacy file has no history before its current revision.
    data.revisionAt ??= { tender: data.revision, business: data.revision, technical: data.revision };
    return data;
  }
  function update(id, patch, revision) {
    const data = load(id);
    const domain = patch.tender ? 'tender' : patch.business ? 'business' : patch.technical ? 'technical' : undefined;
    if (!domain) throw new Error('没有可保存的内容');
    if (!matchesRevision(data, domain, revision)) throw new Error('项目已更新，请重新打开再操作');
    let tenderChanged = false;
    if (patch.tender) {
      const {name,text,source} = patch.tender;
      if (typeof name !== 'string' || typeof text !== 'string' || !text.trim()) throw new Error('没有可用招标正文');
      if (data.tender.text !== text || data.tender.source !== source) {
        tenderChanged = true;
        delete data.business;
        if (data.technical) data.technical = {...data.technical, clauses: [], analysis: '', stale: true};
      }
      data.tender = source ? {name,text,source} : {name,text};
    } else data[domain] = patch[domain];
    data.revision++;
    data.revisions[domain]++;
    data.revisionAt[domain] = data.revision;
    const file = path.join(directory(id), 'bid_studio.json');
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(data), {flag:'wx'});
      if (tenderChanged) clearCheckpoint(path.dirname(file));
      fs.renameSync(tmp,file);
    } finally { fs.rmSync(tmp,{force:true}); }
    return data;
  }
  return { directory, load, update };
}
module.exports = {createStudioStore, matchesRevision};
