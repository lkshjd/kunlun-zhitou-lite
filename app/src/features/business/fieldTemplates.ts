export type Fields = Record<string, string>;
export type FieldTemplate = { name: string; fields: Fields };
import { fieldKey, reusable } from '../../../electron/services/business/fieldPolicy.mjs';
export { baseFields, reusable, projectRole } from '../../../electron/services/business/fieldPolicy.mjs';
export type FieldLibrary = { revision: number; items: FieldTemplate[] };

export function readTemplates(raw: string | null): FieldTemplate[] {
  if (raw === null) return [];
  const list = JSON.parse(raw);
  if (!Array.isArray(list) || !list.every(item => typeof item?.name === 'string' && item.name.trim()
    && item.fields && typeof item.fields === 'object' && !Array.isArray(item.fields)
    && Object.keys(item.fields).length && Object.entries(item.fields).every(([key, value]) =>
      (!['__proto__','constructor','prototype'].includes(key)) && typeof value === 'string' && value.trim()))) throw new Error('模板内容无效');
  // 旧模板中的项目岗位不参与预览和套用，其他企业字段仍可使用。
  return (list as FieldTemplate[]).map(({name, fields}) => ({
    name, fields: Object.fromEntries(Object.entries(fields).filter(([key]) => reusable(key))),
  })).filter(item => Object.keys(item.fields).length);
}

// 模板只填空白。切换或撤销时仅收回仍保持原值的字段。
export function applyFields(current: Fields, previous: Fields, next: Fields) {
  const fields = { ...current };
  for (const [key, value] of Object.entries(previous)) {
    if (fields[key] === value) delete fields[key];
  }
  const filled = new Set(Object.keys(fields).filter(key => fields[key].trim()).map(fieldKey));
  const added = Object.fromEntries(Object.entries(next).filter(([key, value]) =>
    reusable(key) && value.trim() && !filled.has(fieldKey(key))));
  return { fields: { ...fields, ...added }, added };
}
