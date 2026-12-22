const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const paths = require('../utils/paths.cjs');

function createBidderProfileStore(app, id) {
  if (id && (typeof id !== 'string' || !/^[a-z0-9_-]{1,80}$/iu.test(id))) throw new Error('项目编号无效');
  const file = id ? paths.getProjectBidderProfileFilePath(app, id) : paths.getBidderProfileFilePath(app);
  const legacy = (project, global) => {
    try { return JSON.parse(fs.readFileSync(id ? project(app, id) : global(app), 'utf8')); }
    catch { return {}; }
  };
  const profile = value => ({ facts: value?.facts ?? {}, uploads: value?.uploads ?? {}, updated_at: value?.updated_at ?? null });
  return {
    getBidderProfileFilePath: () => file,
    loadTechnicalPlan: () => legacy(paths.getProjectTechnicalPlanFilePath, paths.getTechnicalPlanFilePath),
    loadBusinessBid: () => legacy(paths.getProjectBusinessBidFilePath, paths.getBusinessBidFilePath),
    loadBidderProfile() {
      try { return profile(JSON.parse(fs.readFileSync(file, 'utf8'))); }
      catch { return profile(); }
    },
    saveBidderProfile(value) {
      const next = { ...profile(value), updated_at: new Date().toISOString() };
      const tmp = file + '.' + randomUUID() + '.tmp';
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { flag: 'wx' });
        fs.renameSync(tmp, file);
      } finally { fs.rmSync(tmp, { force: true }); }
      return { success: true, message: '投标人资料已保存', profile: next };
    },
  };
}

module.exports = { createBidderProfileStore };
