const {moneyUpper, normalizeBidAmount} = require('./quickCheck.cjs');
const {companyLabels} = require('./fieldPolicy.mjs');

const bidAmountField = /^(?:投标保证金|投标报价|第[一二三四五六七八九十百零〇两\d]+标段报价)$/;
const lowerQuoteKeys = ['报价','含税金额','含税金额（元）','投标报价'];
const upperQuoteKeys = ['报价大写','大写','含税金额大写'];

function prepareData(input,registry,plan,exceptions) {
  const company = registry.tables.company;
  const row = company.length === 1 ? company[0].fields : {};
  if (company.length > 1) exceptions.push({code:'conflict',label:'公司信息冲突',detail:'该公司有多行基本信息，未自动套用。请在台账核对。'});
  const fields = {...row,...plan.fields,...input.fields};
  for (const group of companyLabels) {
    const filled = group.filter(key => input.fields?.[key]?.trim());
    if (!filled.length) continue;
    for (const key of group) fields[key] = input.fields[key]?.trim() || input.fields[filled[0]];
  }
  fields.投标人名称 ||= fields.公司名称 || fields.单位名称 || fields.企业名称 || registry.name;
  for (const key of Object.keys(fields).filter(key=>bidAmountField.test(key))) {
    if (fields[key] == null || String(fields[key]).trim() === '') continue;
    const amount = normalizeBidAmount(fields[key]);
    fields[key] = amount;
    fields[key+'大写'] = moneyUpper(amount);
    if (!amount) exceptions.push({code:'field',label:key,detail:'无法提取唯一的小写金额，请补填准确金额。'});
  }
  const order = new Map((input.order || []).map((id,i)=>[id,i]));
  const rank = row=>order.get(row.id) ?? Infinity;
  const tables = Object.fromEntries(Object.entries(plan.tables).map(([k,rows])=>[k,rows.map(r=>r.fields)]));
  const people = [...plan.tables.people].sort((a,b)=>rank(a)-rank(b));
  tables.people = people.map(row=>row.fields);
  tables.company = [row];
  tables.quote = (input.quote || []).map((row,i)=>{
    const raw = lowerQuoteKeys.map(key=>row[key]).filter(value=>value != null && String(value).trim());
    if (!raw.length) return row;
    const amounts = new Set(raw.map(normalizeBidAmount));
    const amount = amounts.size === 1 ? amounts.values().next().value : '';
    if (!amount) exceptions.push({code:'field',label:'投标报价',detail:'报价表第 '+(i+1)+' 行无法提取唯一的小写金额。'});
    const upper = moneyUpper(amount);
    return {...row, ...Object.fromEntries([...lowerQuoteKeys.map(key=>[key,amount]), ...upperQuoteKeys.map(key=>[key,upper])])};
  });
  if (!tables.quote.length && fields.投标报价) tables.quote.push({含税金额:fields.投标报价,报价大写:fields.投标报价大写});
  return {fields,tables,images:{},sections:plan.sections,people};
}

module.exports = {prepareData};
