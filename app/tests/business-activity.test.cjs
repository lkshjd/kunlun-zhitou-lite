const assert = require('node:assert/strict');
const { test } = require('node:test');
const { businessActivity } = require('../electron/services/business/businessActivity.cjs');

const completed = item => ({ type: 'item.completed', item });
const command = (cmd, aggregated_output = '', exit_code = 0) => completed({
  type: 'command_execution', command: cmd, aggregated_output, exit_code,
});

test('only public Chinese updates and explicitly designated summaries are shown', () => {
  const text = [
    '摸清了材料目录，开始筛选人员台账。',
    '本机路径： "C:\\Users\\Private Name\\tender.txt"',
    '本机资料： /home/private/原件',
    'python -B doc_tools.py search {"keyword":"刘汪洋"}',
    '[] unrelated English log',
  ].join('\n');
  assert.deepEqual(businessActivity(completed({ type: 'agent_message', text })), [
    { kind: 'thought', text: '摸清了材料目录，开始筛选人员台账。' },
  ]);
  assert.deepEqual(businessActivity(completed({ type: 'reasoning', text: '不能外显的原始内容' })), []);
  assert.deepEqual(businessActivity(completed({ type: 'reasoning', text: '不能外显的原始内容', summary: [
    { type: 'summary_text', text: '已核对人员台账。' }, { type: 'reasoning_text', text: '不展示' },
  ] })), [{ kind: 'thought', text: '已核对人员台账。' }]);
});

test('tool events project safe search, page and assembly details instead of raw commands', () => {
  assert.deepEqual(businessActivity(command("python -B '../tools/doc_tools.py' search '{\"keyword\":\"刘汪洋\"}'")), [
    { kind: 'action', text: '查索引：刘汪洋' },
  ]);
  assert.deepEqual(businessActivity(command('python doc_tools.py batch-sheet {"items":[{"doc_id":944},{"doc_id":823}]}')), [
    { kind: 'action', text: '拼图定位：材料 #944、#823' },
  ]);
  assert.deepEqual(businessActivity(command("'{\"keyword\":\"刘汪洋\"}' | python doc_tools.py search -")), [
    { kind: 'action', text: '查索引：刘汪洋' },
  ]);
  assert.deepEqual(businessActivity(command('python doc_tools.py render {"doc_id":944,"page":1}'), 4), [
    { kind: 'action', text: '高清看图：材料 #944 第 1 页（第 5 张）', rendered: true },
  ]);
  assert.deepEqual(businessActivity(command('python docx_kit.py assemble',
    '原位装配 7/11 · 07-资格审查资料.docx\r\n原位装配 8/11 · C:\\Secret\\08.docx')), [
    { kind: 'action', text: '原位装配：07-资格审查资料.docx（7/11）', message: '原位装配 7/11 · 07-资格审查资料.docx' },
  ]);
  assert.deepEqual(businessActivity(command('python doc_tools.py render {"doc_id":944,"page":1}', '', 1)), []);
  assert.deepEqual(businessActivity(command('Get-Content C:\\work\\secret.txt', '中文日志')), []);
});

test('reconnect projects only a safe retry count, while merge and check report milestones', () => {
  assert.deepEqual(businessActivity({ type: 'error', message: 'Reconnecting... 1/5 (D:\\private)' }), [
    { kind: 'status', text: '网络波动，正在自动重连 1/5…' },
  ]);
  assert.deepEqual(businessActivity({ type: 'error', message: 'Unauthorized' }), []);
  assert.deepEqual(businessActivity(command('python docx_kit.py merge')), [{ kind: 'status', text: '分册合并完成' }]);
  assert.deepEqual(businessActivity(command('python bid_check.py check')), [{ kind: 'status', text: '编标快检完成' }]);
});
