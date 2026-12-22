export const baseFields = ['投标报价', '投标保证金', '投标日期'];

// 仅等价表头可以互填；注册地址和通讯地址可能不同。
export const companyLabels = [
  ['企业统一社会信用代码', '统一社会信用代码', '社会信用代码'],
  ['投标人名称', '公司名称', '企业名称', '单位名称'],
  ['邮编', '邮政编码'], ['注册资金', '注册资本'],
  ['法定代表人', '法定代表人姓名'], ['银行账号', '银行帐号', '账号'],
  ['成立时间', '成立日期'],
];

export function fieldKey(key) {
  return companyLabels.find(group => group.includes(key))?.[0] ?? key;
}

export function projectRole(key) {
  const label = key.replace(/\s/g, '');
  return /技术负责人|项目负责人|项目经理|项目总监|总监理工程师|专业监理工程师|现场监理员|拟派人员|拟任人员/.test(label)
    || /^(?:总监|监理员|专监)(?:姓名|名称|人选|证书编号|签字)?[：:]?$/.test(label);
}

export function reusable(key) {
  const label = key.replace(/\s/g, '').replace(/[：:]$/, '');
  return !!label && !projectRole(key) && !baseFields.includes(label) &&
    !/投标报价|投标保证金|投标日期|投标截止|标段|招标人|项目名称|项目编号|招标编号|投标有效期|委托代理人/.test(label) &&
    !['__proto__', 'constructor', 'prototype'].includes(label);
}
