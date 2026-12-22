const fs = require('node:fs');
const path = require('node:path');

const ROOT_ID = '@legacy'; // 不属于项目目录 ID 的取值范围。
const FILES = { technical: 'technical_plan.json', business: 'business_bid.json' };

function validId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
    && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id);
}

function stat(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

function readJson(file) {
  if (!stat(file)?.isFile()) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error instanceof SyntaxError || error.code === 'ENOENT') return null;
    throw error;
  }
}

// 这里不能复用项目 store 或 paths：它们在解析路径时可能建目录、迁移旧数据。
function workspace(app) {
  const primary = path.join(app.getPath('appData'), 'yibiao-workspace');
  const info = stat(primary);
  if (info) return info.isDirectory() ? primary : null;
  const fallback = path.join(app.getPath('userData'), 'workspace');
  return stat(fallback)?.isDirectory() ? fallback : null;
}

function indexedProjects(root) {
  const dir = path.join(root, 'projects');
  if (!stat(dir)?.isDirectory()) return [];
  const rows = readJson(path.join(dir, 'index.json'))?.projects;
  return Array.isArray(rows) ? rows.filter(row => validId(row?.id)) : [];
}

function createHistoryReader(app) {
  function list() {
    const root = workspace(app);
    if (!root) return [];
    const projects = indexedProjects(root).map(({ id, name, updatedAt }) => ({
      id, name: typeof name === 'string' && name.trim() ? name : id,
      updatedAt: typeof updatedAt === 'string' ? updatedAt : '',
    }));
    const legacy = Object.values(FILES).map(file => stat(path.join(root, file)))
      .filter(info => info?.isFile());
    if (legacy.length) {
      const latest = Math.max(...legacy.map(info => info.mtimeMs));
      projects.push({ id: ROOT_ID, name: '旧版单项目', updatedAt: new Date(latest).toISOString() });
    }
    return projects;
  }

  function read(id, kind) {
    if (kind !== 'technical' && kind !== 'business') return null;
    if (id !== ROOT_ID && !validId(id)) return null;
    const root = workspace(app);
    if (!root) return null;
    if (id === ROOT_ID) return readJson(path.join(root, FILES[kind]));
    if (!indexedProjects(root).some(row => row.id === id)) return null;
    const dir = path.join(root, 'projects', id);
    if (!stat(dir)?.isDirectory()) return null;
    return readJson(path.join(dir, FILES[kind]));
  }

  return { list, read };
}

module.exports = { createHistoryReader };
