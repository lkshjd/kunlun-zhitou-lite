const fs = require('node:fs');
const {prepareData} = require('./prepareBusinessData.cjs');
const {quickCheck} = require('./quickCheck.cjs');

if (require.main === module) {
  const request = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (request.action === 'prepare') {
    const {input, registry, plan} = request;
    const exceptions = [];
    const data = prepareData(input, registry, plan, exceptions);
    process.stdout.write(JSON.stringify({data, exceptions}));
  } else if (request.action === 'check') {
    process.stdout.write(JSON.stringify(quickCheck(request.data)));
  } else {
    throw new Error('未知商务标操作');
  }
}
