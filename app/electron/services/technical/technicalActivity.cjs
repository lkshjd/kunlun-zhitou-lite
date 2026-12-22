// Build progress from known operations and public summaries, never from tool output.
const absolutePath = /(?:\\|\b(?:file|https?):\/|[a-z]:\/|(?<![\w./-])\/(?![\s/])|\/\/[^\s])/iu;
const shellCommand = /(?:^|[\s;>|(（：:])(?:\$\s*)?(?:python(?:3|\.exe)?|py|pwsh|powershell|cmd(?:\.exe)?|rg|grep|bash|sh|cd|ls|dir|cat|curl|wget|node|npm|git|type|echo|rm|cp|mv|chmod|Get-ChildItem|Get-Content|Select-String|Set-Content|Remove-Item)\s+|\b[\w.-]+\.(?:py|ps1|cmd|bat|sh)\b|(?:^|\s)--[a-z][\w-]*/iu;
const secret = /\b(?:api[_-]?key|access[_-]?token|password|authorization)\s*[:=]|\bBearer\s+[\w.-]+|\bsk-[\w-]{10,}/iu;
const control = /[\p{Cc}\p{Cf}]/gu;

function publicText(value, limit = 220, chineseOnly = true) {
  if (typeof value !== 'string') return '';
  return value.slice(0, 8000).replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, '')
    .replace(/(\x60{3,}|~{3,})[\s\S]*?(?:\1|$)/gu, '')
    .replace(/\x60+[^\x60\r\n]*\x60+/gu, '')
    .split(/[\r\n\u2028\u2029]+/u).map(line => line.replace(/\t/gu, ' ').replace(control, '').trim())
    .filter(line => {
      const normalized = line.normalize('NFKC');
      return !absolutePath.test(normalized) && !shellCommand.test(normalized) && !secret.test(normalized) &&
        (!chineseOnly || /\p{Script=Han}/u.test(line));
    })
    .join(' ').replace(/codex/giu, '智能引擎').replace(/\s+/gu, ' ')
    .replace(/^[-*#]+\s*/u, '').slice(0, limit).trim();
}

const bookActions = {
  status: '核对全书目录与进度',
  'read-bible': '读取项目设定集',
  'save-bible': '保存项目设定集',
  summaries: '读取已有章节摘要',
  'save-clauses': '保存招文响应条款',
  'write-outline': '更新技术标目录',
  check: '执行空章、占位与暗标自检',
};
const chapterActions = {
  read: '阅读章节',
  'write-chapter': '写入章节',
  'patch-chapter': '局部修改',
  'insert-diagram': '渲染并插入工程图',
  format: '调整章节排版',
};
const status = text => ({ kind: 'status', text });
const action = (text, detail = '') => ({ kind: 'action', text: detail ? text + '：' + detail : text });

function referenceKeyword(source) {
  // The document tool takes JSON either as an argument or piped via standard input.
  const json = /\{.*\}/su.exec(source)?.[0];
  if (!json) return '';
  for (const candidate of [json, json.replaceAll("''", "'"), json.replace(/\\"/gu, '"'), json.replaceAll('""', '"')]) {
    try { return publicText(JSON.parse(candidate)?.keyword, 80, false); }
    catch { /* try the next shell quoting convention */ }
  }
  return '';
}

function commandActivity(command, resolveTitle) {
  if (typeof command !== 'string') return undefined;
  const source = command.slice(0, 16384);
  const match = /\b(tech_kit|doc_tools)\.py['"]?\s+([a-z-]+)\b(.*)/isu.exec(source);
  if (match) {
    const [, script, name, tail] = match;
    const verb = name.toLowerCase();
    if (script.toLowerCase() === 'tech_kit') {
      if (Object.hasOwn(bookActions, verb)) return action(bookActions[verb]);
      if (Object.hasOwn(chapterActions, verb)) {
        const id = /(?:^|\s)--id(?:\s+|=)['"]?([\w-]{1,80})(?=['"\s;|&]|$)/u.exec(tail)?.[1];
        return action(chapterActions[verb], id ? publicText(resolveTitle?.(id), 200, false) : '');
      }
    } else if (verb === 'search' || verb === 'excerpt') {
      return action('查阅历史方案', referenceKeyword(source));
    }
  }
  if (/\binputs[\\/]tender\.txt\b/iu.test(source) &&
      /\b(?:Get-Content|Select-String|cat|rg|grep|head|tail|more|type)\s|\.read_text\s*\(|\.open\s*\(|\bopen\s*\(/iu.test(source)) {
    return action('查阅招标文件原文');
  }
}

function groupActivity(tool) {
  if (['spawn_agent', 'send_input', 'followup_task'].includes(tool)) return action('并行起草章节草稿');
  if (['wait', 'resume_agent'].includes(tool)) return action('等待分组草稿完成');
}

function technicalActivity(event, resolveTitle) {
  if (event.type === 'thread.started') return status('智能协作者已启动');
  if (event.type === 'codex.steered') {
    const text = publicText(event.message, 150);
    return status(text ? '已追加指令：' + text : '已追加指令');
  }
  if (event.type === 'error' && /^Reconnecting\b/iu.test(event.message || '')) return status('网络波动，正在自动重连…');
  if (event.type === 'collab_tool_call') return groupActivity(event.tool);
  if (event.type === 'spawn_agent' || event.type === 'wait') return groupActivity(event.type);
  if (event.type !== 'item.started' && event.type !== 'item.completed') return undefined;

  const item = event.item;
  if (item?.type === 'command_execution') return commandActivity(item.command, resolveTitle);
  if (item?.type === 'collab_tool_call') return groupActivity(item.tool);
  if (item?.type === 'spawn_agent' || item?.type === 'wait') return groupActivity(item.type);
  if (event.type !== 'item.completed' || !['agent_message', 'reasoning'].includes(item?.type)) return undefined;
  const summary = Array.isArray(item.summary) ? item.summary.map(part => typeof part === 'string' ? part
    : part?.type === 'summary_text' ? part.text : '').join('\n') : item.summary;
  const text = publicText(item.type === 'agent_message' ? summary ?? item.text : summary);
  return text ? { kind: 'thought', text } : undefined;
}

module.exports = { technicalActivity };
