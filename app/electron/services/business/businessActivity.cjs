// UI projection only: never forward raw shell input/output or private reasoning.
const absolutePath = /(?:\bfile:\/|[a-z]:[\/]|\\|(?:^|[\s(（：“"'])\/(?!\/))/iu;
const commandLine = /(?:^|[>;(`])\s*(?:\$\s*)?(?:python(?:3|\.exe)?|py|pwsh|powershell|cmd(?:\.exe)?|rg|bash|cd|ls|Get-ChildItem|Get-Content)\s+/iu;

function publicText(value) {
  if (typeof value !== 'string') return '';
  return value.slice(0, 8000).replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, '')
    .replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)/gu, '')
    .split(/\r?\n/u).map(line => line.trim())
    .filter(line => !absolutePath.test(line) && !commandLine.test(line) && /\p{Script=Han}/u.test(line))
    .join(' ').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/gu, ' ').trim()
    .replace(/^[-*#]+\s*/u, '').slice(0, 220).trim();
}

function scalar(value) {
  return typeof value === 'string' && !absolutePath.test(value) && !commandLine.test(value)
    ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 80) : '';
}

function argsFrom(tail) {
  const json = tail.slice(0, 16_384).match(/\{.*\}/su)?.[0];
  if (!json) return {};
  // Account for the common ways Codex quotes a JSON argument for PowerShell or cmd.
  for (const candidate of [json, json.replaceAll("''", "'"), json.replace(/\\"/gu, '"'), json.replaceAll('""', '"')]) {
    try { return JSON.parse(candidate) ?? {}; } catch { /* try the next quoting convention */ }
  }
  return {};
}

const numberedVolume = /^(原位装配|识别槽位) (\d+\/\d+) · ([^\\/:\r\n]+\.docx)$/iu;
const status = text => ({ kind: 'status', text });
const action = (text, message) => ({ kind: 'action', text, ...(message ? { message } : {}) });
const materialId = id => Number.isSafeInteger(id) && id > 0 ? '#' + id : '';

function volumeActivity(line) {
  const volume = numberedVolume.exec(line);
  return volume ? action(volume[1] + '：' + volume[3].slice(0, 160) + '（' + volume[2] + '）', line) : null;
}

function businessActivity(event, previousRenders = 0) {
  if (event.type === 'thread.started') return [status('商务标 Agent 已启动')];
  if (event.type === 'turn.completed') return [status('编制方案已完成，正在整理成品')];
  if (event.type === 'error' && /^Reconnecting\b/iu.test(event.message || '')) {
    const attempt = /^Reconnecting[^\d\r\n]*(\d+\/\d+)/iu.exec(event.message)?.[1];
    return [status('网络波动，正在自动重连' + (attempt ? ' ' + attempt : '') + '…')];
  }
  if (event.type !== 'item.completed') return [];
  const item = event.item;
  if (item?.type === 'agent_message' || item?.type === 'reasoning') {
    // Never fall back to reasoning.text; show only explicitly designated summaries.
    const summary = Array.isArray(item.summary) ? item.summary.map(part => typeof part === 'string' ? part
      : part?.type === 'summary_text' ? part.text : '').join('\n') : item.summary;
    const text = publicText(item.type === 'agent_message' ? item.text : summary);
    return text ? [{ kind: 'thought', text }] : [];
  }
  if (item?.type !== 'command_execution' || item.exit_code !== 0) return [];
  const source = item.command || '';
  const command = /\b(doc_tools|docx_kit|bid_check)\.py['"]?\s+([a-z-]+)\b(.*)/isu.exec(source);
  if (!command) return [];
  const [, script, verb, tail] = command;
  if (script.toLowerCase() === 'doc_tools') {
    const args = argsFrom(/^\s+-\s*['"]?\s*$/u.test(tail) ? source.slice(0, command.index) : tail);
    const id = materialId(args.doc_id);
    switch (verb.toLowerCase()) {
      case 'search': {
        const term = scalar(args.keyword);
        return [action(term ? '查索引：' + term : '查索引')];
      }
      case 'sql': return [action('查询原件索引')];
      case 'browse': return [action('浏览材料目录')];
      case 'info': return id ? [action('核对材料信息：材料 ' + id)] : [];
      case 'sheet': return id ? [action('缩略图定位：材料 ' + id)] : [];
      case 'batch-sheet': {
        const ids = Array.isArray(args.items) ? [...new Set(args.items.slice(0, 6).map(row => materialId(row?.doc_id)).filter(Boolean))] : [];
        return [action(ids.length ? '拼图定位：材料 ' + ids.join('、') : '拼图定位')];
      }
      case 'render': {
        const label = id && Number.isSafeInteger(args.page) && args.page > 0 ? '：材料 ' + id + ' 第 ' + args.page + ' 页' : '';
        return [{ ...action('高清看图' + label + '（第 ' + (previousRenders + 1) + ' 张）'), rendered: true }];
      }
      default: return [];
    }
  }
  if (script.toLowerCase() === 'bid_check' && verb.toLowerCase() === 'check') return [status('编标快检完成')];
  if (script.toLowerCase() !== 'docx_kit') return [];
  if (verb.toLowerCase() === 'merge') return [status('分册合并完成')];
  if (!['analyze', 'assemble'].includes(verb.toLowerCase())) return [];
  const volumes = String(item.aggregated_output ?? '').split(/\r?\n/u).map(volumeActivity).filter(Boolean);
  return volumes.length ? volumes : [action(verb.toLowerCase() === 'assemble' ? '原位装配 Word 分册' : '识别模板槽位')];
}

module.exports = { businessActivity, volumeActivity };
