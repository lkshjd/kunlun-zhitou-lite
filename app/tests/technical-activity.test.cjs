const test = require('node:test');
const assert = require('node:assert/strict');
const { technicalActivity } = require('../electron/services/technical/technicalActivity.cjs');

const action = text => ({ kind: 'action', text });
const command = (value, type = 'item.started') => ({ type, item: {
  type: 'command_execution', command: value, aggregated_output: '不得显示的工具输出 /private/result',
} });
const completed = item => ({ type: 'item.completed', item });

test('技术标工具的全书和章节子命令映射为固定文案', () => {
  const book = {
    status:'核对全书目录与进度', 'read-bible':'读取项目设定集', 'save-bible':'保存项目设定集',
    summaries:'读取已有章节摘要', 'save-clauses':'保存招文响应条款', 'write-outline':'更新技术标目录',
    check:'执行空章、占位与暗标自检',
  };
  const chapters = {
    read:'阅读章节', 'write-chapter':'写入章节', 'patch-chapter':'局部修改',
    'insert-diagram':'渲染并插入工程图', format:'调整章节排版',
  };
  for (const type of ['item.started','item.completed']) {
    for (const [verb,label] of Object.entries(book)) {
      assert.deepEqual(technicalActivity(command('python -B "C:\\private\\tools\\tech_kit.py" ' + verb,type)),action(label));
    }
    for (const [verb,label] of Object.entries(chapters)) {
      const event = command('python tools/tech_kit.py ' + verb + ' --id="q-2" --file /private/input.md',type);
      assert.deepEqual(technicalActivity(event,id=>id==='q-2' ? '质量控制' : undefined),action(label+'：质量控制'));
      assert.deepEqual(technicalActivity(event),action(label));
      assert.deepEqual(technicalActivity(event,()=>'/private/unsafe'),action(label));
    }
  }
  assert.deepEqual(technicalActivity(command('Get-Content .\\inputs\\tender.txt -TotalCount 60')),action('查阅招标文件原文'));
  assert.equal(technicalActivity(command('Set-Content inputs/tender.txt 改写')),undefined);
  assert.equal(technicalActivity(command('python /private/unknown.py run --secret tai')),undefined);
});

test('历史方案只显示安全关键词，分组起草不传递代理信息', () => {
  for (const [cmd, label] of [
    ['python tools/doc_tools.py search \'{"keyword":"钢筋验收"}\'', '查阅历史方案：钢筋验收'],
    ['\'{"doc_id":23,"keyword":"工期控制"}\' | python tools/doc_tools.py excerpt -', '查阅历史方案：工期控制'],
    ['python tools/doc_tools.py excerpt \'{"keyword":"/private/资料"}\'', '查阅历史方案'],
  ]) assert.deepEqual(technicalActivity(command(cmd)), action(label));
  assert.deepEqual(technicalActivity({ type:'item.started',item:{ type:'collab_tool_call',tool:'spawn_agent',prompt:'本轮原始分工' } }),action('并行起草章节草稿'));
  assert.deepEqual(technicalActivity({ type:'wait',agents:['private-agent-id'] }),action('等待分组草稿完成'));
});

test('阶段小结只取可展示摘要，并去掉路径、命令、代码块和内部名称', () => {
  const summary = [
    '已整理施工范围。', '路径C:\\private\\招标.txt','打开 \\u003c/private/资料\\u003e',
    '读取\\\\server\\share\\机密', '路径 file:///private/资料', '执行：python\t任务.py',
    '~~~powershell', '隐藏代码和参数', '~~~', '已核对验收要求。',
  ].join('\n');
  assert.deepEqual(technicalActivity(completed({ type:'agent_message',text:summary })),
    {kind:'thought',text:'已整理施工范围。 已核对验收要求。'});
  const reasoning = { type:'reasoning', get text() { throw new Error('不应读取原始推理'); } };
  assert.equal(technicalActivity(completed(reasoning)),undefined);
  reasoning.summary = [{type:'summary_text',text:'已定位评分条款。'}, {type:'reasoning_text',text:'不能外显的原始内容'}];
  assert.deepEqual(technicalActivity(completed(reasoning)),{kind:'thought',text:'已定位评分条款。'});
  assert.equal(technicalActivity(completed({type:'agent_message',text:'Working on documents'})),undefined);
  assert.equal(technicalActivity(completed({type:'agent_message',text:'核对'.repeat(120)})).text.length,220);
  assert.deepEqual(technicalActivity({ type:'thread.started' }),{kind:'status',text:'智能协作者已启动'});
  assert.deepEqual(technicalActivity({type:'codex.steered',message:'直接收尾\nGet-Content /private/资料'}),
    {kind:'status',text:'已追加指令：直接收尾'});
  assert.equal(technicalActivity({type:'codex.steered',message:'请让 CodexClient 收尾'}).text,'已追加指令：请让 智能引擎Client 收尾');
  assert.deepEqual(technicalActivity({type:'error',message:'Reconnecting 2/5 /private/资料'}),
    {kind:'status',text:'网络波动，正在自动重连…'});
});
