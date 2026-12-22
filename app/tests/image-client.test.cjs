const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { generateImageWithConfig, testImageModel } = require('../electron/services/ai/imageClient.cjs');

const profile = { provider: 'custom', base_url: 'https://mock.invalid/v1/', model_name: 'image', api_key: 'fixture' };
const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

test('image test and generation retain endpoint, fallback and cancellation', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'image-client-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const app = { getPath: () => dir };
  const result = () => Response.json({ data: [{ b64_json: bytes.toString('base64') }] });
  const fetch = t.mock.method(globalThis, 'fetch', async () => result());
  fetch.mock.mockImplementationOnce(async () => Response.json({ error: { message: 'unsupported response_format' } }, { status: 400 }));
  assert.equal((await testImageModel({ image_model: profile })).success, true);
  const [url, options] = fetch.mock.calls[1].arguments;
  assert.equal(url, 'https://mock.invalid/v1/images/generations');
  assert.equal(options.headers.Authorization, 'Bearer fixture');
  assert.equal(Object.hasOwn(JSON.parse(options.body), 'response_format'), false);
  const config = { image_model: { ...profile, status: 'available' } };
  const image = await generateImageWithConfig(app, config, { prompt: '画图' });
  assert.equal(image.mime_type, 'image/png');
  assert.deepEqual(await fs.readFile(image.file_path), bytes);
  await assert.rejects(generateImageWithConfig(app, config, { prompt: '画图', signal: AbortSignal.abort() }), { name: 'AbortError' });
});
