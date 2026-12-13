// Balance harness: runs thousands of headless battles across CPU cores.
//   node scripts/balance.mjs            -> pure-army matchup matrix + mixed-army value regression
//   node scripts/balance.mjs pure       -> only the matrix (each unit type, $500 of it, vs every other)
//   node scripts/balance.mjs mixed 1200 -> only the regression, over N random armies on random maps
// Goal: every unit beats something and loses to something (rock-paper-scissors), and in mixed armies
// no unit's dollars are worth far more than another's.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { UNITS, CATALOG, BUY_ORDER, buildFormation } from '../public/js/units.js';
import { generateMap } from '../public/js/terrain.js';
import { runHeadless } from '../public/js/sim.js';

const FIGHTERS = BUY_ORDER.filter((k) => k !== 'medic' && k !== 'wall');
const BUDGET = 500;

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

function pureArmy(type) { return [{ type, count: Math.floor(BUDGET / CATALOG[type].cost), row: CATALOG[type].row, lane: 0 }]; }

function randomArmy(R) {
  const kinds = [...BUY_ORDER].sort(() => R() - 0.5).slice(0, 2 + Math.floor(R() * 4));
  const weights = kinds.map(() => 0.3 + R());
  const tot = weights.reduce((a, b) => a + b, 0);
  const army = [];
  let left = BUDGET;
  kinds.forEach((k, i) => {
    const c = CATALOG[k];
    const n = Math.min(c.max || 999, Math.floor(((BUDGET * weights[i]) / tot) / c.cost));
    const row = k === 'wall' ? (R() < 0.6 ? 'b' : 'm') : c.row; // like an AI would: walls in front of the shooters
    if (n > 0 && n * c.cost <= left) { army.push({ type: k, count: n, row, lane: R() < 0.55 ? 0 : 1 + Math.floor(R() * 3) }); left -= n * c.cost; }
  });
  // walls go where a sensible commander puts them: same row + lane as the first group of shooters
  const walls = army.find((e) => e.type === 'wall'), shooters = army.find((e) => CATALOG[e.type].proj && !CATALOG[e.type].kite);
  if (walls && shooters) { walls.row = process.env.WALLROW || shooters.row; walls.lane = shooters.lane; }
  // spend leftovers on recruits so both sides use ~all $500
  if (left >= 5) army.push({ type: 'recruit', count: Math.floor(left / 5), row: 'f', lane: 0 });
  return army;
}

function fight(armyA, armyB, seed, mapStyle) {
  const map = mapStyle ? generateMap(mapStyle, seed) : null;
  const pl = [...buildFormation(armyA, 0, seed), ...buildFormation(armyB, 1, seed + 1)];
  const b = runHeadless(pl, { seed, timeLimit: 120, map });
  return { winner: b.winner, t: b.t };
}

if (!isMainThread) {
  const out = workerData.jobs.map((j) => ({ ...j, ...fight(j.a, j.b, j.seed, j.map) }));
  parentPort.postMessage(out);
} else {
  const mode = process.argv[2] || 'all';
  const N = +process.argv[3] || 900;
  const cores = Math.max(1, os.cpus().length - 1);
  const runAll = (jobs) => new Promise((resolve) => {
    const chunks = Array.from({ length: cores }, () => []);
    jobs.forEach((j, i) => chunks[i % cores].push(j));
    let done = 0; const res = [];
    for (const c of chunks.filter((c) => c.length)) {
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: { jobs: c } });
      w.on('message', (m) => { res.push(...m); if (++done === chunks.filter((c) => c.length).length) resolve(res); });
    }
  });
  const pad = (s, n) => String(s).padEnd(n);
  const t0 = Date.now();

  if (mode === 'all' || mode === 'pure') {
    const jobs = [];
    for (let i = 0; i < FIGHTERS.length; i++) for (let j = i + 1; j < FIGHTERS.length; j++) for (let s = 1; s <= 3; s++) {
      jobs.push({ i, j, a: pureArmy(FIGHTERS[i]), b: pureArmy(FIGHTERS[j]), seed: s, map: 'open' });
      jobs.push({ i: j, j: i, a: pureArmy(FIGHTERS[j]), b: pureArmy(FIGHTERS[i]), seed: s + 100, map: 'open' });
    }
    const res = await runAll(jobs);
    const W = FIGHTERS.map(() => FIGHTERS.map(() => 0)), G = FIGHTERS.map(() => FIGHTERS.map(() => 0));
    for (const r of res) { G[r.i][r.j]++; G[r.j][r.i]++; if (r.winner === 0) W[r.i][r.j]++; else if (r.winner === 1) W[r.j][r.i]++; else { W[r.i][r.j] += 0.5; W[r.j][r.i] += 0.5; } }
    console.log(`\nPure $${BUDGET} armies on an open field (row beats column, % of ${G[0][1]} games)\n`);
    console.log(pad('', 12) + FIGHTERS.map((k) => pad(UNITS[k].code, 5)).join('') + ' overall  beats  loses to');
    FIGHTERS.forEach((k, i) => {
      const row = FIGHTERS.map((_, j) => (i === j ? pad('-', 5) : pad(Math.round((100 * W[i][j]) / G[i][j]), 5))).join('');
      const tot = W[i].reduce((a, b) => a + b, 0) / G[i].reduce((a, b) => a + b, 0);
      const beats = FIGHTERS.filter((_, j) => j !== i && W[i][j] / G[i][j] > 0.6).length;
      const loses = FIGHTERS.filter((_, j) => j !== i && W[i][j] / G[i][j] < 0.4).length;
      console.log(pad(k, 12) + row + pad(Math.round(tot * 100) + '%', 9) + pad(beats, 7) + loses);
    });
  }

  if (mode === 'all' || mode === 'mixed') {
    const R = rng(12345);
    const styles = ['open', 'mixed', 'rocks', 'woods', 'hills', 'marsh', 'ruins'];
    const jobs = [];
    for (let n = 0; n < N; n++) jobs.push({ a: randomArmy(R), b: randomArmy(R), seed: 1000 + n, map: styles[n % styles.length] });
    const res = await runAll(jobs);
    // ridge regression: outcome (+1 red, -1 blue) ~ difference in $ spent per unit type
    const K = BUY_ORDER.length;
    const spend = (army) => { const v = new Array(K).fill(0); for (const e of army) v[BUY_ORDER.indexOf(e.type)] += (e.count * CATALOG[e.type].cost) / 100; return v; };
    const XtX = Array.from({ length: K }, () => new Array(K).fill(0)), Xty = new Array(K).fill(0);
    const byMap = {}; let times = [];
    for (const r of res) {
      const a = spend(r.a), b = spend(r.b), x = a.map((v, i) => v - b[i]);
      const y = r.winner === 0 ? 1 : r.winner === 1 ? -1 : 0;
      for (let i = 0; i < K; i++) { Xty[i] += x[i] * y; for (let j = 0; j < K; j++) XtX[i][j] += x[i] * x[j]; }
      byMap[r.map] = (byMap[r.map] || 0) + 1; times.push(r.t);
    }
    for (let i = 0; i < K; i++) XtX[i][i] += 2; // ridge
    // solve with Gaussian elimination
    const A = XtX.map((row, i) => [...row, Xty[i]]);
    for (let c = 0; c < K; c++) {
      let p = c; for (let r = c + 1; r < K; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]];
      for (let r = 0; r < K; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k <= K; k++) A[r][k] -= f * A[c][k]; }
    }
    const beta = A.map((row, i) => row[K] / row[i]);
    const mean = beta.reduce((a, b) => a + b, 0) / K;
    times.sort((a, b) => a - b);
    console.log(`\nMixed armies: ${res.length} battles on ${Object.keys(byMap).length} map styles, median ${times[times.length >> 1].toFixed(1)} sim-s`);
    console.log(`Value of $100 in each unit vs. the average (0 = fair, + = too strong, - = too weak). Average $100 = ${mean.toFixed(3)}:\n`);
    BUY_ORDER.map((k, i) => [k, beta[i] - mean]).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => {
      const bar = v >= 0 ? '+'.repeat(Math.round(v * 100)) : '-'.repeat(Math.round(-v * 100));
      console.log(pad(k, 12) + pad((v >= 0 ? '+' : '') + v.toFixed(3), 9) + bar);
    });
  }
  console.log(`\n(${((Date.now() - t0) / 1000).toFixed(1)}s on ${cores} cores)`);
}
