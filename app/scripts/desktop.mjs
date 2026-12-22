import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { createServer } from 'vite';

const cwd = fileURLToPath(new URL('../', import.meta.url));
process.chdir(cwd);
const python = fileURLToPath(new URL('../.cache/venv/Scripts/python.exe', import.meta.url));
if (existsSync(python)) {
  process.env.YIBIAO_PYTHON = python;
  // Project editing and review must never wait for the optional KB.
  const kb = spawn(python, ['-B', '-X', 'utf8', 'scripts/workbench.py'], { windowsHide: true, stdio: 'inherit' });
  kb.on('error', e => console.warn('企业知识库未启动', e.message));
}
const renderer = await createServer({ server: { host: '127.0.0.1', port: 5174,
  strictPort: true, cors: false, open: false, hmr: false, watch: null } });
await renderer.listen();
const { port } = renderer.httpServer.address();
const url = 'http://127.0.0.1:' + port + '/';
console.log('昆仑智投 React', url);
const env = { ...process.env, ELECTRON_RENDERER_URL: url };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', '--dev'], { cwd, env, stdio: 'inherit' });
child.on('exit', async code => { await renderer.close(); process.exitCode = code ?? 1; });
child.on('error', async err => { console.error(err); await renderer.close(); process.exitCode = 1; });
