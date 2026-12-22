// 投标人资料（Bidder Profile）
//
// 作用：在招标文件解析完成之后、生成标书之前，先把「只有投标人自己才有」的
// 真实资料收集起来（主体信息、报价、证照扫描件、业绩、人员），生成时直接写进
// 正文，而不是先生成一堆占位符再回头补。
//
// 数据落盘：<projectDir>/bidder_profile.json
//   { facts: { key: string }, uploads: { key: { asset_url, file_name } }, updated_at }

const UPLOAD_TOKEN_PATTERN = /\{\{\s*UPLOAD\s*[:：]\s*([^}]+?)\s*\}\}/g;

// 文本型资料
const FACT_SECTIONS = [
  {
    id: 'entity',
    title: '一、投标人主体信息',
    desc: '用于投标函、封面、各类函件与承诺书的抬头、落款及基本信息，生成正文时自动填入。',
    items: [
      { key: 'bidder_name', label: '投标人全称', hint: '与营业执照登记名称逐字一致', required: true, requiredHit: ['投标人名称', '投标人全称', '投标人须为依法注册'] },
      { key: 'credit_code', label: '统一社会信用代码', hint: '18 位，与营业执照一致', required: true, requiredHit: ['统一社会信用代码'] },
      { key: 'legal_rep', label: '法定代表人姓名', hint: '与身份证、营业执照一致', required: true, requiredHit: ['法定代表人'] },
      { key: 'legal_rep_title', label: '法定代表人职务', hint: '如：董事长 / 总经理' },
      { key: 'address', label: '注册地址', hint: '与营业执照登记地址一致', required: true, requiredHit: ['注册地址'] },
      { key: 'contact_person', label: '投标联系人', hint: '用于投标函联系信息' },
      { key: 'contact_phone', label: '联系电话', hint: '手机号' },
      { key: 'bank_info', label: '开户银行及账号', hint: '基本存款账户信息' },
      { key: 'postcode', label: '邮政编码', hint: '' },
    ],
  },
  {
    id: 'pricing',
    title: '二、投标报价与服务承诺',
    desc: '用于投标函报价、开标一览表、报价表、工期承诺。留空的项目在正文里仍保留待补标记。',
    items: [
      { key: 'bid_price', label: '投标总报价', hint: '含税总价，如：1836.5000 万元（大写：壹仟捌佰叁拾陆万伍仟元整）' },
      { key: 'price_detail', label: '分项报价 / 费率', hint: '每行一项，如：总监理工程师 1400 元/人·日', multiline: true, rows: 5 },
      { key: 'service_period', label: '服务期 / 工期承诺', hint: '如：自合同签订生效后至工程交工验收合格之日止' },
      { key: 'deposit_info', label: '投标保证金缴纳情况', hint: '如：已以电汇方式缴纳至招标系统生成的账户，金额 18.1901 万元' },
    ],
  },
  {
    id: 'evidence',
    title: '三、业绩、人员与财务（文字清单）',
    desc: '模型不会编造业绩和人员。这里填了，生成业绩表、人员表时就按你给的数据写。',
    items: [
      { key: 'performance_list', label: '类似项目业绩清单', hint: '每行一条：项目名称 | 合同金额 | 签订日期 | 业主单位 | 完成情况', multiline: true, rows: 6 },
      { key: 'personnel_list', label: '拟投入项目人员清单', hint: '每行一人：姓名 | 拟任岗位 | 职称 | 注册证书编号 | 从业年限', multiline: true, rows: 6 },
      { key: 'financial_summary', label: '财务数据摘要', hint: '近三年营业收入、净资产、资产负债率等', multiline: true, rows: 3 },
    ],
  },
];

// 文件型资料（扫描件 / 照片）
const UPLOAD_SECTIONS = [
  {
    id: 'license',
    title: '四、主体资格证照',
    desc: '扫描件或清晰照片，生成时插入到「资格证明文件」相关章节。',
    items: [
      { key: 'business_license', label: '营业执照', required: true, requiredHit: ['营业执照'], aliases: ['营业执照', '营业执照副本'] },
      { key: 'qualification_cert', label: '监理资质证书', required: true, requiredHit: ['资质要求', '资质证书', '监理资质'], aliases: ['资质证书', '监理资质证书', '工程监理综合资质', '化工石油工程甲级资质', '房屋建筑工程甲级资质'] },
      { key: 'safety_license', label: '安全生产许可证', aliases: ['安全生产许可证'] },
      { key: 'credit_cert', label: '信用证明 / 无重大违法记录证明', aliases: ['信用证明', '无重大违法记录', '信用中国'] },
    ],
  },
  {
    id: 'legal',
    title: '五、法定代表人相关',
    desc: '投标函、法定代表人身份证明、授权委托书里要用的证件件。',
    items: [
      { key: 'legal_id_front', label: '法定代表人身份证（正面）', required: true, aliases: ['法定代表人身份证明', '法定代表人身份证'] },
      { key: 'legal_id_back', label: '法定代表人身份证（背面）', aliases: ['法定代表人身份证背面'] },
      { key: 'authorization', label: '法定代表人授权委托书（含受托人身份证）', required: true, requiredHit: ['授权委托书'], aliases: ['授权委托书', '受托人身份证'] },
    ],
  },
  {
    id: 'performance_proof',
    title: '六、业绩证明材料',
    desc: '合同扫描件须含买卖双方盖章页；业绩超过 15 项的项目还需补充公示表信息。',
    items: [
      { key: 'contract_1', label: '类似项目合同扫描件（第 1 份）', required: true, requiredHit: ['业绩要求', '类似项目业绩'], aliases: ['合同扫描件', '业绩合同', '类似项目合同'] },
      { key: 'contract_2', label: '类似项目合同扫描件（第 2 份）', aliases: ['合同扫描件', '业绩合同'] },
      { key: 'user_proof', label: '用户证明 / 履约完成证明', aliases: ['用户证明', '履约证明', '用户评价'] },
      { key: 'bid_notice', label: '中标通知书（如有）', aliases: ['中标通知书'] },
    ],
  },
  {
    id: 'personnel',
    title: '七、拟投入人员证书',
    desc: '招标文件对总监、总监代表、监理工程师有持证要求，证书扫描件直接插到人员配置章节。',
    items: [
      { key: 'chief_cert', label: '总监理工程师注册证书', requiredHit: ['总监理工程师'], aliases: ['总监理工程师注册证书', '监理工程师注册证书'] },
      { key: 'rep_cert', label: '总监理工程师代表证书', aliases: ['总监理工程师代表'] },
      { key: 'engineer_cert', label: '监理工程师注册证书', aliases: ['监理工程师注册证', '专业监理工程师'] },
      { key: 'staff_cert', label: '监理员岗位证书', aliases: ['监理员'] },
      { key: 'social_insurance', label: '社保缴纳证明', aliases: ['社保', '社会保险'] },
      { key: 'title_cert', label: '职称证书', aliases: ['职称'] },
    ],
  },
  {
    id: 'finance',
    title: '八、财务与保证金',
    desc: '财务报表、审计报告、保证金凭证或保函。',
    items: [
      { key: 'audit_report', label: '近三年财务审计报告', aliases: ['审计报告', '财务审计'] },
      { key: 'financial_statement', label: '财务报表（资产负债表等）', aliases: ['财务报表', '资产负债表'] },
      { key: 'tax_proof', label: '纳税证明', aliases: ['纳税证明', '完税凭证'] },
      { key: 'deposit_voucher', label: '投标保证金缴纳凭证或保函', requiredHit: ['投标保证金'], aliases: ['保证金', '投标保函', '缴纳凭证'] },
    ],
  },
];

const FACT_ITEM_INDEX = new Map();
for (const section of FACT_SECTIONS) {
  for (const item of section.items) FACT_ITEM_INDEX.set(item.key, item);
}
const UPLOAD_ITEM_INDEX = new Map();
for (const section of UPLOAD_SECTIONS) {
  for (const item of section.items) UPLOAD_ITEM_INDEX.set(item.key, item);
}

function clean(value, maxLength = 4000) {
  const text = String(value == null ? '' : value).trim();
  return text.length > maxLength ? text.slice(0, maxLength) : text;
}

function createEmptyProfile() {
  return { facts: {}, uploads: {}, updated_at: null };
}

function normalizeProfile(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const profile = createEmptyProfile();
  const facts = source.facts && typeof source.facts === 'object' ? source.facts : {};
  for (const [key, value] of Object.entries(facts)) {
    if (!FACT_ITEM_INDEX.has(key)) continue;
    const text = clean(value);
    if (text) profile.facts[key] = text;
  }
  const uploads = source.uploads && typeof source.uploads === 'object' ? source.uploads : {};
  for (const [key, value] of Object.entries(uploads)) {
    if (!UPLOAD_ITEM_INDEX.has(key)) continue;
    const assetUrl = clean(value?.asset_url, 2000);
    if (!assetUrl) continue;
    profile.uploads[key] = { asset_url: assetUrl, file_name: clean(value?.file_name, 300) };
  }
  profile.updated_at = source.updated_at || null;
  return profile;
}

function hasAnyContent(profile) {
  return Object.keys(profile?.facts || {}).length > 0 || Object.keys(profile?.uploads || {}).length > 0;
}

// 已填 / 缺失统计：用于决定是否还要弹采集窗口
function profileCompletion(profile) {
  const missingRequiredUploads = [];
  for (const section of UPLOAD_SECTIONS) {
    for (const item of section.items) {
      if (item.required && !profile?.uploads?.[item.key]) missingRequiredUploads.push(item.label);
    }
  }
  const missingRequiredFacts = [];
  for (const section of FACT_SECTIONS) {
    for (const item of section.items) {
      if (item.required && !profile?.facts?.[item.key]) missingRequiredFacts.push(item.label);
    }
  }
  const filledFacts = Object.keys(profile?.facts || {}).length;
  const filledUploads = Object.keys(profile?.uploads || {}).length;
  return {
    filledFacts,
    filledUploads,
    missingRequiredFacts,
    missingRequiredUploads,
    complete: missingRequiredFacts.length === 0 && missingRequiredUploads.length === 0,
  };
}

// ===== 材料匹配 =====
// 生成阶段模型并不知道用户已经提供了什么，仍可能写出 PENDING 占位符；
// 这里按材料名称做双向包含匹配，把已经提供的材料直接落到正文里。

function normalizeMatchText(value) {
  return String(value || '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[\s、，,。.：:；;·\-—_/\\|"'“”‘’【】\[\]（）()]/g, '')
    .toLowerCase();
}

function materialMatchTokens(item) {
  const tokens = [item.label, ...(item.aliases || [])]
    .map(normalizeMatchText)
    .filter((token) => token.length >= 2);
  return [...new Set(tokens)];
}

function buildMaterials(profile) {
  const materials = [];
  for (const [key, value] of Object.entries(profile?.uploads || {})) {
    const item = UPLOAD_ITEM_INDEX.get(key);
    if (!item) continue;
    materials.push({
      key,
      kind: 'upload',
      label: item.label,
      asset_url: value.asset_url,
      file_name: value.file_name || '',
      tokens: materialMatchTokens(item),
    });
  }
  for (const [key, value] of Object.entries(profile?.facts || {})) {
    const item = FACT_ITEM_INDEX.get(key);
    if (!item) continue;
    materials.push({
      key,
      kind: 'fact',
      label: item.label,
      text: value,
      tokens: materialMatchTokens(item),
    });
  }
  return materials;
}

function tokenMatches(tokens, normalizedTitle) {
  if (!normalizedTitle) return false;
  for (const token of tokens) {
    if (token.length < 2) continue;
    if (normalizedTitle.includes(token)) return true;
    // 反向包含只在 token 足够具体时启用，避免"财务""业绩"这类短词误伤
    if (token.length >= 4 && token.includes(normalizedTitle) && normalizedTitle.length >= 2) return true;
  }
  return false;
}

// 找出与某个材料标题匹配的已提供材料；优先精确（label 命中）。
// kind 用于限定只看文件类或文字类材料，避免同名材料互相遮蔽。
function matchMaterialByTitle(title, materials, kind) {
  const normalized = normalizeMatchText(title);
  if (!normalized) return null;
  const pool = kind ? (materials || []).filter((material) => material.kind === kind) : (materials || []);
  let fallback = null;
  for (const material of pool) {
    const labelToken = normalizeMatchText(material.label);
    if (labelToken && normalized.includes(labelToken)) return material;
    if (!fallback && tokenMatches(material.tokens, normalized)) fallback = material;
  }
  return fallback;
}

function markdownForUpload(material) {
  const alt = String(material.label || '').replace(/[\[\]]/g, '');
  return `![${alt}](${material.asset_url})`;
}

// 模型按提示词写出 {{UPLOAD:材料名}}，这里确定性替换为真实图片
function replaceUploadTokens(content, materials) {
  const text = String(content || '');
  if (!text || !materials?.length) return text;
  return text.replace(UPLOAD_TOKEN_PATTERN, (full, rawName) => {
    const material = matchMaterialByTitle(rawName, materials);
    if (!material || material.kind !== 'upload') return full;
    return markdownForUpload(material);
  });
}

function hasUploadTokens(content) {
  return new RegExp(UPLOAD_TOKEN_PATTERN.source).test(String(content || ''));
}

// 已提供材料对应的简短名单，用于告诉模型"哪些不用再问用户"
function providedMaterialLabels(profile) {
  return buildMaterials(profile).map((material) => material.label);
}

// 判断某个待补槽位是否已被用户提供的材料覆盖
function isSlotSatisfiedByProfile(slotTitle, materials, kind) {
  return matchMaterialByTitle(slotTitle, materials, kind);
}

// 生成提示词片段：把用户已提供的真实资料交给模型
function formatProfileForPrompt(profile, options = {}) {
  if (!hasAnyContent(profile)) return '';
  const materials = buildMaterials(profile);
  const lines = [];

  const factLines = [];
  for (const section of FACT_SECTIONS) {
    const filled = section.items.filter((item) => profile.facts?.[item.key]);
    if (!filled.length) continue;
    factLines.push(`【${section.title.replace(/^[一二三四五六七八九十]+、/, '')}】`);
    for (const item of filled) {
      factLines.push(`- ${item.label}：${String(profile.facts[item.key]).replace(/\n/g, ' / ')}`);
    }
  }
  if (factLines.length) {
    lines.push('投标人已提供的真实信息（必须直接使用，禁止改写、禁止再写成待补充）：');
    lines.push(...factLines);
  }

  const uploadMaterials = materials.filter((material) => material.kind === 'upload');
  if (uploadMaterials.length) {
    lines.push('投标人已提供的证照材料（需要在正文中展示时，原样写出 {{UPLOAD:材料名}}，系统会自动替换为真实图片，不要自己编造图片链接）：');
    for (const material of uploadMaterials) {
      lines.push(`- ${material.label}`);
    }
    if (options.forOutline) {
      lines.push('目录中涉及上述材料的章节，描述里要明确"已提供对应扫描件"。');
    }
  }

  return lines.join('\n');
}

// 供采集界面使用：随招标文件解析结果自适应，只列出本项目真正相关的项目。
// requiredOnly=true 时：必填项 + requiredHit 命中招标文件原文的项，并标注 why（required / hit）。
function buildSchemaForPrompt({ analysisText = '', requiredOnly = false } = {}) {
  const haystack = String(analysisText || '');
  const hit = (keywords) => {
    if (!keywords || !keywords.length) return false;
    return keywords.some((keyword) => haystack.includes(keyword));
  };
  const filterItems = (items) => {
    if (!requiredOnly) return items.map((item) => ({ ...item }));
    const picked = [];
    for (const item of items) {
      if (item.required) picked.push({ ...item, why: 'required' });
      else if (hit(item.requiredHit)) picked.push({ ...item, why: 'hit' });
    }
    return picked;
  };
  return {
    factSections: FACT_SECTIONS.map((section) => ({ ...section, items: filterItems(section.items) })).filter((section) => section.items.length),
    uploadSections: UPLOAD_SECTIONS.map((section) => ({ ...section, items: filterItems(section.items) })).filter((section) => section.items.length),
  };
}

module.exports = {
  FACT_SECTIONS,
  UPLOAD_SECTIONS,
  buildMaterials,
  buildSchemaForPrompt,
  createEmptyProfile,
  formatProfileForPrompt,
  hasAnyContent,
  hasUploadTokens,
  isSlotSatisfiedByProfile,
  markdownForUpload,
  matchMaterialByTitle,
  normalizeMatchText,
  normalizeProfile,
  profileCompletion,
  providedMaterialLabels,
  replaceUploadTokens,
};
