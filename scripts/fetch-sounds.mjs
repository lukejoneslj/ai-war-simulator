// Downloads CC0 sound effects from Freesound into public/sounds/ (run once: npm run sounds).
// Needs FREESOUND_API_KEY in .env. Writes public/sounds/sounds.json (manifest + credits).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'sounds');
for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const KEY = process.env.FREESOUND_API_KEY;
if (!KEY) { console.error('FREESOUND_API_KEY missing in .env'); process.exit(1); }

// effect -> [query, max duration (s), how many variants]
const WANT = {
  hit:    ['sword hit', 1.0, 3, /knife|wall/i],
  smash:  ['heavy punch impact', 1.2, 2],
  charge: ['horse neigh', 2.0, 1],
  bow:    ['bow arrow release', 1.2, 2, /melee|swing/i],
  thunk:  ['arrow impact', 1.0, 2],
  throw:  ['whoosh', 0.8, 1],
  boom:   ['explosion', 2.5, 2, /metal|crash|glass/i],
  shot:   ['gunshot', 1.5, 2, /scope|zoom|reload|shell|empty/i],
  die:    ['cartoon pop', 0.8, 3],
  heal:   ['magic sparkle', 1.5, 1],
  place:  ['pop click', 0.4, 2],
  start:  ['war drums', 3.5, 1, /fail|sad|loop/i],
  win:    ['victory fanfare', 4.0, 1],
};

async function search(query, maxDur) {
  const u = new URL('https://freesound.org/apiv2/search/text/');
  u.searchParams.set('query', query);
  u.searchParams.set('filter', `license:"Creative Commons 0" duration:[0.05 TO ${maxDur}]`);
  u.searchParams.set('sort', 'rating_desc');
  u.searchParams.set('fields', 'id,name,username,license,duration,previews,num_downloads,avg_rating');
  u.searchParams.set('page_size', '15');
  const r = await fetch(u, { headers: { Authorization: `Token ${KEY}` } });
  if (!r.ok) throw new Error(`search "${query}": HTTP ${r.status} ${await r.text()}`);
  return (await r.json()).results || [];
}

fs.mkdirSync(OUT, { recursive: true });
// `node scripts/fetch-sounds.mjs boom shot` re-fetches only those effects
const only = process.argv.slice(2);
let manifest = {};
try { manifest = JSON.parse(fs.readFileSync(path.join(OUT, 'sounds.json'), 'utf8')); } catch {}
for (const [fx, [query, maxDur, n, skip]] of Object.entries(WANT)) {
  if (only.length && !only.includes(fx)) continue;
  const res = (await search(query, maxDur)).filter((s) => !skip || !skip.test(s.name)).sort((a, b) => b.num_downloads - a.num_downloads).slice(0, n);
  manifest[fx] = [];
  for (const [i, s] of res.entries()) {
    const file = `${fx}_${i}.mp3`;
    const r = await fetch(s.previews['preview-hq-mp3']);
    if (!r.ok) { console.warn(`  skip ${s.id}: HTTP ${r.status}`); continue; }
    fs.writeFileSync(path.join(OUT, file), Buffer.from(await r.arrayBuffer()));
    manifest[fx].push({ file, id: s.id, name: s.name, by: s.username, license: s.license, duration: s.duration, url: `https://freesound.org/s/${s.id}/` });
  }
  console.log(`${fx.padEnd(7)} ${manifest[fx].map((m) => `${m.name} (${m.duration.toFixed(2)}s)`).join(' | ') || 'NONE FOUND'}`);
}
fs.writeFileSync(path.join(OUT, 'sounds.json'), JSON.stringify(manifest, null, 2));
console.log(`\nSaved to ${OUT}`);
