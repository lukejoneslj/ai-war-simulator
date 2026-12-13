// Terrain: seeded, mirror-symmetric maps + geometry helpers. Pure JS (browser + Node).
//
// Obstacles block movement and straight shots (arrows, bullets):
//   rock  – neutral circle, indestructible
//   ruin  – neutral stone wall, destructible
//   wall  – bought by a team; blocks ENEMY movement and ENEMY shots only (own troops step over it)
// Zones change how units fight inside them:
//   forest – slow (cavalry very slow, no charge), arrows/bullets miss 40% vs units inside
//   hill   – shooters standing on it get +25% range
//   mud    – very slow, cavalry crawls, no charge
import { WORLD, MID, FIELD, FORTS, cellOf } from './units.js';

export const MAP_STYLES = ['random', 'open', 'mixed', 'rocks', 'woods', 'hills', 'marsh', 'ruins'];
export const ZONE = {
  forest: { slow: 0.65, cavSlow: 0.45, missVsInside: 0.4 },
  hill: { rangeMul: 1.25 },
  mud: { slow: 0.5, cavSlow: 0.35 },
};
export const RUIN_HP = 700;

function rand(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- generation ----------
export function generateMap(style = 'random', seed = 1) {
  const R = rand(seed * 7919 + 17);
  const pick = (arr) => arr[Math.floor(R() * arr.length)];
  if (style === 'random') style = pick(['mixed', 'mixed', 'mixed', 'rocks', 'woods', 'hills', 'marsh', 'ruins']);
  const map = { style, seed, rocks: [], ruins: [], zones: [] };
  if (style === 'open') return map;

  const placed = []; // {x,y,r} footprints on red half + center, for spacing
  const fits = (x, y, r) => placed.every((p) => Math.hypot(p.x - x, p.y - y) > p.r + r + 18);
  const spot = (r, xMin = 90, xMax = MID - 40 - r) => {
    for (let i = 0; i < 40; i++) {
      const x = xMin + R() * (xMax - xMin), y = FIELD.top + r * 0.6 + R() * (FIELD.bottom - FIELD.top - r * 1.2);
      if (fits(x, y, r)) { placed.push({ x, y, r }); return { x, y }; }
    }
    return null;
  };
  const centerSpot = (r) => {
    for (let i = 0; i < 30; i++) {
      const y = 140 + R() * (WORLD.h - 280);
      if (fits(MID, y, r)) { placed.push({ x: MID, y, r }); return { x: MID, y }; }
    }
    return null;
  };
  const addZone = (kind, r, center = false) => {
    const p = center ? centerSpot(r) : spot(r);
    if (!p) return;
    const z = { kind, x: p.x, y: p.y, r };
    if (kind === 'forest') {
      z.trees = [];
      const n = Math.round((r * r) / 420);
      for (let i = 0; i < n * 3 && z.trees.length < n; i++) {
        const a = R() * Math.PI * 2, d = Math.sqrt(R()) * (r - 14);
        const t = { dx: Math.cos(a) * d, dy: Math.sin(a) * d * 0.9, s: 0.8 + R() * 0.45 };
        if (z.trees.every((o) => Math.hypot(o.dx - t.dx, o.dy - t.dy) > 17)) z.trees.push(t);
      }
    }
    if (kind === 'mud') z.blobs = Array.from({ length: 5 }, () => ({ dx: (R() - 0.5) * r, dy: (R() - 0.5) * r * 0.6, s: 0.4 + R() * 0.4 }));
    map.zones.push(z);
  };
  const addRock = (center = false) => {
    const r = 15 + R() * 15;
    const p = center ? centerSpot(r) : spot(r);
    if (p) map.rocks.push({ x: p.x, y: p.y, r, v: R() });
  };
  const addRuin = () => {
    const vertical = R() < 0.6;
    const len = 34 + R() * 34;
    const hw = vertical ? 8 : len, hh = vertical ? len : 8;
    const p = spot(Math.max(hw, hh) + 6);
    if (p) map.ruins.push({ x: p.x, y: p.y, hw, hh });
  };
  const n = (a, b) => a + Math.floor(R() * (b - a + 1));

  switch (style) {
    case 'rocks': for (let i = n(4, 6); i--;) addRock(); if (R() < 0.7) addRock(true); break;
    case 'woods': for (let i = n(2, 3); i--;) addZone('forest', 55 + R() * 30); if (R() < 0.6) addZone('forest', 60 + R() * 20, true); addRock(); break;
    case 'hills': for (let i = n(1, 2); i--;) addZone('hill', 70 + R() * 25); addZone('hill', 85 + R() * 15, true); for (let i = n(1, 2); i--;) addRock(); break;
    case 'marsh': for (let i = n(2, 3); i--;) addZone('mud', 50 + R() * 30); if (R() < 0.6) addZone('mud', 55 + R() * 25, true); addZone('forest', 50 + R() * 20); break;
    case 'ruins': for (let i = n(3, 5); i--;) addRuin(); for (let i = n(1, 2); i--;) addRock(); if (R() < 0.5) addZone('hill', 70 + R() * 20, true); break;
    default: // mixed
      if (R() < 0.6) { const c = pick(['hill', 'forest', 'mud', 'rock']); c === 'rock' ? addRock(true) : addZone(c, 65 + R() * 25, true); }
      for (let i = n(1, 3); i--;) addRock();
      addZone('forest', 50 + R() * 30);
      if (R() < 0.7) addZone('hill', 65 + R() * 25);
      if (R() < 0.5) addZone('mud', 45 + R() * 25);
      if (R() < 0.5) addRuin();
  }

  // mirror red-half features onto blue's half (center features sit on the midline already)
  const mx = (x) => WORLD.w - x;
  for (const r of [...map.rocks]) if (Math.abs(r.x - MID) > 1) map.rocks.push({ ...r, x: mx(r.x) });
  for (const w of [...map.ruins]) map.ruins.push({ ...w, x: mx(w.x) });
  for (const z of [...map.zones]) if (Math.abs(z.x - MID) > 1) {
    map.zones.push({ ...z, x: mx(z.x), trees: z.trees?.map((t) => ({ ...t, dx: -t.dx })), blobs: z.blobs?.map((b) => ({ ...b, dx: -b.dx })) });
  }
  return map;
}

// Tiny text description for the AI prompt, in the same ROW+LANE language as the orders.
export function describeMap(map) {
  if (!map) return 'open field';
  const groups = {};
  const add = (kind, x, y) => {
    let tag;
    if (Math.abs(x - MID) < 2) tag = `mid${cellOf(MID - 300, y).lane}`;
    else if (x > MID) return;
    else { const c = cellOf(x, y); tag = c.row + c.lane; }
    (groups[kind] ||= new Set()).add(tag);
  };
  for (const r of map.rocks) add('rocks', r.x, r.y);
  for (const w of map.ruins) add('ruin walls', w.x, w.y);
  for (const z of map.zones) add(z.kind, z.x, z.y);
  const parts = Object.entries(groups).map(([k, s]) => `${k} ${[...s].join(' ')}`);
  return parts.length ? parts.join('; ') + ' (mid = center line)' : 'open field';
}

// ---------- obstacles ----------
export function buildObstacles(map) {
  const out = [];
  if (!map) return out;
  for (const r of map.rocks) out.push({ shape: 'circle', kind: 'rock', team: -1, x: r.x, y: r.y, r: r.r, hp: Infinity, maxHp: Infinity, alive: true, v: r.v });
  for (const w of map.ruins) out.push({ shape: 'rect', kind: 'ruin', team: -1, x: w.x, y: w.y, hw: w.hw, hh: w.hh, hp: RUIN_HP, maxHp: RUIN_HP, alive: true, hitT: 9 });
  return out;
}
export function makeWall(p) {
  const W = FORTS.wall;
  return { shape: 'rect', kind: 'wall', team: p.team, x: p.x, y: p.y, hw: W.w / 2, hh: W.h / 2, hp: W.hp, maxHp: W.hp, alive: true, hitT: 9 };
}

export function zonesAt(map, x, y) {
  const z = { forest: false, hill: false, mud: false };
  if (!map) return z;
  for (const s of map.zones) if ((x - s.x) ** 2 + ((y - s.y) / 0.9) ** 2 < s.r * s.r) z[s.kind] = true;
  return z;
}

// first contact parameter t in [0,1] of segment p0->p1 with obstacle grown by pad, or -1
export function segHit(o, x0, y0, x1, y1, pad = 0) {
  const dx = x1 - x0, dy = y1 - y0;
  if (o.shape === 'circle') {
    const R = o.r + pad, fx = x0 - o.x, fy = y0 - o.y;
    const c = fx * fx + fy * fy - R * R;
    if (c <= 0) return 0;
    const a = dx * dx + dy * dy, b = 2 * (fx * dx + fy * dy);
    const disc = b * b - 4 * a * c;
    if (disc < 0 || a === 0) return -1;
    const t = (-b - Math.sqrt(disc)) / (2 * a);
    return t >= 0 && t <= 1 ? t : -1;
  }
  let tmin = 0, tmax = 1;
  for (const [p, d, lo, hi] of [[x0, dx, o.x - o.hw - pad, o.x + o.hw + pad], [y0, dy, o.y - o.hh - pad, o.y + o.hh + pad]]) {
    if (Math.abs(d) < 1e-9) { if (p < lo || p > hi) return -1; continue; }
    let t1 = (lo - p) / d, t2 = (hi - p) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
    if (tmin > tmax) return -1;
  }
  return tmin;
}

// distance from a point to the obstacle's surface (0 if inside)
export function surfDist(o, x, y) {
  if (o.shape === 'circle') return Math.max(0, Math.hypot(x - o.x, y - o.y) - o.r);
  const qx = Math.max(o.x - o.hw, Math.min(o.x + o.hw, x)), qy = Math.max(o.y - o.hh, Math.min(o.y + o.hh, y));
  return Math.hypot(x - qx, y - qy);
}
export function nearPoint(o, x, y) {
  if (o.shape === 'circle') return [o.x, o.y];
  return [Math.max(o.x - o.hw, Math.min(o.x + o.hw, x)), Math.max(o.y - o.hh, Math.min(o.y + o.hh, y))];
}

// push a unit (x,y,radius) out of an obstacle; returns true if it was overlapping
export function pushOut(o, u, ur) {
  if (o.shape === 'circle') {
    let dx = u.x - o.x, dy = u.y - o.y, d = Math.hypot(dx, dy);
    const min = o.r + ur;
    if (d >= min) return false;
    if (d < 0.01) { dx = u.team === 0 ? -1 : 1; dy = 0; d = 1; }
    u.x = o.x + (dx / d) * min; u.y = o.y + (dy / d) * min;
    return true;
  }
  const qx = Math.max(o.x - o.hw, Math.min(o.x + o.hw, u.x)), qy = Math.max(o.y - o.hh, Math.min(o.y + o.hh, u.y));
  const dx = u.x - qx, dy = u.y - qy, d = Math.hypot(dx, dy);
  if (d >= ur) return false;
  if (d > 0.01) { u.x = qx + (dx / d) * ur; u.y = qy + (dy / d) * ur; return true; }
  // centre inside the rect: exit along the shallowest axis
  const px = o.hw + ur - Math.abs(u.x - o.x), py = o.hh + ur - Math.abs(u.y - o.y);
  if (px < py) u.x += Math.sign(u.x - o.x || (u.team === 0 ? -1 : 1)) * px;
  else u.y += Math.sign(u.y - o.y || 1) * py;
  return true;
}
