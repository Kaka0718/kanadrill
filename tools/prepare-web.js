#!/usr/bin/env node
/* 为 Capacitor 准备精简的 Web 运行时目录（www）。
 * 只复制 index.html 实际引用到的运行时文件 + PWA 资产，
 * 避免把 node_modules / test / reports / datasets / tools 打进 APK。
 * 不修改任何源文件，不改变识别算法。 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'www');

/* index.html 的 <script>/<link> 引用顺序即运行时依赖；另含 PWA 资产。 */
const FILES = [
  'index.html',
  'style.css',
  'manifest.webmanifest',
  'sw.js',
  'check.js',
  'data.js',
  'storage.js',
  'words.js',
  'lessons.js',
  'strokes.js',
  'recog.js',
  'multifeat.js',
  'word-recog.js',
  'app.js',
  'pwa.js',
  'icon-192.png',
  'icon-512.png'
];

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

for (const rel of FILES) {
  const src = path.join(ROOT, rel);
  const dst = path.join(OUT, rel);
  if (!fs.existsSync(src)) {
    console.error(`[prepare-web] 缺少必需文件: ${rel}`);
    process.exit(1);
  }
  fs.copyFileSync(src, dst);
}

const copied = fs.readdirSync(OUT);
console.log(`[prepare-web] 已生成 www/，共 ${copied.length} 个文件:`);
for (const f of copied) console.log(`  - ${f}`);
