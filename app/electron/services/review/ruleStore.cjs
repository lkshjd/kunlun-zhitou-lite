const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function field(value, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error('审核规则字段为空或过长。');
  return value.trim();
}

function normalizeRule(rule) {
  if (!Array.isArray(rule?.items) || !rule.items.length) throw new Error('审核规则至少需要一个检查项。');
  const items = rule.items.map(item => ({ id: field(item?.id, 128), name: field(item?.name, 220), prompt: field(item?.prompt, 10000) }));
  if (new Set(items.map(item => item.id)).size !== items.length) throw new Error('审核规则检查项编号重复。');
  return { id: field(rule.id, 128), name: field(rule.name, 220), category: field(rule.category, 220), items };
}

function createReviewRuleStore(app) {
  const file = path.join(app.getPath('userData'), 'review_rules.json');
  function list() {
    try {
      const rules = JSON.parse(fs.readFileSync(file, 'utf8')).map(normalizeRule);
      if (new Set(rules.map(rule => rule.id)).size !== rules.length) throw new Error('重复编号');
      return rules;
    } catch (error) {
      if (error.code === 'ENOENT') {
        const presets = require('./presets.json');
        return write(presets.map(({ label, prompt }, index) => normalizeRule({
          id: 'preset-' + (index + 1), name: label, category: '预设规则',
          items: [{ id: 'preset-item-' + (index + 1), name: label, prompt }],
        })));
      }
      throw new Error('无法读取审核规则库，请检查文件内容和访问权限。', { cause: error });
    }
  }
  function write(rules) {
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify(rules, null, 2), { flag: 'wx' });
      fs.renameSync(temp, file);
      return rules;
    } catch (error) {
      fs.rmSync(temp, { force: true });
      throw new Error('审核规则保存失败，请检查目录权限。', { cause: error });
    }
  }
  return {
    list,
    save(value) {
      const rule = normalizeRule(value);
      const rules = list();
      const index = rules.findIndex(entry => entry.id === rule.id);
      if (index < 0) rules.push(rule);
      else rules[index] = rule;
      return write(rules);
    },
    remove(value) {
      const id = field(value, 128);
      return write(list().filter(rule => rule.id !== id));
    },
  };
}

module.exports = { createReviewRuleStore };
