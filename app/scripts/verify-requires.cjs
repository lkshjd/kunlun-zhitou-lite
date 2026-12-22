#!/usr/bin/env node
/**
 * 依赖完整性检查（纯 Node，不需要 Electron）
 *
 * 扫描 electron/ 下所有 .cjs/.mjs，抽出 require()/import 的裸模块名，
 * 逐个用 require.resolve 验证能否在工程内解析。
 * 用于证明 package.json 的 dependencies 列表没有缺漏。
 *
 * 用法： node scripts/verify-requires.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'electron');
const BUILTIN = new Set(Module.builtinModules);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(cjs|mjs|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** 抽出所有裸模块名（去重，带首次出现位置） */
function collectSpecifiers(code, file) {
  const hits = new Map();
  const add = (spec, idx) => {
    if (!spec) return;
    if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('node:')) return;
    if (BUILTIN.has(spec)) return;
    if (!hits.has(spec)) hits.set(spec, `${path.relative(ROOT, file)}`);
  };

  // require('x') / require("x")
  for (const m of code.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)) add(m[1]);
  // import ... from 'x' / import 'x'
  for (const m of code.matchAll(/\bimport\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/g)) add(m[1]);
  // await import('x') / import('x')
  for (const m of code.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) add(m[1]);
  // require.resolve('x')
  for (const m of code.matchAll(/\brequire\.resolve\(\s*['"]([^'"]+)['"]\s*\)/g)) add(m[1]);

  return hits;
}

const files = walk(SRC);
const wanted = new Map();
for (const f of files) {
  const code = fs.readFileSync(f, 'utf8');
  for (const [spec, where] of collectSpecifiers(code, f)) {
    if (!wanted.has(spec)) wanted.set(spec, where);
  }
}

const missing = [];
const ok = [];
for (const [spec, where] of [...wanted].sort()) {
  try {
    require.resolve(spec, { paths: [ROOT] });
    ok.push(spec);
  } catch {
    missing.push({ spec, where });
  }
}

// 顶层包名（用于和 package.json 对照）
const topLevel = new Set(
  [...wanted.keys()].map((s) => (s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.split('/')[0])),
);
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const declared = new Set([
  ...Object.keys(pkg.dependencies || {}),
  ...Object.keys(pkg.devDependencies || {}),
]);
const undeclared = [...topLevel].filter((p) => !declared.has(p)).sort();
const unused = [...declared].filter((p) => !topLevel.has(p)).sort();

console.log(`扫描文件：${files.length}`);
console.log(`裸模块引用：${wanted.size} 个（去重后 ${topLevel.size} 个顶层包）`);
console.log(`可解析：${ok.length}    不可解析：${missing.length}`);

if (missing.length) {
  console.log('\n不可解析：');
  for (const m of missing) console.log(`  ✗ ${m.spec}   首次出现于 ${m.where}`);
}
if (undeclared.length) {
  console.log('\n代码用到但 package.json 未声明：');
  for (const p of undeclared) console.log(`  ✗ ${p}`);
}
if (unused.length) {
  console.log('\npackage.json 声明但主进程未直接引用（可能供渲染进程或动态加载）：');
  for (const p of unused) console.log(`  · ${p}`);
}

const fail = missing.length > 0 || undeclared.length > 0;
console.log(`\n结果：${fail ? 'FAIL' : 'PASS'}`);
process.exit(fail ? 1 : 0);
