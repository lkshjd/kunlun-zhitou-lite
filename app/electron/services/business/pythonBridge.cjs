const { execFile } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');

function resolvePythonRuntime({ env = process.env, resourcesPath = process.resourcesPath, exists = existsSync } = {}) {
  const roots = [resourcesPath, path.resolve(__dirname, '../../../resources'),
    path.resolve(__dirname, '../../../../runtime/resources')].filter(Boolean);
  const locate = (...parts) => roots.map(root => path.join(root, ...parts)).find(candidate => exists(candidate));
  return {
    python: env.YIBIAO_PYTHON || locate('ocr-v6', 'runtime-win-x64', 'python.exe') || 'python',
    sitePackages: locate('review-harness', 'site-packages'),
  };
}

function pythonEnvironment(sitePackages) {
  return { ...process.env,
    PYTHONPATH: [sitePackages, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) };
}

// Windows embeddable Python's ._pth excludes the script directory and ignores PYTHONPATH.
const isolatedPathSetup = 'import os,sys\nif sys.flags.isolated:\n sys.path[:0] = [p for p in os.environ.get("PYTHONPATH", "").split(os.pathsep) if p]\n';

function pythonScriptArgs(script, ...args) {
  return ['-B', '-X', 'utf8', '-c', isolatedPathSetup + 'import runpy\nsys.argv.pop(0)\nsys.path.insert(0,os.path.dirname(sys.argv[0]))\nrunpy.run_path(sys.argv[0],run_name="__main__")', script, ...args];
}

// Only service-owned entry points. Never pass tender text or document bytes on argv.
function runPython(filename, payload, signal) {
  signal?.throwIfAborted();
  const script = filename.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  const { python, sitePackages } = resolvePythonRuntime();
  return new Promise((resolve, reject) => {
    const child = execFile(python, pythonScriptArgs(script), {
      signal, windowsHide:true, timeout:180000, maxBuffer:512 * 1024 ** 2,
      env: pythonEnvironment(sitePackages),
    }, (error, stdout, stderr) => {
      if (signal?.aborted) return reject(signal.reason);
      if (error) {
        const message = /ModuleNotFoundError|ImportError/.test(stderr) || error.code === 'ENOENT'
          ? '业务 Python 或依赖不可用，请检查随包运行时，或检查 YIBIAO_PYTHON 指向的环境。'
          : error.killed ? '文档处理超时' : `无法处理文档：${stderr.trim().split('\n').at(-1)?.slice(0,240) || error.code}`;
        return reject(new Error(message));
      }
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('文档处理器未返回有效结果')); }
    });
    child.stdin.on('error', () => { /* execFile reports process failures */ });
    child.stdin.end(JSON.stringify(payload));
  });
}
module.exports = {runPython, resolvePythonRuntime, pythonEnvironment, pythonScriptArgs, isolatedPathSetup};
