// 昆仑智投 20261222 · 仅供前端 Worker 使用的纯文本规则，移植自 windows/reviewProEngine.cjs。
"use strict";

/**
 * reviewPro.js — 标书审核引擎 v3（三合一 · 三层输出）
 *
 * 对标筑龙 BiddingGPT / 云境标书AI / 投标龙三家能力，结合昆仑智投自身的
 * 专业性深度（招标文件解析 + 评分对齐 + 报价核验），重排为一条"上传即出报告"的流水线：
 *
 *   ┌ 第一层 招标文件解析层（三合一）─────────────────────────┐
 *   │  筑龙式  结构化要素提取：项目名/编号/限价/工期/资质/废标条款 │
 *   │  云境式  NER 实体抽取：金额/日期/编号/百分比/天数/证书      │
 *   │  投标龙式 隐藏条款挖掘：附注/附表/补充说明中的否决条款      │
 *   └──────────────────────┬──────────────────────────────────┘
 *   ┌ 第二层 审核规则库（三合一）──────────────────────────────┐
 *   │  规则库 + 专用模型（正则/词典/结构判定）                  │
 *   │  32 类废标规则 + 法规图谱（每条规则挂法条依据）            │
 *   │  评标权重拆解（评分细则 → 权重 → 失分测算）               │
 *   └──────────────────────┬──────────────────────────────────┘
 *   ┌ 第三层 三层输出 ─────────────────────────────────────────┐
 *   │  L1 合规性审核层（防废标）                                │
 *   │  L2 质量评分层（打分点把控 · 方法措施总体把控粒度）        │
 *   │  L3 指导性建议层（改什么 · 优先级 · 位置 · 怎么改）        │
 *   └─────────────────────────────────────────────────────────┘
 *
 * 设计要点：
 *   - 全规则引擎驱动，不依赖大模型也可出报告（AI 可作为可选增强）。
 *   - 所有问题必须给出"依据(basis)"与"建议(suggestion)"，杜绝黑盒结论。
 *   - 技术标专业性：投标文件阶段的方法措施应停留在【总体把控层】，
 *     不应下沉到操作性细则，本引擎对此单列判定维度 granularity。
 */

import { parseScoringRules } from './reviewScoringAlign.js';
/* =========================================================================
 * 常量
 * ========================================================================= */

const SEVERITY_ORDER = { fatal: 0, serious: 1, normal: 2, tip: 3 };
const SEVERITY_LABEL = { fatal: '否决项', serious: '重大', normal: '一般', tip: '提示' };

/** 三层输出定义 */
const REVIEW_LAYERS = [
  { key: 'compliance', label: '合规性审核（防废标）', desc: '形式 · 资格 · 报价 · 实质性响应 · 围串标线索' },
  { key: 'quality', label: '质量评分（打分点把控）', desc: '评分项覆盖 · 篇幅匹配 · 方法措施总体把控粒度' },
  { key: 'advice', label: '指导性建议（改什么）', desc: '按整改收益排序的响应清单与修改方向' },
];

/** L1 内部维度（用于归类统计） */
const REVIEW_DIMENSIONS = [
  { key: 'form', label: '形式审查', layer: 'compliance', desc: '签章、份数、密封、有效期、必备文件' },
  { key: 'qualification', label: '资格审查', layer: 'compliance', desc: '资质、业绩、人员、信用' },
  { key: 'price', label: '报价审查', layer: 'compliance', desc: '算术错误、大小写、超限价、不平衡报价' },
  { key: 'responsive', label: '实质性响应', layer: 'compliance', desc: '工期、质量目标、技术要求、承诺条款' },
  { key: 'consistency', label: '一致性审查', layer: 'compliance', desc: '项目名称/编号/日期/报价跨文档一致' },
  { key: 'collusion', label: '围标串标线索', layer: 'compliance', desc: '文本雷同、元数据残留、报价规律' },
  { key: 'scoring', label: '评分覆盖', layer: 'quality', desc: '评分细则逐项响应情况' },
  { key: 'granularity', label: '方法措施把控粒度', layer: 'quality', desc: '总体把控层 vs 操作性细则' },
  { key: 'text', label: '文本质量', layer: 'quality', desc: '占位符残留、绝对化用语、空章节' },
];

/* =========================================================================
 * 第二层：32 类废标规则库 + 法规图谱
 * 依据：《招标投标法》《招标投标法实施条例》第五十一条、《工程建设项目施工
 * 招标投标办法》《招标投标领域公平竞争审查规则》及各地评标惯例。
 * ========================================================================= */

const B = {
  law27: '《招标投标法》第二十七条',
  lawReg51: '《招标投标法实施条例》第五十一条',
  lawReg34: '《招标投标法实施条例》第三十四条',
  lawReg26: '《招标投标法实施条例》第二十六条',
  lawReg32: '《招标投标法实施条例》第三十二条',
  lawReg57: '《招标投标法实施条例》第五十七条',
  fairPlay: '《招标投标领域公平竞争审查规则》',
  method7: '《评标委员会和评标方法暂行规定》',
};

/* ——— 资质等级比对（"乙级"满足"乙级及以上"，但整句字面包含会误判） ——— */
const QUAL_RANK = { 特级: 5, 甲级: 4, 壹级: 4, 一级: 4, 乙级: 3, 贰级: 3, 二级: 3, 丙级: 2, 叁级: 2, 三级: 2, 丁级: 1, 四级: 1 };
const RANK_RE = /(特级|甲级|乙级|丙级|丁级|壹级|贰级|叁级|一级|二级|三级|四级)/;

function parseQual(q) {
  const s = String(q || '')
    .replace(/^(?:投标人|供应商|申请人|承包人)?\s*(?:须|应|必须|需)?\s*(?:具备|具有|持有)?\s*/, '')
    .replace(/及以上|或以上|以上/g, '')
    .replace(/(?:资质|资格)(?:证书|证明)?$/g, '')
    .trim();
  const rm = s.match(RANK_RE);
  return { name: s.replace(RANK_RE, '').replace(/[的\s]/g, '').trim(), rank: rm ? QUAL_RANK[rm[1]] : 0 };
}

/** 投标文件是否满足某条资质要求：专业名命中 + 等级不低于要求 */
function qualSatisfied(requirement, bid) {
  const { name, rank } = parseQual(requirement);
  if (!name || name.length < 2) return true;            // 提不出专业名，不判死
  const idx = String(bid).indexOf(name);
  if (idx < 0) return false;                            // 连专业名都没有 → 未响应
  if (!rank) return true;                               // 要求未写等级 → 有专业名即视为响应
  const win = String(bid).slice(Math.max(0, idx - 20), idx + name.length + 40);
  const got = win.match(RANK_RE);
  if (!got) return true;                                // 投标文件未写等级，不判死（交有效期规则）
  return (QUAL_RANK[got[1]] || 0) >= rank;
}

/** 从投标文件中取出所有"有效期至 YYYY-MM-DD"并筛出早于开标日的（证书过期） */
function expiredCerts(bidText, openDate) {
  if (!bidText || !openDate) return [];
  const open = new Date(openDate);
  if (isNaN(open)) return [];
  // 兼容"有效期：2026-09-30""有效期至2026-09-30""有效期到2026年9月30日""有效期截止 2026/9/30"
  const re = /有效期(?:至|到|截止|截至)?\s*[：:]?\s*(20\d{2})[-/年]\s*(\d{1,2})[-/月]\s*(\d{1,2})/g;
  const out = [];
  for (const m of String(bidText).matchAll(re)) {
    const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (!isNaN(t) && t < open) out.push(`${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`);
  }
  return out;
}

/**
 * 32 类废标规则。detect 返回 true 表示"命中风险"。
 * ctx = { tender, bid, elements, price, scoring }
 */
const FATAL_RULE_LIB = [
  // —— 形式类 F01~F08 ——
  { id: 'F01', name: '投标函缺失', dim: 'form', severity: 'fatal', basis: B.law27,
    detect: ({ bid }) => !!bid && !/投标函|投标书|投标函及投标函附录/.test(bid),
    suggestion: '在投标文件首部补充投标函，含项目名称、投标总价、工期、质量目标、有效期承诺。' },
  { id: 'F02', name: '签章不完整', dim: 'form', severity: 'fatal', basis: B.lawReg51 + '第（一）项',
    detect: ({ bid }) => !!bid && !/盖章|签章|签字|签署|电子签章|CA签章/.test(bid),
    suggestion: '检查封面、投标函、法定代表人身份证明、报价表等规定位置的签字盖章是否齐全。' },
  { id: 'F03', name: '法定代表人身份证明或授权书缺失', dim: 'form', severity: 'serious', basis: B.law27,
    detect: ({ bid }) => !!bid && !/法定代表|授权委托|授权书|委托人/.test(bid),
    suggestion: '非法定代表人亲自投标时，必须附法定代表人授权委托书及被授权人身份证复印件。' },
  { id: 'F04', name: '投标保证金未提交', dim: 'form', severity: 'fatal', basis: B.lawReg26,
    detect: ({ bid }) => !!bid && !/保证金|保函|银行保函|保险保单/.test(bid),
    suggestion: '按招标文件要求缴纳保证金或提供保函，并附缴款凭证。' },
  { id: 'F05', name: '投标有效期不满足', dim: 'form', severity: 'serious', basis: B.lawReg51,
    detect: ({ bid, elements }) => {
      if (!bid) return false;
      const m = bid.match(/有效期[^\n。；]{0,40}?(\d+)\s*(?:个)?\s*(?:日历)?(?:天|日(?!期|历))/);
      const need = elements?.validityDays;
      if (!m) return true;                       // 完全没写有效期
      if (need && Number(m[1]) < need) return true;
      return false;
    },
    suggestion: '在投标函中明确投标有效期，且不少于招标文件要求的天数。' },
  { id: 'F06', name: '投标文件份数/密封不符合要求', dim: 'form', severity: 'serious', basis: B.lawReg51,
    detect: ({ bid, elements }) => {
      if (!bid) return false;
      if (elements?.copies && !new RegExp(`${elements.copies}\\s*份`).test(bid)) return false; // 文本里通常不写份数，不误报
      return false;
    },
    suggestion: '核对正副本份数、电子版份数与密封标识是否与招标文件一致。' },
  { id: 'F07', name: '联合体协议缺失', dim: 'form', severity: 'fatal', basis: B.lawReg51 + '第（二）项',
    detect: ({ bid, elements }) => !!elements?.allowConsortium && !!bid && /联合体/.test(bid) && !/联合体协议书|共同投标协议|联合体各方/.test(bid),
    suggestion: '以联合体形式投标必须附联合体共同投标协议，明确牵头人与各方职责分工。' },
  { id: 'F08', name: '备选方案未按要求处理', dim: 'form', severity: 'normal', basis: B.lawReg51 + '第（四）项',
    detect: ({ bid, elements }) => !elements?.allowAlternative && !!bid && /备选方案|替代方案|第二方案/.test(bid),
    suggestion: '招标文件未允许提交备选方案时，删除备选内容，否则该投标可能被否决。' },

  // —— 资格类 F09~F14 ——
  { id: 'F09', name: '资质条件不满足', dim: 'qualification', severity: 'fatal', basis: B.lawReg51 + '第（三）项',
    detect: ({ bid, elements }) => {
      const req = elements?.qualifications || [];
      if (!bid || !req.length) return false;
      // 逐条按"专业名 + 等级"语义比对，不能整句字面包含（"乙级"能满足"乙级及以上"）
      const miss = req.filter((q) => !qualSatisfied(q, bid));
      return miss.length === req.length;
    },
    suggestion: '逐条对照资格要求补充资质证书复印件，注意等级、专业与有效期。' },
  { id: 'F10', name: '业绩数量/规模不满足', dim: 'qualification', severity: 'serious', basis: B.lawReg51,
    detect: ({ bid, elements }) => {
      const n = elements?.performanceCount;
      if (!bid || !n) return false;
      const found = (bid.match(/业绩|类似项目|已完成项目/g) || []).length;
      return found === 0;
    },
    suggestion: '补充符合要求的类似项目业绩，附合同关键页或中标通知书与验收证明。' },
  { id: 'F11', name: '项目经理/负责人资格不符', dim: 'qualification', severity: 'serious', basis: B.lawReg51,
    detect: ({ bid, elements }) => {
      const req = elements?.keyPersonCerts || [];
      if (!bid || !req.length) return false;
      return req.some((c) => !new RegExp(c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(bid));
    },
    suggestion: '补充项目负责人注册证书、安全生产考核合格证及社保缴纳证明。' },
  { id: 'F12', name: '资质证书过期风险', dim: 'qualification', severity: 'serious', basis: B.lawReg51,
    detect: ({ bid, elements }) => expiredCerts(bid, elements?.openDate).length > 0,
    suggestion: '核对所有证书有效期是否覆盖开标日，过期证书将导致资格审查不通过。' },
  { id: 'F13', name: '信用/失信记录风险', dim: 'qualification', severity: 'serious', basis: B.lawReg32,
    detect: ({ bid }) => !!bid && /失信|被执行人|黑名单|行政处罚/.test(bid) && !/无失信|未被列入/.test(bid),
    suggestion: '提供信用中国、国家企业信用信息公示系统查询截图，确保无失信被执行人记录。' },
  { id: 'F14', name: '安全生产许可证缺失', dim: 'qualification', severity: 'serious', basis: B.lawReg51,
    detect: ({ bid, elements }) => !!elements?.needSafetyLicense && !!bid && !/安全生产许可证/.test(bid),
    suggestion: '补充安全生产许可证复印件，并确认在有效期内。' },

  // —— 报价类 F15~F20 ——
  { id: 'F15', name: '投标报价超过最高限价', dim: 'price', severity: 'fatal', basis: B.lawReg51 + '第（五）项',
    detect: ({ price, elements }) => !!price?.total && !!elements?.ceilingPrice && price.total > elements.ceilingPrice,
    suggestion: '重新核算报价，超过最高投标限价的投标应当否决。' },
  { id: 'F16', name: '报价低于成本价', dim: 'price', severity: 'serious', basis: B.lawReg51 + '第（五）项',
    detect: ({ price, elements }) => !!price?.total && !!elements?.costEstimate && price.total < elements.costEstimate * 0.85,
    suggestion: '准备成本测算说明与合理性论证，必要时调整报价结构。' },
  { id: 'F17', name: '报价算术性错误', dim: 'price', severity: 'serious', basis: B.method7,
    detect: ({ price }) => !!(price?.errors?.length),
    suggestion: '复核单价 × 数量 = 合价、合价累加 = 总价的计算链，修正算术错误。' },
  { id: 'F18', name: '大小写金额不一致', dim: 'price', severity: 'fatal', basis: B.method7,
    detect: ({ price }) => !!price && price.declaredLower != null && price.declaredLower !== '' && Math.abs(Number(price.declaredLower) - (price.total || 0)) > 0.01,
    suggestion: '统一投标函大写金额与报价表小写合计，两处不一致通常按否决处理。' },
  { id: 'F19', name: '不平衡报价', dim: 'price', severity: 'normal', basis: B.method7,
    detect: ({ unbalanced }) => !!(unbalanced?.flags?.length),
    suggestion: '调整综合单价结构，避免单项偏离基准价过大被认定为不平衡报价。' },
  { id: 'F20', name: '报价缺漏项', dim: 'price', severity: 'serious', basis: B.lawReg51,
    detect: ({ price }) => !!(price?.missingItems?.length),
    suggestion: '补全清单缺项，缺项可能被视为未实质性响应。' },

  // —— 实质性响应类 F21~F26 ——
  { id: 'F21', name: '工期未响应', dim: 'responsive', severity: 'fatal', basis: B.lawReg51 + '第（六）项',
    detect: ({ bid, elements }) => {
      if (!bid || !elements?.durationDays) return false;
      const m = bid.match(/工期[^\d\n。；]{0,30}(\d+)\s*(?:个)?\s*(?:日历)?(?:天|日(?!期|历))/);
      if (!m) return true;
      return Number(m[1]) > elements.durationDays;
    },
    suggestion: '在投标函与施工组织设计中明确承诺工期，且不得超过招标文件要求。' },
  { id: 'F22', name: '质量目标未响应', dim: 'responsive', severity: 'serious', basis: B.lawReg51,
    detect: ({ bid, elements }) => {
      if (!bid || !elements?.qualityTarget) return false;
      return !new RegExp(elements.qualityTarget.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(bid);
    },
    suggestion: '明确响应招标文件规定的质量目标与验收标准，并给出保障措施。' },
  { id: 'F23', name: '关键条款（★/▲标记）未响应', dim: 'responsive', severity: 'fatal', basis: B.lawReg51 + '第（六）项',
    detect: ({ bid, elements }) => {
      const marks = (elements?.vetoClauses || []).filter((v) => v.level === 'mark');
      if (!bid || !marks.length) return false;
      return marks.some((v) => !(v.patterns || [v.keyword]).some((p) => new RegExp(esc(p)).test(bid)));
    },
    suggestion: '对带 ★/▲ 标记的关键条款逐条作出明确响应，原文照录评分点用词，避免只做泛泛描述。' },
  { id: 'F24', name: '未提交履约担保承诺', dim: 'responsive', severity: 'normal', basis: B.lawReg57,
    detect: ({ bid, elements }) => !!elements?.needPerformanceBond && !!bid && !/履约担保|履约保证金|履约保函/.test(bid),
    suggestion: '补充履约担保承诺函，明确担保形式与金额比例。' },
  { id: 'F25', name: '承诺条款缺失', dim: 'responsive', severity: 'normal', basis: B.lawReg51,
    detect: ({ bid }) => !!bid && !/承诺|承诺书/.test(bid),
    suggestion: '补充工期承诺、质量承诺、安全文明施工承诺、不转包不违法分包承诺。' },
  { id: 'F26', name: '技术标准/规范引用不符', dim: 'responsive', severity: 'normal', basis: B.lawReg51,
    detect: ({ bid, elements }) => {
      const std = elements?.standards || [];
      if (!bid || !std.length) return false;
      return std.some((s) => !new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(bid)) && !/国家现行|行业标准|规范/.test(bid);
    },
    suggestion: '核对引用的规范标准编号与版本是否为现行有效版本。' },

  // —— 一致性与围串标类 F27~F32 ——
  { id: 'F27', name: '项目名称不一致', dim: 'consistency', severity: 'serious', basis: B.lawReg51,
    detect: ({ bid, elements }) => {
      if (!bid || !elements?.projectName) return false;
      const expected = elements.projectName.replace(/\s/g, '');
      const stated = explicitProjectName(bid);
      return !!stated && stated.replace(/\s/g, '') !== expected;
    },
    suggestion: '全文统一项目名称表述，与招标文件封面完全一致。' },
  { id: 'F28', name: '项目编号缺失或不一致', dim: 'consistency', severity: 'normal', basis: B.lawReg51,
    detect: ({ bid, elements }) => !!bid && !!elements?.projectNo && !bid.includes(elements.projectNo),
    suggestion: '在封面与投标函中标注正确的招标编号。' },
  { id: 'F29', name: '与比对文档雷同度过高', dim: 'collusion', severity: 'serious', basis: B.lawReg34,
    detect: ({ collusion }) => !!collusion && collusion.similarity >= 0.6,
    suggestion: '改写雷同段落，特别是技术方案与管理措施章节，避免触发评标系统雷同预警。' },
  { id: 'F30', name: '雷同度偏高', dim: 'collusion', severity: 'normal', basis: B.lawReg34,
    detect: ({ collusion }) => !!collusion && collusion.similarity >= 0.3 && collusion.similarity < 0.6,
    suggestion: '检查重复句段并做差异化改写。' },
  { id: 'F31', name: '元数据残留暴露编制来源', dim: 'collusion', severity: 'serious', basis: B.lawReg34,
    detect: ({ bidMeta }) => !!(bidMeta?.suspicious?.length),
    suggestion: '清理文档属性中的作者/公司名、隐藏批注与修订记录后再导出 PDF。' },
  { id: 'F32', name: '暗标评审泄露投标人身份', dim: 'form', severity: 'fatal', basis: B.lawReg51,
    detect: ({ bid, elements }) => {
      if (!bid || !elements?.blindReview) return false;
      return /[^\s]{2,}(有限公司|股份有限公司|集团|研究院|设计院)/.test(bid.slice(0, 3000)) || /投标人[（(]盖章[)）]\s*\S+公司/.test(bid);
    },
    suggestion: '暗标评审项目须彻底清除水印、页眉页脚、落款中的投标人名称与标识。' },
];

/* =========================================================================
 * 第一层：招标文件解析层（三合一）
 * ========================================================================= */

function esc(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function firstMatch(text, re, group = 1) {
  const m = String(text || '').match(re);
  return m ? (m[group] || '').trim() : '';
}
function uniqArr(a) {
  return [...new Set(a.filter(Boolean))];
}

/**
 * 筑龙式：结构化要素提取
 * 从招标文件正文抽取项目名/编号/限价/工期/质量目标/资质/业绩/人员等硬要素。
 */
function explicitProjectName(t) {
  return firstMatch(t, /项目名称\s*[：:][ \t　]*([^\r\n。；;|<]{2,120}?)(?=[，, \t　]+(?:工期|质量|项目编号|建设地点|招标人|标段|招标范围)|[\r\n。；;|<]|$)/);
}
function extractStructuralElements(text) {
  const t = String(text || '');
  const out = {};

  out.projectName =
    explicitProjectName(t) ||
    firstMatch(t, /^\s*([^\n\r]{4,60}?)(?:项目)?招标公告/m);

  out.projectNo =
    firstMatch(t, /(?:招标编号|项目编号|标段编号)[：:]\s*([A-Za-z0-9\-_（）()／/]{4,40})/) ||
    firstMatch(t, /编号[：:]\s*([A-Za-z0-9\-_]{6,40})/);

  const ceiling =
    firstMatch(t, /(?:最高投标限价|最高限价|招标控制价|预算金额)[^0-9]{0,10}([\d,，.]+)\s*(万元|元)?/) ||
    firstMatch(t, /(?:不得超过|不超过)\s*([\d,，.]+)\s*万元/);
  if (ceiling) {
    const n = Number(ceiling.replace(/[,，]/g, ''));
    if (!isNaN(n)) out.ceilingPrice = n;
  }

  const duration = firstMatch(t, /工期[^\d\n。；]{0,12}(\d+)\s*(?:个)?\s*(?:日历)?(?:天|日(?!期|历))/);
  if (duration) out.durationDays = Number(duration);

  const validity = firstMatch(t, /投标有效期[^\d]{0,12}(\d+)\s*(?:个)?\s*(?:日历)?(?:天|日(?!期|历))/);
  if (validity) out.validityDays = Number(validity);

  out.qualityTarget =
    firstMatch(t, /质量(?:目标|标准|要求)[：:]\s*([^\n\r。；]{2,30})/) ||
    (/合格/.test(t) ? '合格' : '');

  // 兼容"投标截止时间（开标时间）：2026-12-01"这类括号插在中间、冒号不规范（全角/半角/无）的写法
  out.openDate =
    firstMatch(t, /(?:开标时间|投标截止时间|递交投标文件截止时间|响应文件递交截止时间)[^：:\n]{0,14}[：:]\s*(20\d{2}[-年/]\d{1,2}[-月/]\d{1,2})/) ||
    firstMatch(t, /(?:开标时间|投标截止时间)[^0-9\n]{0,14}(20\d{2}[-年/]\d{1,2}[-月/]\d{1,2})/);

  out.allowConsortium = /联合体/.test(t) && !/不接受联合体|不允许联合体/.test(t);
  out.allowAlternative = /备选方案|替代方案/.test(t) && !/不接受备选|不允许备选/.test(t);
  out.blindReview = /暗标|技术标暗标|匿名评审/.test(t);
  out.needPerformanceBond = /履约担保|履约保证金|履约保函/.test(t);
  out.needSafetyLicense = /安全生产许可证/.test(t);

  // 资质要求：只取"等级 + 资质"或"专业 + 资质"这类可核验短语，避免整句匹配造成误判
  out.qualifications = uniqArr([
    ...(t.match(/[^\n\r，,。；]{0,20}(?:特级|壹级|甲级|乙级|丙级|一级|二级|三级)[^\n\r，,。；]{0,8}(?:及以上)?资质/g) || []),
    ...(t.match(/(?:工程监理|施工总承包|专业承包|工程设计|工程勘察|信息系统工程监理|造价咨询)[^\n\r，,。；]{0,12}(?:资质|资格)/g) || []),
  ])
    .map((s) => s.trim().replace(/^[^\u4e00-\u9fa5A-Za-z]*/, '').slice(0, 30))
    .slice(0, 8);

  // 关键人员证书
  out.keyPersonCerts = uniqArr(
    (t.match(/(?:注册[^\n\r，,。；]{0,6}工程师|一级建造师|二级建造师|注册监理工程师|监理工程师|安全生产考核合格证书|BIM[^\n\r，,。；]{0,6}证书)/g) || [])
  ).slice(0, 6);

  // 业绩要求
  const perf = t.match(/(?:近|近年|近年内)?\s*[^\n\r。；]{0,20}?(?:类似|同类)[^\n\r。；]{0,20}?业绩[^\n\r。；]{0,20}/g) || [];
  out.performanceRequired = perf.length > 0;
  const pn = firstMatch(t, /(?:业绩|项目)[^\n\r。；]{0,20}?不少于\s*(\d+)\s*个/);
  out.performanceCount = pn ? Number(pn) : perf.length ? 1 : 0;

  // 技术标准
  out.standards = uniqArr(
    (t.match(/(?:GB|JGJ|DB|SL|JTJ|CECS)\/?[ T]?\d{2,6}[-—]?\d{0,4}/g) || [])
  ).slice(0, 10);

  return out;
}

/**
 * 云境式：NER 实体抽取（金额 / 日期 / 编号 / 百分比 / 天数 / 证书）
 */
function extractEntities(text) {
  const t = String(text || '');
  return {
    amounts: uniqArr((t.match(/[\d,，]+(?:\.\d+)?\s*(?:万元|元|人民币)/g) || [])).slice(0, 40),
    dates: uniqArr((t.match(/20\d{2}\s*[-年/]\s*\d{1,2}\s*[-月/]\s*\d{1,2}\s*日?/g) || [])).slice(0, 40),
    codes: uniqArr((t.match(/(?:招标编号|项目编号|标段编号|证书编号)[：:]?\s*[A-Za-z0-9\-_（）()／/]{4,40}/g) || [])).slice(0, 20),
    percents: uniqArr((t.match(/\d+(?:\.\d+)?\s*%/g) || [])).slice(0, 30),
    days: uniqArr((t.match(/\d+\s*(?:个)?\s*(?:日历)?(?:天|日(?!期|历))/g) || [])).slice(0, 30),
  };
}

/**
 * 投标龙式：隐藏条款挖掘
 * 否决条款常常不在正文章节，而藏在"须知前附表""注：""附注""补充说明"里。
 */
function mineHiddenClauses(text) {
  const t = String(text || '');
  const vetoMarkers = [
    /否决其?投标/g, /作废标处理/g, /按无效投标处理/g, /不予(?:通过|受理)/g,
    /[★▲※]\s*[^\n\r。；]{0,40}/g, /不(?:予)?响应[^\n\r。；]{0,10}否决/g,
  ];
  const clauses = [];
  const seen = new Set();

  for (const re of vetoMarkers) {
    const ms = t.match(re) || [];
    for (const m of ms) {
      const idx = t.indexOf(m);
      const window = t.slice(Math.max(0, idx - 120), idx + 160).replace(/\s+/g, ' ');
      const key = window.slice(0, 60);
      if (seen.has(key)) continue;
      seen.add(key);
      clauses.push({ raw: m.trim(), context: window });
    }
  }

  // 表格/附注区域内的隐藏要求
  const noteBlocks = t.match(/(?:注|附注|说明|备注|温馨提示)[：:][^\n\r]{10,300}/g) || [];
  const hiddenNotes = noteBlocks.filter((n) => /否决|无效|不予|必须|不得|否则/.test(n)).slice(0, 10);

  return { clauses: clauses.slice(0, 20), hiddenNotes };
}

/**
 * 从条款原文中摘出"可检出的核心名词"。
 * 例：▲投标文件每页须加盖公章，否则否决其投标 → 公章
 *     注：未提供安全生产许可证者按无效投标处理 → 安全生产许可证
 */
function coreNounOfClause(s) {
  // 第一段才是"要求"，逗号后面通常是后果描述（"否则否决其投标""未提供的按无效投标处理"）
  let w = String(s || '').split(/[，,]/)[0]
    .replace(/[★▲※#*]/g, '')
    .replace(/^[\s\d、.．)）（(【\[]+/, '')
    .replace(/^(?:注|附注|说明|备注|温馨提示)\s*[：:]?\s*/, '')
    .replace(/^(?:未提供|未提交|未加盖|未携带|未|没有)+/, '')
    .replace(/(?:否则|者按)[^；;。\n]*$/, '')
    .replace(/[；;。：:（(）]/g, ' ')
    .replace(/[者等的]+$/, '')
    .trim();

  // 优先命中"动词 + 核心名词"结构
  const NOUN_TAIL = '(?:许可证|授权书|委托书|承诺函|声明书|保函|公章|印章|证书|报告|方案|措施|团队|体系|制度|人员|服务|清单|发票|纳税|社保|业绩|合同|资格|资质|证明|记录|声明|承诺|函|书|表)';
  let m = w.match(new RegExp(`([\\u4e00-\\u9fa5]{2,14}${NOUN_TAIL})\\s*$`));
  if (m) return stripAffixes(m[1]);
  // 次选：剥掉助词前缀后取尾部连续中文
  m = stripAffixes(w).match(/[\u4e00-\u9fa5A-Za-z0-9]{2,20}$/);
  return m ? m[0] : '';
}

/** 剥掉"投标文件每页须加盖"这类主体 + 情态 + 动词前缀，只留核心名词 */
function stripAffixes(s) {
  return String(s || '')
    .replace(/^(?:投标文件|投标人|投标单位|投标函|招标文件中|招标文件|本公司|我方|本项目)+/, '')
    .replace(/^(?:每页|每份|各页|全册|页)+/, '')
    .replace(/^(?:须|需|应|应当|必须|均|一律|均须|均应)+/, '')
    .replace(/^(?:提供|加盖|具备|具有|提交|出具|承诺|附|编制|设立|递交|持有|携带|载明|注明)+/, '')
    .replace(/^(?:的|之)+/, '')
    .trim();
}

/**
 * 同义写法扩展：文本抽取无法保证投标文件和招标文件的用词完全一致，
 * 命中任一写法即视为已响应，避免"写了但换个说法"被判为未响应。
 */
const VETO_SYNONYM_MAP = [
  [/^公章$/, ['公章', '盖章', '印章', '加盖公章']],
  [/^本地化服务\d*$/, ['本地化服务', '本地化服务团队', '常驻机构', '本地服务机构']],
  [/^安全生产许可\d*$/, ['安全生产许可证', '安全许可证', '安全生产许可']],
  [/^法人身份证明$/, ['法人身份证明', '法定代表人身份证明', '法人代表身份证明']],
  [/^授权委托书$/, ['授权委托书', '法定代表人授权委托书', '法人授权委托书']],
  [/^保证金$/, ['投标保证金', '保证金', '银行保函', '保函']],
  [/^无行贿犯罪记录$/, ['无行贿犯罪记录', '行贿犯罪记录', '无行贿犯罪']],
  [/^社保$/, ['社保', '社会保险', '社保证明', '缴纳社保']],
  [/^业绩$/, ['业绩', '类似业绩', '类似项目']],
];

function synonymPatterns(keyword) {
  const k = String(keyword || '');
  for (const [re, syns] of VETO_SYNONYM_MAP) if (re.test(k)) return uniqArr([k, ...syns]);
  return [k];
}

/**
 * 提炼否决级关键词，返回数组。
 * 每条：{ keyword, level, source, raw, patterns }
 *   level='mark'    —— ★/▲/※ 明确标记的关键条款，未响应计 F23（fatal）
 *   level='context' —— 从"…否决其投标"句式与附注中挖掘，仅作提示（不计入 F23）
 */
function buildVetoKeywords(tenderText, hidden) {
  const t = String(tenderText || '');
  const marks = [];
  const contexts = [];

  // 1) ★/▲/※ 明确标记条款
  for (const m of t.matchAll(/[★▲※]\s*([^\n\r。；]{4,40})/g)) {
    const w = coreNounOfClause(m[1]);
    if (w.length >= 2 && w.length <= 24) marks.push({ keyword: w, level: 'mark', source: 'mark', raw: m[0].trim() });
  }

  // 2) "……否决其投标 / 按无效投标处理 / 不予受理" 的前置要求（取捕获组，不是整句）
  const VETO_TAIL = '(?:否决其?投标|按无效投标处理|作无效投标|不予受理|不予通过)';
  for (const m of t.matchAll(new RegExp(`([^\\n\\r。；]{4,40})${VETO_TAIL}`, 'g'))) {
    const w = coreNounOfClause(m[1]);
    if (w.length >= 2 && w.length <= 24) contexts.push({ keyword: w, level: 'context', source: 'context', raw: m[0].trim() });
  }

  // 3) 附注/备注里的强制要求
  (hidden?.hiddenNotes || []).forEach((n) => {
    const w = coreNounOfClause(n);
    if (w.length >= 2 && w.length <= 24) contexts.push({ keyword: w, level: 'context', source: 'note', raw: n.slice(0, 60) });
  });

  // 全局去重（marks 优先，context 只补漏）：子串互相包含的留更短的，并剔除纯虚词与残句
  const STOP = /^(投标人|招标人|招标文件|投标文件|本项目|否则|相关|有关|上述|以下|其他|要求|规定|内容|部分|情况|条件)$/;
  const out = [];
  for (const a of [...marks, ...contexts]) {
    if (!a.keyword || STOP.test(a.keyword)) continue;
    if (out.some((b) => b.keyword.includes(a.keyword) || a.keyword.includes(b.keyword))) continue;
    out.push({ ...a, patterns: synonymPatterns(a.keyword) });
    if (out.length >= 24) break;
  }
  return out;
}

/**
 * 评分细则兜底解析：评分表在 Word→文本后常变成 markdown 管道表或"名称 N分"行内写法，
 * 主解析器识别不出时用它兜底，保证审核层一定能拿到评分项。
 */
/**
 * 定位评分办法章节的原文区间。
 * 招标文件的评分细则通常在「评标办法 / 评分标准 / 评审标准 / 评分项目」标题之下，
 * 把解析限制在该区间内可避免把资格审查表、目录等的数字行误当评分项。
 * 找不到时返回 null（调用方退回全文）。
 */
function extractScoringSectionText(text) {
  const t = String(text || '');
  const lines = t.split(/\r?\n/);
  const HEADING_KW = /评标办法|评标标准|评分细则|评分标准|评审标准|评审因素|评分项目|综合评估/;

  // 候选评分制：不再"先到先得"——正文叙述句（如「除评标办法另有规定外…」）
  // 常出现在投标人须知里，比真正的「第六章 评标办法」靠前，先到先得的旧逻辑会
  // 把区间定到须知条款上，丢掉文末真正的评分附表。
  let start = -1;
  let bestScore = 0;
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].trim();
    if (!s || s.length >= 40) continue;
    if (!HEADING_KW.test(s)) continue;
    const chapterLike = /^第[一二三四五六七八九十百\d]+\s*[章部分篇]/.test(s)
      || /^(附表|附录|[一二三四五六七八九十]+[、.．])/.test(s)
      || /^(评标办法|评标标准|评分细则|评分标准|评审标准|综合评估)/.test(s);
    // 句中提及（含句读且非章节式开头）直接排除：「除评标办法另有规定外，…」
    if (!chapterLike && /[，。；、：]/.test(s)) continue;
    // 确认后续窗口内有评分表信号（分值/满分/（N 分）写法 + 数字）
    const window = lines.slice(i, i + 80).join('');
    if (!/标准分|分值|满分|得分|[（(]\s*\d+(?:\.\d+)?\s*分\s*[）)]/.test(window) || !/\d/.test(window)) continue;
    let sc = 1;
    if (/^第[一二三四五六七八九十百\d]+\s*章/.test(s)) sc += 4;        // 「第六章 评标办法」
    if (/^(评标办法|评标标准|评分细则|评分标准|评审标准|综合评估)/.test(s)) sc += 3;
    if (/[。；]/.test(s)) sc -= 3;
    const tbl = (window.match(/评分内容|评分方法|评审内容|评分项|附表/g) || []).length;
    sc += Math.min(tbl, 6);
    const pts = (window.match(/[（(]\s*\d+(?:\.\d+)?\s*分\s*[）)]/g) || []).length;
    sc += Math.min(pts, 8);                                            // 「（10.0 分）」是评分表最强信号
    if (sc > bestScore) { bestScore = sc; start = i; }
  }
  if (start < 0) return null;
  // 终点：下一个章节级标题（第X章/第X节 且不含评分字样），或最多 500 行
  let end = Math.min(lines.length, start + 500);
  for (let i = start + 3; i < end; i++) {
    const s = lines[i].trim();
    if (/^第[一二三四五六七八九十百\d]+\s*[章部分篇]/.test(s) && !/评|分/.test(s)) { end = i; break; }
  }
  return lines.slice(start, end).join('\n');
}

/** 评分项名合法性：2-24 字、含 ≥2 个汉字、不是表格残片 */
function isScoringName(n) {
  const s = String(n || '').trim();
  if (s.length < 2 || s.length > 24) return false;
  if ((s.match(/[一-龥]/g) || []).length < 2) return false;   // 「||」「1」「20.00」全部出局
  if (/[|]/.test(s)) return false;
  if (/[。；;]/.test(s)) return false;
  if ((s.match(/、/g) || []).length >= 2) return false;       // 多个顿号 → 列交错拼出的残句
  return true;
}

function parseScoringFallback(text) {
  const t = String(text || '');
  const section = extractScoringSectionText(t);
  const scope = section || t;                                  // 优先只扫评分办法区间
  const lines = scope.split(/\r?\n/);
  const items = [];
  const seen = new Set();

  const pushItem = (name, score, standard) => {
    const n = String(name || '').trim().replace(/^[一二三四五六七八九十\d]+[、.．]\s*/, '');
    const s = Number(score);
    if (!n || !isFinite(s) || s <= 0 || s > 100) return;
    if (/^(合计|小计|得分|总分|加权得分|折算得分)$/.test(n)) return;         // 合计行不是评分项
    if (!isScoringName(n)) return;
    if (seen.has(n)) return;
    seen.add(n);
    items.push({ name: n, score: s, standard: String(standard || '').trim(), category: guessCategory(n), evidence: '' });
  };

  // 路径 A：表格行识别，兼容两种形态：
  //   1) 经典管道行：| 序号 | 评分项目 | 标准分 | 评审标准 |
  //   2) 应用管线（HTML 清洗）行：首格独占一行，其余格各占一行且以 " | " 开头
  const rows = [];
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li].trim();
    if (!line) continue;
    if (/^\|/.test(line)) {
      const cells = line.split('|').map((s) => s.trim()).filter((s) => s !== '');
      if (cells.length >= 2) rows.push(cells);
      continue;
    }
    if (li + 1 < lines.length && /^\s*\|[^|]*$/.test(lines[li + 1].replace(/\s*$/, ''))) {
      const cells = [line];
      let j = li + 1;
      while (j < lines.length && /^\s*\|/.test(lines[j])) {
        const c = lines[j].replace(/^\s*\|\s*/, '').trim();
        if (c) cells.push(c);
        j++;
      }
      if (cells.length >= 3) rows.push(cells);
      li = j - 1;
    }
  }
  for (const cells of rows) {
    if (/^(评分项|评审项目|评审内容|评分项目|评审因素|序号|项目|内容|标准分|分值|评审标准|评分标准)$/.test(cells[0])) continue; // 表头
    let ci = 0;
    if (/^\d{1,3}$/.test(cells[0]) && cells.length >= 3) ci = 1;            // 跳过序号列
    const name = cells[ci];
    if (!isScoringName(name)) continue;
    let score = null;
    let standard = '';
    for (let i = ci + 1; i < cells.length; i++) {
      const m = cells[i].match(/^(\d+(?:\.\d+)?)\s*分?$/);
      if (m) { score = m[1]; standard = cells.slice(i + 1).join(' '); break; }
    }
    if (score == null) continue;                                            // 找不到纯分值列就不是评分行
    pushItem(name, score, standard);
  }

  // 路径 C：Word 原生表格（每单元格一个段落）—— 仅在路径 A 未收到结果时兜底
  const HEADER = /^(评分项|评审项目|评审内容|评分项目|评审因素|序号|项目|内容|分值|满分|标准|标准分|评审标准|评分标准|得分|权重|合计)$/;
  if (items.length < 3) {
    const nonEmpty = lines.map((s) => s.trim()).filter(Boolean);
    // 4 元组（序号/名称/分值/标准）
    for (let i = 0; i + 3 < nonEmpty.length; i++) {
      if (!/^\d{1,3}$/.test(nonEmpty[i])) continue;                           // 序号
      const name = nonEmpty[i + 1];
      const sm = nonEmpty[i + 2].match(/^(\d{1,3}(?:\.\d+)?)\s*分?$/);
      if (!sm) continue;
      const std = nonEmpty[i + 3];
      if (!isScoringName(name) || HEADER.test(name)) continue;
      // 标准须像一句评审描述：含标点或足够长；短词（如下一行评分项名）视为空标准串行，丢弃
      if (!std || HEADER.test(std) || /^\d/.test(std)) { pushItem(name, sm[1], ''); continue; }
      if (!/[。；，、：:]/.test(std) && std.length < 12) { pushItem(name, sm[1], ''); continue; }
      pushItem(name, sm[1], std);
    }
  }

  // 路径 D：附表式评分表（监理/综合评估法常见：附表2-1「名称（N.N 分）」、
  // 附表2-2「序号+名称+0.0~N.N」）。PDF 抽取后列序交错、序号被打散成独立行，
  // 先做修复再按模式抽取。A/C 未收到结果时启用。
  if (items.length < 3) {
    let blob = scope;
    // 修复 1：序号被打散到名称中间（「安全生产管理的监\n5\n理工作（10.0 分）」）
    blob = blob.replace(/([一-龥、])\s*\n\s*\d{1,2}\s*\n\s*(?=[一-龥、]{1,24}[（(]\s*\d)/g, '$1');
    // 修复 2：（N.N 分）跨行（「合理化建议（5.0\n…\n分）」）——中间允许最多 2 行别的单元格
    blob = blob.replace(/([（(]\s*\d+(?:\.\d+)?)\s*\n(?:[^\n]*\n){0,2}?[ \t]*分\s*[）)]/g, '$1 分）');

    // 形态 1：名称（N.N 分）
    const reInline = /([一-龥、]{2,24}?)\s*[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[）)]/g;
    let m;
    while ((m = reInline.exec(blob)) !== null) pushItem(m[1], m[2], '');

    // 形态 2：序号+名称+分值区间（附表2-2：「1企业业绩0.0~15.0」，分值取上限）
    for (const raw of lines) {
      const line = raw.trim();
      const rm = line.match(/^\d{1,2}\s*([一-龥、]{2,24}?)(\d+(?:\.\d+)?)\s*[~～\-－]\s*(\d+(?:\.\d+)?)\s*$/);
      if (rm) pushItem(rm[1], rm[3], '');
    }

    // 形态 3：名称行 / 序号行 / （N 分）行 三段分离（列交错打散）
    const rawLines = scope.split(/\r?\n/).map((s) => s.trim());
    for (let i = 0; i + 1 < rawLines.length; i++) {
      const paren = rawLines[i + 1].match(/^[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[）)]/);
      if (!paren) continue;
      // 形态 3a：序号行独立（「3」→「（16.0 分）」），名称在上方 3 行内找
      if (/^\d{1,2}$/.test(rawLines[i])) {
        for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
          const nm = rawLines[k].match(/^([一-龥、]{4,24}?)(?:分[，,]|得|，|,|。)/);
          if (nm) { pushItem(nm[1], paren[1], ''); break; }
        }
        continue;
      }
      // 形态 3b：序号行粘在别的单元格文字前（「合同、信息管理」→「6协调方案…」→「（10.0 分）」）
      if (/^\d{1,2}[一-龥]/.test(rawLines[i]) && /^[一-龥、]{2,24}$/.test(rawLines[i - 1] || '')) {
        pushItem(rawLines[i - 1], paren[1], '');
      }
    }
  }

  // 路径 B：行内"评分项 N 分"（A/C/D 都拿不到时才用，否则会吞掉表格里的评分标准文本）
  if (items.length < 3) {
    for (const raw of lines) {
      const line = raw.trim();
      if (line.startsWith('|')) continue;
      const m = line.match(/^([^\n|：:，,。；]{2,30}?)\s*[：:，,]?\s*(\d+(?:\.\d+)?)\s*分(?!钟)/);
      if (!m) continue;
      pushItem(m[1], m[2], '');
    }
  }

  const total = Math.round(items.reduce((s, i) => s + i.score, 0) * 10) / 10;
  const byCategory = {};
  items.forEach((it) => {
    byCategory[it.category] = byCategory[it.category] || { count: 0, score: 0 };
    byCategory[it.category].count += 1;
    byCategory[it.category].score += it.score;
  });
  return { ok: items.length > 0, total, items, byCategory, note: section ? '评分办法区间解析' : '全文兜底解析' };
}

function guessCategory(name) {
  if (/技术|方案|系统|功能|架构|实施|监理大纲|大纲|质量|进度|控制|安全/.test(name)) return 'tech';
  if (/服务|售后|培训|运维|响应|质保/.test(name)) return 'service';
  if (/人员|团队|证书|资格|配置/.test(name)) return 'team';
  if (/业绩|案例/.test(name)) return 'performance';
  if (/报价|价格|报价得分/.test(name)) return 'price';
  return 'other';
}

/* =========================================================================
 * 分册归属判定（技术标 / 商务标 / 报价）
 * 说明：投标文件常分册装订，审核时用户会指定本次送审的是技术标还是商务标。
 *      属于另一分册的评分项，不应以"本册未附证明材料"为由判 0 分。
 * ========================================================================= */

/**
 * 判定评分项归属分册：
 *   'price' 报价 | 'business' 商务标 | 'technical' 技术标 | 'other' 无法判定（两册通用）
 * 判据优先级：招标文件原文明示（如"商务标详细评审"）> 名称关键词。
 */
function classifyBidPart(name = '', rule = '') {
  const n = String(name || '');
  const r = String(rule || '');
  const s = n + ' ' + r;
  // 报价/价格项自成一册，永远不进技术标/商务标（须开标后测算）
  if (/投标报价|报价得分|评标价|价格分|价格评分|投标总价|下浮率/.test(n)) return 'price';
  if (/商务标详细评审|商务标评审|商务部分|商务评分标准/.test(s)) return 'business';
  if (/技术标详细评审|技术标评审|技术部分|技术评分标准/.test(s)) return 'technical';
  if (/^投标报价|报价得分|评标价|价格分|价格评分/.test(n)) return 'price';
  // 人员/资质类含「监理」二字（如「现场监理人员」），须在技术词前优先判商务
  if (/人员|配备|比重|业绩|中标通知书|合同协议书|资质|证书|简历|在监|注册|职称|获奖|信誉|财务|审计报告|授权|承诺函|社保|营业执照|类似项目/.test(n)) return 'business';
  if (/报价|价格|投标总价|下浮率/.test(n)) return 'price';
  if (/方案|控制|措施|大纲|组织|协调|环保|设备|概况|难点|管理|进度|质量|安全|信息|档案|检测|验收|应急预案|文明施工/.test(n)) return 'technical';
  return 'other';
}

/** 主观评审项：评分办法只要求评委客观公正打分、无客观得分阶梯（不能按"未附材料"判 0 分） */
function isSubjectiveItem(rule = '', name = '') {
  const r = String(rule || '') + String(name || '');
  if (!/评委|评标委员会|客观公正|公正评审|主观|横向对比|写明原因/.test(r)) return false;
  // 含客观计分阶梯（每提供 X 项得 Y 分 / 不少于 N 字）的不算纯主观
  if (/每(?:提供|增加|少|有)\s*[一二三四五六七八九十\d]|\d+\s*分\s*[/／]\s*项|不少于\s*\d+|达到\s*\d+\s*(?:项|个)/.test(r)) return false;
  return true;
}

/** 该评分项是否在本次送审范围内 */
function bidPartInScope(part, bidType) {
  if (!bidType || bidType === 'all') return true;
  if (bidType === 'technical') return part === 'technical' || part === 'other';
  if (bidType === 'business') return part === 'business' || part === 'other';
  return true;
}

/**
 * 解析层总入口：三合一
 */
function extractTenderElements(tenderText = '') {
  const structural = extractStructuralElements(tenderText);
  const entities = extractEntities(tenderText);
  const hidden = mineHiddenClauses(tenderText);
  const vetoClauses = buildVetoKeywords(tenderText, hidden);

  // 评分细则：主解析器 + 兜底解析器择优。
  // Word 原生表格经 mammoth 抽取后是"每单元格一段"，主解析器容易把评分标准文本误当成评分项名，
  // 判断依据是"项名像不像评分项"——含"得X-Y分"、分号句号、或超长，都算劣质解析。
  const SCORE_NAME_OK = (it) => {
    const n = String(it?.name || '');
    if (!n || n.length > 24) return false;
    if (/[|｜；;。：:，,]/.test(n)) return false;                 // 名称含句读 → 评分标准文本误判
    if (/^[分得最]/.test(n)) return false;                      // 「分，最多得」类残片
    if ((n.match(/[一-龥]/g) || []).length < 2) return false;   // 至少 2 个汉字
    if (/得\s*\d|\d+\s*[-－~至]\s*\d+\s*分/.test(n)) return false;
    return true;
  };
  let scoring = parseScoringRules(tenderText);
  const goodCount = (scoring.items || []).filter((it) => SCORE_NAME_OK(it)).length;
  const primaryBad = !scoring?.ok || !scoring.items?.length ||
    scoring.items.length < 3 ||
    scoring.items.length - goodCount >= 2 ||
    scoring.items.length - goodCount > scoring.items.length / 2;
  if (primaryBad) {
    const fb = parseScoringFallback(tenderText);
    if (fb.ok && fb.items.length >= 3) scoring = fb;
  } else {
    // 主解析名义可用但兜底明显更全（评分附表被行内解析漏掉）时，择优用兜底
    const fb = parseScoringFallback(tenderText);
    if (fb.ok && fb.items.length >= 3 && fb.items.length > goodCount + 2) scoring = fb;
  }

  return {
    ...structural,
    entities,
    hidden,
    vetoClauses,
    scoring,
    ok: !!(structural.projectName || structural.projectNo || scoring.ok),
  };
}

/* =========================================================================
 * 第二层后半：评标权重拆解
 * ========================================================================= */

/**
 * 评分细则 → 权重拆解 + 失分测算
 * @returns {{ total:number, rows:Array, byPart:object }}
 */
function buildScoringWeights(scoring, bidText = '', bidType = 'all') {
  if (!scoring?.ok || !scoring.items?.length) {
    return { ok: false, total: 0, rows: [], byPart: {}, note: '未解析到评分细则' };
  }
  const total = scoring.total || scoring.items.reduce((s, i) => s + (i.score || 0), 0) || 1;
  const rows = scoring.items.map((it, i) => {
    const weight = Math.round(((it.score || 0) / total) * 1000) / 10; // 百分比，保留 1 位
    const kws = keywordsOf(it.name);
    const hits = bidText ? kws.filter((k) => bidText.includes(k)) : [];
    const covered = hits.length > 0;
    const hitRatio = kws.length ? hits.length / kws.length : 0;
    const part = classifyBidPart(it.name, it.standard);
    const inScope = bidPartInScope(part, bidType);
    const subjective = isSubjectiveItem(it.standard, it.name);
    // 预估得分：覆盖只说明"提到了"，不等于"写到位"。
    // 55% 保底，按命中比例加到 88% 封顶，剩余 12% 由评委主观裁量，不做乐观假设。
    // 非本次送审分册的评分项不参与测算（本册不含其证明材料，判 0 分没有意义）。
    let estimated;
    if (!inScope) estimated = null;
    else if (covered) estimated = Math.round((it.score || 0) * Math.min(0.88, 0.55 + hitRatio * 0.33) * 10) / 10;
    else estimated = 0;
    return {
      no: i + 1,
      name: it.name,
      score: it.score || 0,
      weight,
      category: it.category,
      covered,
      hits,
      estimated,
      part,
      inScope,
      subjective,
      lost: estimated == null ? null : Math.round(((it.score || 0) - estimated) * 10) / 10,
    };
  });
  const byPart = {};
  rows.forEach((r) => {
    const p = r.category || 'other';
    byPart[p] = byPart[p] || { score: 0, estimated: 0, count: 0 };
    byPart[p].score += r.score;
    byPart[p].estimated += r.estimated || 0;
    byPart[p].count += 1;
  });
  const inScopeRows = rows.filter((r) => r.inScope);
  const estimatedTotal = Math.round(inScopeRows.reduce((s, r) => s + (r.estimated || 0), 0) * 10) / 10;
  const inScopeTotal = Math.round(inScopeRows.reduce((s, r) => s + r.score, 0) * 10) / 10;
  return {
    ok: true,
    total: Math.round(total * 10) / 10,
    rows,
    byPart,
    bidType: bidType || 'all',
    estimatedTotal,
    inScopeTotal,
    outOfScopeCount: rows.length - inScopeRows.length,
    lostTotal: Math.round((inScopeTotal - estimatedTotal) * 10) / 10,
    note: '覆盖度上限估算（仅统计本次送审分册），非评标结果',
  };
}

function keywordsOf(name) {
  const cleaned = String(name || '').replace(/[（(].*?[)）]/g, '').replace(/[、，,。；;：:\s]/g, '');
  const kws = new Set();
  if (cleaned.length >= 2) kws.add(cleaned);
  for (let i = 0; i + 2 <= cleaned.length; i++) {
    const w = cleaned.slice(i, i + 2);
    if (!/^(方案|部分|情况|要求|内容|说明|标准|指标|分析|措施|服务|技术|商务)$/.test(w)) kws.add(w);
  }
  return [...kws].slice(0, 6);
}

/* =========================================================================
 * L2 核心：方法措施"总体把控层"粒度判定（昆仑智投专业性）
 * ========================================================================= */

/** 方法措施类章节标题特征 */
const METHOD_SECTION_RE =
  /(?:^|\n)\s*(?:[一二三四五六七八九十\d]+[、.．]\s*)?[^\n]{0,30}(?:方法|措施|方案|组织设计|实施(?:方案|细则)?|监理大纲|服务方案|技术(?:方案|建议)|保障(?:措施|体系)|管理(?:措施|方案)|质量控制|进度控制|安全(?:生产|文明)?(?:措施|管理)|应急预案)[^\n]{0,20}/g;

/** 总体把控层信号词 */
const OVERALL_SIGNALS = [
  '总体思路', '总体目标', '总体部署', '总体原则', '总体架构', '总体方案',
  '组织机构', '组织架构', '管理体系', '保障体系', '制度体系', '责任体系',
  '控制要点', '关键节点', '里程碑', '总体进度', '资源配置原则', '管理目标',
  '工作思路', '指导思想', '基本原则', '管理方针', '总体要求',
];

/** 操作性细则信号（过度下沉） */
const OPERATIONAL_PATTERNS = [
  { re: /\d+\s*(?:mm|cm|m²|㎡|MPa|C\d{2}|kg|kN|℃|度角)/g, label: '具体工艺参数' },
  { re: /(?:第一步|第二步|第三步|第[一二三四五六七八九十]步)/g, label: '逐步骤操作描述' },
  { re: /(?:操作规程|作业指导书|操作手册|工序卡|作业票)/g, label: '作业层文件' },
  { re: /(?:张某某|李某某|王某|员工姓名|班次|排班表)/g, label: '具体到人的排班' },
  { re: /(?:拧紧|焊接电流|配合比|坍落度|养护温度)[^\n。；]{0,20}/g, label: '工艺操作参数' },
];

/**
 * 判定技术标"方法措施"是否停留在总体把控层。
 *
 * 行业判断（昆仑智投专业口径）：
 *   投标阶段的方法措施章节，评审专家看的是"控不控得住"——总体思路是否清晰、
 *   组织与制度是否健全、关键节点是否有控制手段。此时若下沉到操作层细则
 *   （工艺参数、逐工序作业指导、具体到人的排班），既超出投标深度，也容易
 *   暴露模板套用痕迹，反而失分。
 *
 * @param {string} bidText 投标文件全文
 * @returns {{ ok, level, overallHits, operational, advice, issues: Array }}
 */
function checkMethodGranularity(bidText = '') {
  const t = String(bidText || '');
  const issues = [];
  if (!t.trim()) return { ok: false, level: 'unknown', overallHits: [], operational: [], advice: '', issues };

  // 1) 定位方法措施类章节（按标题真实边界切分，避免窗口重叠/截断导致密度失真）
  const marks = [];
  let m;
  METHOD_SECTION_RE.lastIndex = 0;
  while ((m = METHOD_SECTION_RE.exec(t)) !== null) {
    marks.push({
      idx: m.index,
      title: m[0].replace(/^\n?\s*/, '').trim().slice(0, 40),
    });
    if (marks.length >= 12) break;
  }
  const sections = marks.map((mk, i) => {
    const start = mk.idx;
    const end = i + 1 < marks.length ? marks[i + 1].idx : Math.min(t.length, start + 3000);
    return { title: mk.title, text: t.slice(start, Math.min(end, start + 3000)) };
  });
  // 章节区过短（说明标题特征没抓到）时退化为全文，保证密度分母有意义
  const sectionsLen = sections.reduce((n, s) => n + s.text.length, 0);
  const corpus = sectionsLen >= Math.min(300, t.length * 0.3)
    ? sections.map((s) => s.text).join('\n')
    : t;
  const corpusLen = Math.max(1, corpus.length);

  // 2) 总体把控信号
  const overallHits = OVERALL_SIGNALS.filter((k) => corpus.includes(k));

  // 3) 操作性信号（按每千字密度）
  const operational = [];
  for (const p of OPERATIONAL_PATTERNS) {
    const hits = corpus.match(p.re) || [];
    if (!hits.length) continue;
    const density = (hits.length / corpusLen) * 1000; // 每千字命中数
    operational.push({ label: p.label, count: hits.length, density: Math.round(density * 10) / 10 });
  }
  const opTotal = operational.reduce((s, o) => s + o.count, 0);
  const opDensity = Math.round((opTotal / corpusLen) * 1000 * 10) / 10;

  // 4) 层级结构：总体 → 分项 → 措施
  const hasOverall = overallHits.length >= 2;
  // 分项层级：5.1 监理大纲 / 5.1、监理大纲 / （一）总体思路 / 第一章 / 一、总体思路
  const hasSubItem =
    /\d+\.\d+\.\d+/.test(corpus) ||
    /\d+\.\d+\s+[\u4e00-\u9fa5]{2,20}/.test(corpus) ||
    /(?:\d+\.\d+|[（(]\s*[一二三四五六七八九十]\s*[)）]|[一二三四五六七八九十])\s*[、.．]\s*[^\n]{2,30}/.test(corpus) ||
    /第\s*[一二三四五六七八九十\d]+\s*[章节部分篇]/.test(corpus);
  const hasMeasure = /(?:措施|办法|对策|控制手段|检查|考核|验收)/.test(corpus);
  // 语料过短时密度指标不可靠，只做"是否缺失总体把控"的结构判定
  const densityReliable = corpusLen >= 500;

  // 5) 判定
  let level = 'balanced';
  let advice = '方法措施章节层次合理：既有总体把控，又有分项与措施支撑。';

  if (densityReliable && opDensity >= 3 && !hasOverall) {
    level = 'too-detailed';
    advice = '方法措施已下沉到操作性细则，且缺少总体把控表述。建议上提层次：先写总体思路与组织保障，再写分项控制要点，把工艺参数、作业步骤留给中标后的专项方案。';
    issues.push({
      dimension: 'granularity',
      severity: 'serious',
      title: '方法措施下沉至操作性细则，缺总体把控层',
      detail: `方法措施章节操作性信号密度 ${opDensity} 处/千字（${operational.map((o) => `${o.label}×${o.count}`).join('、')}），且未检出总体把控表述（总体思路/组织机构/保障体系等）。投标阶段评审关注"控不控得住"，过度细化既超出投标深度，也易暴露模板套用痕迹。`,
      suggestion: advice,
      basis: '评标惯例：技术标评审以方案总体把控能力为主',
      ruleId: 'G01',
    });
  } else if (densityReliable && opDensity >= 3 && hasOverall) {
    level = 'detail-heavy';
    advice = '总体把控已有，但操作性细则偏多。建议压缩工艺参数与作业步骤，保留 1–2 处关键参数作支撑即可。';
    issues.push({
      dimension: 'granularity',
      severity: 'normal',
      title: '方法措施操作性细节偏多',
      detail: `操作性信号密度 ${opDensity} 处/千字（${operational.map((o) => `${o.label}×${o.count}`).join('、')}）。总体把控表述已具备，但细节占比偏高，可能挤占总体思路的篇幅。`,
      suggestion: advice,
      basis: '评标惯例：篇幅应向总体把控与关键节点倾斜',
      ruleId: 'G02',
    });
  } else if (!hasOverall) {
    level = 'no-overall';
    advice = '缺少总体把控层表述。建议补一层"总体思路—组织机构—制度保障—关键节点控制"，再展开分项措施。';
    issues.push({
      dimension: 'granularity',
      severity: 'serious',
      title: '方法措施缺少总体把控层',
      detail: '未检出总体思路、组织机构、管理体系、保障体系、关键节点等总体把控表述，直接进入分项描述，评审难以判断整体把控能力。',
      suggestion: advice,
      basis: '评标惯例：一级评审要素为方案总体把控能力',
      ruleId: 'G03',
    });
  } else if (hasOverall && !hasSubItem) {
    level = 'flat';
    advice = '有总体把控但缺分项目标。建议展开为"总体 → 分项 → 措施"三级结构。';
    issues.push({
      dimension: 'granularity',
      severity: 'normal',
      title: '方法措施缺少分项展开',
      detail: '检出总体把控表述，但未形成分项层级，结构偏扁平。',
      suggestion: advice,
      basis: '投标文件编制惯例：总体—分项—措施三级结构',
      ruleId: 'G04',
    });
  }

  if (hasOverall && hasSubItem && !hasMeasure) {
    issues.push({
      dimension: 'granularity',
      severity: 'tip',
      title: '分项缺少具体控制措施',
      detail: '已具备总体与分项，但措施层（检查、考核、验收、纠偏）表述不足。',
      suggestion: '为每个分项补充控制手段与考核方式，形成闭环。',
      basis: '评标惯例',
      ruleId: 'G05',
    });
  }

  return {
    ok: true,
    level,
    sections: sections.map((s) => s.title),
    overallHits,
    operational,
    opDensity,
    hasOverall,
    hasSubItem,
    hasMeasure,
    advice,
    issues,
  };
}

/* =========================================================================
 * 第三层：三层审核主流程
 * ========================================================================= */

/**
 * 上传即出报告的主入口。
 *
 * @param {object} args
 * @param {string} args.tenderText 招标文件全文
 * @param {string} args.bidText    投标文件全文
 * @param {object} [args.price]    { total, errors, missingItems, declaredLower }
 * @param {object} [args.unbalanced] { flags: [] }
 * @param {object} [args.collusion]  { similarity, duplicatedCount }
 * @param {object} [args.bidMeta]    { suspicious: [] } 元数据残留
 * @param {object} [args.elements]   已解析的招标要素（可选，缺省时自动解析）
 * @param {Array}  [args.aiIssues]   大模型补充问题（可选增强）
 */
function locatedConsistency(tenderText,bidText,bidType){
  const fields={
    amount: /(?:^|[|；;。])\s*(?:投标总报价|投标报价合计|投标总价|报价总计|报价合计|投标报价|含税总价)\s*[：:|]\s*(?:小写\s*[：:]?\s*)?[¥￥]?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(万?元)(?![/／])/g,
    time: /(?:^|[|；;。])\s*(?:承诺工期|计划工期|总工期|施工工期|监理服务期限|监理服务期|工期)\s*[：:|]?\s*(?:要求|为|不超过|不得超过|不得少于|不少于)?\s*(\d{1,5})\s*(?:个)?\s*(?:日历)?(?:天|日(?!期|历))/g,
    validity: /(?:^|[|；;。])\s*(?:投标有效期|报价有效期)\s*[：:|]?\s*(?:为|不少于|不得少于|至少)?\s*(\d{1,4})\s*(?:个)?\s*(?:日历)?(?:天|日(?!期|历))/g,
  };
  const gather=(raw,field,side)=>{
    const hits=[];let page=null;
    for(const [i,line] of String(raw||'').split(/\r?\n/).entries()){
      const marker=/^\s*(?:\[原文页 (\d+)\]|<!--\s*page\s+(\d+)\s*-->|【第\s*(\d+)\s*页】)\s*$/i.exec(line);
      if(marker){page=Number(marker[1]||marker[2]||marker[3]);continue;}
      const text=line.normalize('NFKC').replace(/\*\*/g,'');
      for(const m of text.matchAll(fields[field])){
        const value=Number(m[1].replace(/,/g,''))*(m[2]==='万元'?10000:1);
        if(Number.isFinite(value)&&value>0&&hits.length<100)hits.push({side,line:i+1,page,quote:line.trim().slice(0,700),value});
      }
    }
    return hits;
  };
  const issues=[],unique=a=>[...new Set(a.map(x=>x.value))];
  const make=(ruleId,dimension,title,detail,tender,bid,suggestion)=>issues.push({
    ruleId,dimension,severity:'serious',title,detail,basis:'文件内明示数值对照',source:'rule',suggestion,
    evidence:{tender:tender.slice(0,8),bid:bid.slice(0,8)},
  });
  if(bidType!=='technical'){
    const money=gather(bidText,'amount','bid'),amounts=unique(money);
    if(amounts.length>1)make('C01','price','投标报价跨位置不一致','投标文件明确列出的金额为 '+amounts.join(' 元、')+' 元。',[],money,'核对投标函、报价汇总和明细的同口径总价，由经办人确认采用值。');
  }
  for(const [field,name,dimension] of [['time','工期或监理服务期','responsive'],['validity','投标有效期','form']]){
    const basis=gather(tenderText,field,'tender'),offered=gather(bidText,field,'bid'),expected=unique(basis),value=unique(offered);
    if(!value.length||expected.length>1)continue;
    const less=field==='validity'||basis.some(p=>/不得少于|不少于|至少/.test(p.quote)),
          more=field==='time'&&basis.some(p=>/不得超过|不超过/.test(p.quote));
    const different=expected.length&&(less?value.some(v=>v<expected[0]):more?value.some(v=>v>expected[0]):value.some(v=>v!==expected[0]));
    if(value.length>1||different)make(field==='time'?'C02':'C03',dimension,name+'需要核对',
      (expected.length?'招标文件写明 '+expected[0]+' 天；':'')+'投标文件检出 '+value.join(' 天、')+' 天。',basis,offered,'核对对应条款及各处承诺；检查是否同一标段、同一服务范围，再修正。');
  }
  return issues;
}
function runProReview({
  tenderText = '',
  bidText = '',
  price = null,
  unbalanced = null,
  collusion = null,
  bidMeta = null,
  elements = null,
  aiIssues = [],
  bidType = 'all',      // technical | business | all：本次送审的投标文件分册
} = {}) {
  // ---- 第一层：解析（未传入则自动解析）----
  const el = elements || extractTenderElements(tenderText);

  // ---- 第二层：规则库匹配 ----
  const ctx = { tender: tenderText, bid: bidText, elements: el, price, unbalanced, collusion, bidMeta, scoring: el.scoring };
  const items = locatedConsistency(tenderText,bidText,bidType);

  // A technical volume alone cannot establish what was supplied in other volumes.
  const fullBook = { F01:'投标函', F02:'签字盖章', F03:'法定代表人身份证明或授权书', F04:'投标保证金', F05:'投标有效期' };
  const technicalClause = { F01:/投标函/, F02:/签字|盖章|签章/, F03:/法定代表|授权/, F04:/保证金|保函/, F05:/有效期/ };
  const technicalRequirements = String(tenderText||'').split(/[\r\n。；]/).filter(s=>/技术标|技术分册|技术文件|技术部分/.test(s));
  const pending = [];
  for (const rule of FATAL_RULE_LIB) {
    let hit = false;
    try { hit = !!rule.detect(ctx); } catch { hit = false; }
    if (!hit) continue;
    if (bidType === 'technical' && fullBook[rule.id] && !(rule.id === 'F05' && bidText.includes('有效期')) &&
        !technicalRequirements.some(s=>technicalClause[rule.id].test(s))) {
      pending.push(fullBook[rule.id]);
      continue;
    }

    let detail = '';
    if (rule.id === 'F15') detail = `投标报价 ${price.total} ＞ 最高限价 ${el.ceilingPrice}`;
    else if (rule.id === 'F18') detail = `投标函声明 ${price.declaredLower}，报价表合计 ${price.total}`;
    else if (rule.id === 'F21') detail = `招标文件工期 ${el.durationDays} 天，投标文件未承诺或超出`;
    else if (rule.id === 'F23') {
      const miss = (el.vetoClauses || [])
        .filter((v) => v.level === 'mark')
        .filter((v) => !(v.patterns || [v.keyword]).some((p) => new RegExp(esc(p)).test(bidText)));
      detail = `${miss.length} 项 ★/▲ 标记的关键条款未见响应：${miss.map((v) => v.keyword).slice(0, 6).join('、')}`;
    } else if (rule.id === 'F29' || rule.id === 'F30') detail = `与比对文档综合雷同度 ${Math.round((collusion.similarity || 0) * 100)}%，重复句段 ${collusion.duplicatedCount || 0} 处`;
    else if (rule.id === 'F31') detail = `文档元数据可疑项：${(bidMeta.suspicious || []).join('、')}`;
    else if (rule.id === 'F12') {
      const bad = expiredCerts(bidText, el.openDate);
      detail = `证书有效期 ${bad.join('、')} 早于开标日期 ${el.openDate}，资格审查可能不通过`;
    }

    items.push({
      ruleId: rule.id,
      dimension: rule.dim,
      severity: rule.severity,
      title: `${rule.id} ${rule.name}`,
      detail: detail || `命中废标规则 ${rule.id}：${rule.name}`,
      suggestion: rule.suggestion,
      basis: rule.basis,
      source: 'rule',
    });
  }

  // ---- L2 质量评分层：评分项覆盖 ----
  const weights = buildScoringWeights(el.scoring, bidText, bidType);
  if (weights.ok) {
    // 仅对本册范围内的评分项报「未响应」；主观评审项（无客观得分阶梯）降级为提示，
    // 避免把"专家主观打分"误报成"完全没写"。
    const uncovered = weights.rows.filter((r) => r.inScope && !r.covered);
    uncovered.forEach((r) => {
      const subj = r.subjective;
      items.push({
        ruleId: 'S01',
        dimension: 'scoring',
        severity: subj ? 'tip' : r.score >= 5 ? 'serious' : r.score >= 2 ? 'normal' : 'tip',
        title: subj
          ? `主观评审项：${r.name}（${r.score} 分，权重 ${r.weight}%）`
          : `评分项未响应：${r.name}（${r.score} 分，权重 ${r.weight}%）`,
        detail: subj
          ? `评分细则「${r.name}」占 ${r.score} 分（权重 ${r.weight}%），属评委主观评审项（无客观得分阶梯）；投标文件中未检出原词表述，建议核对是否以同义标题覆盖，实际得分由评标委员会横向比较确定。`
          : `评分细则「${r.name}」占 ${r.score} 分（权重 ${r.weight}%），投标文件中未检出对应表述，预估失 ${r.score} 分。`,
        suggestion: `补充「${r.name}」专项内容，建议篇幅 ${Math.max(120, Math.round(r.score * 120))} 字以上，使用评分标准中的原词表述以便评委对照。`,
        basis: '评分细则响应性要求',
        source: 'rule',
        weight: r.weight,
        lost: subj ? null : r.score,
      });
    });
  }

  // ---- L2 质量评分层：方法措施总体把控粒度 ----
  const gran = checkMethodGranularity(bidText);
  gran.issues.forEach((it) => items.push({ ...it, source: 'rule' }));

  // ---- L2 质量评分层：文本质量 ----
  if (bidText) {
    if (/XXX|xxx|【待定】|待定|待填|示例文本|略|详见附件XXX/.test(bidText)) {
      items.push({ ruleId: 'T01', dimension: 'text', severity: 'normal', title: '占位符残留',
        detail: '检出"待定/XXX/示例文本/详见附件XXX"等占位内容。', suggestion: '替换为实际内容，占位符会被认定为未实质性响应。', basis: B.lawReg51, source: 'rule' });
    }
    // 排除"第一章/第一层级"等序号用法，避免误报
    if (/(最优|最好|唯一|绝对|100%保证|行业领先|全国第一|世界一流|业内第一)/.test(bidText)) {
      items.push({ ruleId: 'T02', dimension: 'text', severity: 'normal', title: '绝对化用语',
        detail: '检出"最优/最好/唯一/绝对"等绝对化用语。', suggestion: '改为可验证的客观表述（如"满足招标文件全部要求""近三年同类项目 X 个"）。', basis: '评标惯例', source: 'rule' });
    }
    const emptySections = (bidText.match(/^#+\s+.*$/gm) || []).filter((h) => {
      const idx = bidText.indexOf(h);
      const after = bidText.slice(idx + h.length).trim();
      return after.length < 20 || after.startsWith('#');
    });
    if (emptySections.length > 0) {
      items.push({ ruleId: 'T03', dimension: 'text', severity: 'normal', title: `${emptySections.length} 个疑似空章节`,
        detail: `空章节：${emptySections.slice(0, 5).map((s) => s.replace(/^#+\s*/, '')).join('、')}`,
        suggestion: '补充内容或删除空章节，空章节会被认定为编制不完整。', basis: '评标惯例', source: 'rule' });
    }
  }

  if (el.projectName && bidText && !explicitProjectName(bidText) &&
      !bidText.replace(/\s/g,'').includes(el.projectName.replace(/\s/g,''))) {
    items.push({ruleId:'V02',dimension:'consistency',severity:'tip',title:'投标文件未提取到项目名称',
      detail:'招标项目为“'+el.projectName+'”。当前送审文字中未提取到对应名称，无法判断是否一致。',
      suggestion:'请核对封面、项目名称及标段。分册或暗标请结合招标文件要求判断。',source:'rule'});
  }
  if (pending.length) items.push({
    ruleId:'V01',dimension:'form',severity:'tip',title:'需结合全本核对的事项',
    detail:'技术分册未检出'+pending.join('、')+'。请核对招文对各分册的具体要求。',
    suggestion:'核对完整投标文件及原件后再判断是否缺失。',source:'rule',
  });
  // ---- AI 增强（可选）----
  (aiIssues || []).forEach((it) => items.push({ ...it, source: 'ai' }));

  // ---- 排序与统计 ----
  items.sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9));

  const stats = {
    total: items.length,
    fatal: items.filter((i) => i.severity === 'fatal').length,
    serious: items.filter((i) => i.severity === 'serious').length,
    normal: items.filter((i) => i.severity === 'normal').length,
    tip: items.filter((i) => i.severity === 'tip').length,
  };
  const pass = stats.fatal === 0;

  // ---- 第三层：分层组织 ----
  const layerOf = (dim) => REVIEW_DIMENSIONS.find((d) => d.key === dim)?.layer || 'compliance';
  const layers = {
    compliance: items.filter((i) => layerOf(i.dimension) === 'compliance'),
    quality: items.filter((i) => layerOf(i.dimension) === 'quality'),
    advice: [],
  };

  // ---- L3 指导性建议层：按整改收益排序 ----
  // 收益 = 严重度权重 + 涉及分值 + 是否否决项
  const gainOf = (it) => {
    const sev = { fatal: 100, serious: 40, normal: 12, tip: 3 }[it.severity] || 0;
    const scoreGain = Number(it.lost || 0) * 6;
    const weightGain = Number(it.weight || 0) * 0.8;
    return Math.round(sev + scoreGain + weightGain);
  };
  layers.advice = items
    .map((it) => ({ ...it, gain: gainOf(it), priority: it.severity === 'fatal' ? 'P0' : it.severity === 'serious' ? 'P1' : it.severity === 'normal' ? 'P2' : 'P3' }))
    .filter((it) => it.suggestion)
    .sort((a, b) => b.gain - a.gain)
    .slice(0, 30);

  const scopeLabel = bidType === 'technical' ? '技术标' : bidType === 'business' ? '商务标' : '技术+商务（全本）';
  const scopeScore = weights.ok
    ? `${weights.estimatedTotal} / ${weights.inScopeTotal} 分（${scopeLabel}` +
      (weights.outOfScopeCount ? `，另 ${weights.outOfScopeCount} 项属其他分册不参与测算）` : '）')
    : '—';

  const conclusion = pass
    ? stats.serious > 0
      ? `本次规则检查未发现否决项，有 ${stats.serious} 项重大问题需整改；本次送审 ${scopeLabel} 评分预估 ${scopeScore}`
      : `本次规则检查未发现否决项（${stats.total} 项提示/一般问题）；本次送审 ${scopeLabel} 评分预估 ${scopeScore}`
    : `存在 ${stats.fatal} 项疑似否决风险，请结合招标条款和原件逐项核实`;

  return {
    ok: true,
    version: 'v3-pro',
    pass,
    bidType: bidType || 'all',
    conclusion,
    stats,
    items,
    layers,
    elements: el,
    weights,
    granularity: gran,
    meta: {
      tenderChars: (tenderText || '').length,
      bidChars: (bidText || '').length,
      scoringCount: el.scoring?.items?.length || 0,
      vetoClauseCount: (el.vetoClauses || []).length,
      hiddenClauseCount: (el.hidden?.clauses || []).length,
    },
  };
}

/* =========================================================================
 * 报告导出
 * ========================================================================= */

/** 结构化审核报告 → Markdown */
function generateProReport(review, { projectName = '（未命名项目）' } = {}) {
  const L = [];
  const el = review.elements || {};
  L.push('# 投标文件审核报告', '');
  L.push(`- 项目：${el.projectName || projectName}`);
  L.push(`- 编号：${el.projectNo || '—'}`);
  L.push(`- 开标：${el.openDate || '—'}　工期：${el.durationDays ? el.durationDays + ' 天' : '—'}　限价：${el.ceilingPrice || '—'}`);
  L.push(`- 审核时间：${new Date().toLocaleString('zh-CN')}　引擎：昆仑智投标书审核引擎 ${review.version}`);
  L.push(`- 解析：评分项 ${review.meta.scoringCount} 个 · 否决级条款 ${review.meta.vetoClauseCount} 条 · 隐藏条款 ${review.meta.hiddenClauseCount} 处`);
  L.push('');
  L.push('## 一、审核结论', '');
  L.push(`**${review.conclusion}**`, '');
  L.push('| 级别 | 数量 |', '|---|---|');
  L.push(`| 否决项 | ${review.stats.fatal} |`);
  L.push(`| 重大问题 | ${review.stats.serious} |`);
  L.push(`| 一般问题 | ${review.stats.normal} |`);
  L.push(`| 提示 | ${review.stats.tip} |`);
  L.push('');

  if (review.weights?.ok) {
    L.push('### 评分预估', '');
    L.push(`预估得分 **${review.weights.estimatedTotal} / ${review.weights.inScopeTotal}**（本次送审分册，失分 ${review.weights.lostTotal}）`, '');
    L.push('| 评分项 | 分值 | 权重 | 分册 | 响应 | 预估 | 失分 |', '|---|---|---|---|---|---|---|');
    review.weights.rows.forEach((r) => {
      const partCn = r.part === 'price' ? '报价' : r.part === 'business' ? '商务标' : r.part === 'technical' ? '技术标' : '通用';
      const est = r.estimated == null ? '本册不评' : r.estimated;
      const lost = r.lost == null ? '—' : r.lost;
      L.push(`| ${r.name} | ${r.score} | ${r.weight}% | ${partCn} | ${r.covered ? '是' : '否'} | ${est} | ${lost} |`);
    });
    L.push('');
  }

  const layerTitles = {
    compliance: '二、合规性审核（防废标）',
    quality: '三、质量评分（打分点把控）',
  };
  for (const [key, title] of Object.entries(layerTitles)) {
    const list = review.layers?.[key] || [];
    L.push(`## ${title}`, '');
    if (!list.length) { L.push('未发现问题。', ''); continue; }
    const byDim = {};
    list.forEach((it) => (byDim[it.dimension] = byDim[it.dimension] || []).push(it));
    for (const dim of REVIEW_DIMENSIONS) {
      const dimList = byDim[dim.key];
      if (!dimList?.length) continue;
      L.push(`### ${dim.label}（${dimList.length}）`, '');
      dimList.forEach((it, i) => {
        L.push(`**${i + 1}. [${SEVERITY_LABEL[it.severity]}] ${it.title}**`);
        L.push(`- 问题：${it.detail}`);
        if (it.basis) L.push(`- 依据：${it.basis}`);
        for(const side of ['tender','bid'])for(const hit of it.evidence?.[side]||[]){
          L.push('- '+(side==='tender'?'招标':'投标')+' · '+(hit.page?'第 '+hit.page+' 页':'提取文本第 '+hit.line+' 行')+'：'+hit.quote.replace(/[<>]/g,''));
        }
        if (it.suggestion) L.push(`- 建议：${it.suggestion}`);
        L.push('');
      });
    }
  }

  L.push('## 四、指导性建议（按整改收益排序）', '');
  const advice = review.layers?.advice || [];
  if (!advice.length) L.push('无。', '');
  advice.slice(0, 15).forEach((it, i) => {
    L.push(`**${i + 1}. [${it.priority}] ${it.title}**　收益指数 ${it.gain}`);
    L.push(`- 改什么：${it.suggestion}`);
    if (it.detail) L.push(`- 为什么：${it.detail}`);
    L.push('');
  });

  if (review.granularity?.ok) {
    L.push('## 五、技术标方法措施把控粒度', '');
    L.push(`- 判定：${ { balanced: '层次合理', 'too-detailed': '操作性细则过细且缺总体把控', 'detail-heavy': '细节偏多', 'no-overall': '缺总体把控层', flat: '结构扁平' }[review.granularity.level] || review.granularity.level }`);
    L.push(`- 操作性信号密度：${review.granularity.opDensity} 处/千字`);
    if (review.granularity.overallHits?.length) L.push(`- 已检出总体把控表述：${review.granularity.overallHits.join('、')}`);
    L.push(`- 建议：${review.granularity.advice}`);
    L.push('');
  }

  return L.join('\n');
}

export { runProReview,generateProReport };
