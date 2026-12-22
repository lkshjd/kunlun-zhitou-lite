#!/usr/bin/env node
/**
 * 下载并安装 Electron 二进制（绕开 npm postinstall 的网络问题）
 *
 *   node scripts/install-electron.mjs [版本]
 *
 * 优先 npmmirror，失败回退 GitHub Releases；下载后用 SHASUMS256.txt 校验，
 * 解压到 node_modules/electron/dist 并写 path.txt。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLATFORM = 'win32';
const ARCH = 'x64';

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = process.argv[2] || (pkg.devDependencies?.electron || '41.5.0').replace(/^[^0-9]*/, '');

const zipName = `electron-v${version}-${PLATFORM}-${ARCH}.zip`;
const mirrors = [
  `https://npmmirror.com/mirrors/electron/${version}/${zipName}`,
  `https://github.com/electron/electron/releases/download/v${version}/${zipName}`,
];
const sumsUrls = [
  `https://npmmirror.com/mirrors/electron/${version}/SHASUMS256.txt`,
  `https://github.com/electron/electron/releases/download/v${version}/SHASUMS256.txt`,
];

const cacheDir = path.join(ROOT, '.cache');
fs.mkdirSync(cacheDir, { recursive: true });
const zipPath = path.join(cacheDir, zipName);

async function download(url, dest) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  const total = Number(res.headers.get('content-length') || 0);
  const out = fs.createWriteStream(dest);
  let got = 0;
  let lastPct = -1;
  for await (const chunk of res.body) {
    got += chunk.length;
    if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    const pct = total ? Math.floor((got / total) * 100) : 0;
    if (pct !== lastPct && pct % 5 === 0) {
      lastPct = pct;
      process.stdout.write(`\r  下载中 ${pct}%  ${(got / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB`);
    }
  }
  await new Promise((r) => out.end(r));
  process.stdout.write('\n');
  return got;
}

async function fetchText(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.text();
}

function sha256(file) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(file));
  return h.digest('hex');
}

async function main() {
  console.log(`Electron ${version} / ${PLATFORM}-${ARCH}`);

  if (!fs.existsSync(zipPath) || fs.statSync(zipPath).size < 50 * 1024 * 1024) {
    let done = false;
    for (const url of mirrors) {
      try {
        console.log(`  来源：${url}`);
        const size = await download(url, zipPath);
        console.log(`  完成：${(size / 1048576).toFixed(1)} MB`);
        done = true;
        break;
      } catch (err) {
        console.log(`  失败：${err.message}`);
      }
    }
    if (!done) throw new Error('所有下载源都失败');
  } else {
    console.log('  已存在缓存 zip，跳过下载');
  }

  // 校验
  let expected = null;
  for (const u of sumsUrls) {
    try {
      const txt = await fetchText(u);
      const line = txt.split('\n').find((l) => l.includes(zipName));
      if (line) { expected = line.split(/\s+/)[0].trim(); break; }
    } catch { /* 换下一个源 */ }
  }
  const actual = sha256(zipPath);
  if (expected) {
    console.log(`  sha256 ${actual === expected ? '校验通过' : '不匹配！'}`);
    if (actual !== expected) throw new Error(`sha256 不匹配\n  期望 ${expected}\n  实际 ${actual}`);
  } else {
    console.log('  未取到 SHASUMS，跳过校验');
  }

  // 解压
  const elDir = path.join(ROOT, 'node_modules', 'electron');
  if (!fs.existsSync(elDir)) throw new Error('node_modules/electron 不存在，先跑 npm install --ignore-scripts');
  const distDir = path.join(elDir, 'dist');
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });

  console.log('  解压…');
  if (process.platform === 'win32') {
    execFileSync('powershell', ['-NoProfile', '-Command',
      `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${distDir}' -Force`], { stdio: 'inherit' });
  } else {
    execFileSync('unzip', ['-q', '-o', zipPath, '-d', distDir], { stdio: 'inherit' });
  }

  const exe = process.platform === 'win32' ? 'electron.exe' : 'electron';
  if (!fs.existsSync(path.join(distDir, exe))) throw new Error(`解压后找不到 ${exe}`);

  fs.writeFileSync(path.join(elDir, 'path.txt'), exe, 'utf8');
  console.log(`  安装完成：node_modules/electron/dist/${exe}`);
}

main().catch((err) => {
  console.error('\n失败：', err.message);
  process.exit(1);
});
