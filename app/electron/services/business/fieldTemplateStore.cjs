const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { reusable } = require('./fieldPolicy.mjs');

function validate(items) {
  if (!Array.isArray(items)) throw new Error('企业模板列表无效');
  const names = new Set();
  return items.map(item => {
    const name = typeof item?.name === 'string' && item.name.trim();
    if (!name || names.has(name)) throw new Error('模板名称为空或重复');
    names.add(name);
    const fields = item.fields;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields) || !Object.keys(fields).length)
      throw new Error('请至少填写一个企业字段');
    for (const [key, value] of Object.entries(fields)) {
      if (key !== key.trim() || !reusable(key) || typeof value !== 'string' || !value.trim())
        throw new Error('企业模板只能保存非空的固定资料，请移除项目岗位、报价和日期等字段');
    }
    return {name, fields};
  });
}

function createFieldTemplateStore(registries) {
  function load(companyId) {
    const company = registries.load(companyId);
    const file = registries.fieldTemplatePath(companyId);
    let stat;
    try { stat = fs.lstatSync(file); }
    catch (error) {
      if (error.code === 'ENOENT') return {revision:0, items:[]};
      throw error;
    }
    if (!stat.isFile()) throw new Error('企业模板文件异常');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.companyId !== company.id || !Number.isSafeInteger(data.revision) || data.revision < 1)
      throw new Error('企业模板文件与当前公司不匹配或已损坏');
    return {revision:data.revision, items:validate(data.items)};
  }

  function save(companyId, items, revision) {
    const current = load(companyId);
    if (current.revision !== revision) throw new Error('企业模板已变化，请重新读取后再保存');
    const next = {revision: revision + 1, items: validate(items)};
    const file = registries.fieldTemplatePath(companyId);
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temp, JSON.stringify({companyId, ...next}), {flag:'wx', mode:0o600});
      fs.renameSync(temp, file);
    } finally { fs.rmSync(temp, {force:true}); }
    return next;
  }
  return { load, save };
}

module.exports = { createFieldTemplateStore };
