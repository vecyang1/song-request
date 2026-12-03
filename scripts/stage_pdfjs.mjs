#!/usr/bin/env node
// Stages host-only PDF.js (Apache-2.0) legacy build + CJK cmaps from node_modules/pdfjs-dist
// into public/vendor/pdfjs/ so production serves 100% self-hosted PDF rendering with zero CDN
// and without checking large minified vendor bundles into git.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC_ROOT = path.join(ROOT, 'node_modules', 'pdfjs-dist');
const DST_ROOT = path.join(ROOT, 'public', 'vendor', 'pdfjs');
const DST_CMAPS = path.join(DST_ROOT, 'cmaps');

if (!fs.existsSync(SRC_ROOT)) {
  // Expected when running `npm ci --omit=dev` in production deps stage
  process.exit(0);
}

fs.mkdirSync(DST_CMAPS, { recursive: true });

for (const [relSrc, relDst] of [
  ['legacy/build/pdf.min.mjs', 'pdf.min.mjs'],
  ['legacy/build/pdf.worker.min.mjs', 'pdf.worker.min.mjs'],
  ['LICENSE', 'LICENSE'],
]) {
  const from = path.join(SRC_ROOT, relSrc);
  if (!fs.existsSync(from)) {
    throw new Error(`Missing expected pdfjs-dist file: ${from}`);
  }
  fs.copyFileSync(from, path.join(DST_ROOT, relDst));
}

const CJK_PREFIXES = ['Adobe-', 'UniGB-', 'UniCNS-', 'UniJIS-', 'UniKS-', 'GB', 'ETen', 'B5', 'CNS', '90ms', 'KSC', 'UTF', 'UCS'];
const srcCmapsDir = path.join(SRC_ROOT, 'cmaps');
let count = 0;
for (const fn of fs.readdirSync(srcCmapsDir)) {
  if (!fn.endsWith('.bcmap')) continue;
  if (!CJK_PREFIXES.some((p) => fn.startsWith(p))) continue;
  fs.copyFileSync(path.join(srcCmapsDir, fn), path.join(DST_CMAPS, fn));
  count += 1;
}

console.log(`Staged pdfjs-dist legacy build + ${count} CJK cmaps -> public/vendor/pdfjs/`);
