const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDocIndexService } = require('../electron/services/docIndexService.cjs');

test('photo previews are single-page PNGs', { skip: !process.env.DOC_INDEX_PHOTO_ID }, async t => {
  const service = createDocIndexService();
  const id = Number(process.env.DOC_INDEX_PHOTO_ID);
  for (const [name, edge] of [['sheet', 430], ['render', 3600]]) {
    const result = name === 'sheet' ? await service.sheet(id, 1, 1) : await service.render(id, 1);
    assert.deepEqual([result.first_page, result.last_page], [1, 1]);
    assert.ok(result.data.startsWith('data:image/png;base64,iVBORw0KGgo'));
    const png = Buffer.from(result.data.split(',')[1], 'base64');
    const side = Math.max(png.readUInt32BE(16), png.readUInt32BE(20));
    assert.ok(side > 0 && side <= edge);
    t.diagnostic(`${name}: ${result.data.length}`);
  }
  for (const result of [await service.sheet(id, 1, 2), await service.render(id, 2)]) {
    assert.deepEqual([result.first_page, result.last_page, result.clamped, result.total_pages], [1, 1, true, 1]);
  }
});
