#!/usr/bin/env node
// Sanitizes a researched repertoire JSON file into a clean song-request songs.json array,
// stripping any private vault paths or internal metadata fields.
// Usage: node scripts/sync_repertoire.mjs --in <input.json> --out <output.json>

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function arg(name) {
  const idx = process.argv.indexOf(name);
  return idx !== -1 && idx + 1 < process.argv.length ? process.argv[idx + 1] : '';
}

const inFile = arg('--in');
const outFile = arg('--out') || path.join(__dirname, '..', 'data', 'songs.json');

if (!inFile) {
  console.error('Usage: node scripts/sync_repertoire.mjs --in <repertoire.json> [--out <songs.json>]');
  process.exit(1);
}

const raw = JSON.parse(fs.readFileSync(path.resolve(inFile), 'utf8'));
if (!Array.isArray(raw)) {
  console.error('Input JSON must be an array');
  process.exit(1);
}

function clean(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

const seen = new Set();
const out = [];
for (const item of raw) {
  if (!item || typeof item.title !== 'string' || !item.title.trim()) continue;
  const title = clean(item.title, 60);
  const artist = clean(item.artist || '', 40);
  const dedupeKey = `${title.toLowerCase()}::${artist.toLowerCase()}`;
  if (seen.has(dedupeKey)) continue;
  seen.add(dedupeKey);
  out.push({
    title,
    artist,
    tag: clean(item.tag || '流行', 12) || '流行',
    keyNote: clean(item.keyNote || '', 60),
    enabled: item.enabled !== false,
  });
}

fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
fs.writeFileSync(path.resolve(outFile), JSON.stringify(out, null, 2) + '\n', 'utf8');
const enabledCount = out.filter((s) => s.enabled).length;
console.log(`Synced ${out.length} songs (${enabledCount} enabled, ${out.length - enabledCount} hidden) -> ${outFile}`);
