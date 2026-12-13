// Deterministic battle simulation. Pure JS, no DOM: runs in the browser or in Node.
import { UNITS, WORLD } from './units.js';
import { ZONE, buildObstacles, makeWall, zonesAt, segHit, surfDist, nearPoint, pushOut } from './terrain.js';

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// how hard each attack kind hits walls / ruins
const WALL_MUL = { melee: 1, arrow: 0.2, bullet: 0.2, bomb: 1.5, boulder: 4 };

export function createBattle(placements, { seed = 1, timeLimit = 150, map = null } = {}) {
  const rng = mulberry32(seed);
  const obs = buildObstacles(map);
  for (const p of placements) if (p.type === 'wall') obs.push(makeWall(p));
  const units = placements.filter((p) => UNITS[p.type]).map((p, i) => {
    const S = UNITS[p.type];
    return {
      id: i, type: p.type, team: p.team, x: p.x, y: p.y, px: p.x, py: p.y, vx: 0, vy: 0, kx: 0, ky: 0,
      hp: S.hp, maxHp: S.hp, cd: rng() * (S.cd || 1), retarget: rng() * 0.3, target: null,
      face: p.team === 0 ? 1 : -1, alive: true, deadT: 0, deathDir: 1, run: 0,
      walk: rng() * 10, atkT: 9, hitT: 9, healT: 0, moving: false,
      zone: { forest: false, hill: false, mud: false }, intent: 0, stuckT: 0, wallT: null, avoid: null, blockedBy: null,
    };
  });
  return {
    t: 0, units, obs, map, proj: [], events: [], rng, timeLimit, seed,
    over: false, winner: null, reason: '', kills: [0, 0], killsBy: [{}, {}],
    startValue: [teamValue(units, 0), teamValue(units, 1)],
  };
}

export function teamValue(units, team) {
  let v = 0;
  for (const u of units) if (u.alive && u.team === team) v += UNITS[u.type].cost * (u.hp / u.maxHp);
  return v;
}

// ---------- terrain helpers ----------
const blocksMove = (o, u) => o.alive && o.team !== u.team;     // neutral (-1) blocks everyone, walls only block enemies
const blocksShot = (o, team) => o.alive && o.team !== team;
const breakable = (o) => o.alive && Number.isFinite(o.hp);
const straightShot = (S) => S.proj === 'arrow' || S.proj === 'bullet';

function effRange(u) {
  const S = UNITS[u.type];
  return S.proj && u.zone.hill ? S.range * ZONE.hill.rangeMul : S.range;
}
function speedMul(u) {
  const S = UNITS[u.type];
  let m = 1;
  if (u.zone.forest) m = Math.min(m, S.cavalry ? ZONE.forest.cavSlow : ZONE.forest.slow);
  if (u.zone.mud) m = Math.min(m, S.cavalry ? ZONE.mud.cavSlow : ZONE.mud.slow);
  return m;
}

// First obstacle between shooter and point that stops a straight shot. Cover hugging the shooter is ignored
// (they fire over their own parapet); cover hugging the target protects it.
function lineOfFire(b, u, tx, ty) {
  const ex = UNITS[u.type].r + 22;
  let best = null, bt = Infinity;
  for (const o of b.obs) {
    if (!blocksShot(o, u.team) || surfDist(o, u.x, u.y) < ex) continue;
    const t = segHit(o, u.x, u.y, tx, ty, 1);
    if (t >= 0 && t < bt) { bt = t; best = o; }
  }
  return best ? { o: best, t: bt } : null;
}

// Walk toward a point, sliding around blocking obstacles (keeps the chosen side so units don't dither).
function steer(b, u, tx, ty, stepLen) {
  const S = UNITS[u.type];
  const dx = tx - u.x, dy = ty - u.y, d = Math.hypot(dx, dy) || 0.001;
  let ux = dx / d, uy = dy / d;
  const look = Math.min(d, 46 + S.r * 2);
  let best = null, bt = Infinity;
  for (const o of b.obs) {
    if (!blocksMove(o, u) || surfDist(o, u.x, u.y) > look + S.r) continue;
    const t = segHit(o, u.x, u.y, u.x + ux * look, u.y + uy * look, S.r + 1);
    if (t >= 0 && t < bt) { bt = t; best = o; }
  }
  if (best) {
    const [qx, qy] = nearPoint(best, u.x, u.y);
    let ox = qx - u.x, oy = qy - u.y; const od = Math.hypot(ox, oy) || 1; ox /= od; oy /= od;
    let side;
    if (u.avoid && u.avoid.o === best) side = u.avoid.side;
    else {
      const cx = best.x - u.x, cy = best.y - u.y, cd = Math.hypot(cx, cy) || 1;
      const s1 = (-oy * ux + ox * uy) - ((-oy * cx + ox * cy) / cd) * 0.9;
      const s2 = (oy * ux - ox * uy) - ((oy * cx - ox * cy) / cd) * 0.9;
      side = s1 >= s2 ? 1 : -1;
    }
    u.avoid = { o: best, side };
    const px = -oy * side, py = ox * side;
    const nx = px + ux * 0.3, ny = py + uy * 0.3, nd = Math.hypot(nx, ny) || 1;
    ux = nx / nd; uy = ny / nd;
  }
  u.x += ux * stepLen; u.y += uy * stepLen;
  u.intent = stepLen; u.moving = true;
  if (Math.abs(ux) > 0.2) u.face = ux > 0 ? 1 : -1;
}
// Run from (fx,fy) toward open ground: sample directions, avoid edges, obstacles and other enemies,
// so kiting units circle around instead of backing into a corner.
function flee(b, u, fx, fy, stepLen, alive) {
  let ax = u.x - fx, ay = u.y - fy; const d = Math.hypot(ax, ay) || 1; ax /= d; ay /= d;
  let best = null, bs = -Infinity;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a);
    const px = u.x + dx * 90, py = u.y + dy * 90;
    let s = dx * ax + dy * ay;
    const edge = Math.min(px, WORLD.w - px, py - 20, WORLD.h - 20 - py);
    if (edge < 70) s -= (70 - edge) / 35;
    for (const o of b.obs) if (blocksMove(o, u) && surfDist(o, px, py) < 30) s -= 1;
    if (alive) for (const e of alive) {
      if (e.team === u.team || !UNITS[e.type].melee) continue;
      const q = Math.hypot(e.x - px, e.y - py);
      if (q < 120) s -= (120 - q) / 120;
    }
    if (s > bs) { bs = s; best = [px, py]; }
  }
  steer(b, u, best[0], best[1], stepLen);
}

// ---------- damage ----------
function damage(b, t, amt, srcType, srcTeam, kind) {
  if (!t.alive) return;
  const ts = UNITS[t.type];
  const ss = UNITS[srcType];
  if (ss && ss.vsLarge && ts.large) amt *= ss.vsLarge;
  if (ts.projArmor && (kind === 'arrow' || kind === 'bomb')) amt *= 1 - ts.projArmor;
  t.hp -= amt;
  t.hitT = 0;
  if (t.hp <= 0) {
    t.alive = false; t.hp = 0; t.deadT = 0;
    b.kills[srcTeam]++;
    b.killsBy[srcTeam][srcType] = (b.killsBy[srcTeam][srcType] || 0) + 1;
    b.events.push({ k: 'die', x: t.x, y: t.y, type: t.type, team: t.team });
  }
}
function damageWall(b, o, amt, x, y) {
  if (!breakable(o)) return;
  o.hp -= amt; o.hitT = 0;
  b.events.push({ k: 'wallhit', x: x ?? o.x, y: y ?? o.y });
  if (o.hp <= 0) { o.alive = false; o.hp = 0; b.events.push({ k: 'wallbreak', x: o.x, y: o.y, kind: o.kind }); }
}

function knock(t, fromX, fromY, power) {
  const dx = t.x - fromX, dy = t.y - fromY, d = Math.hypot(dx, dy) || 1;
  const m = 10 / UNITS[t.type].r; // big units barely move
  t.kx += (dx / d) * power * m;
  t.ky += (dy / d) * power * m;
}

// ---------- targeting ----------
function pickEnemy(b, u, alive) {
  const S = UNITS[u.type];
  const R = effRange(u), straight = straightShot(S);
  let best = null, bestScore = Infinity;
  for (const e of alive) {
    if (e.team === u.team) continue;
    const d = Math.hypot(e.x - u.x, e.y - u.y);
    let score = d;
    if (S.proj === 'bullet') score = d <= R + 30 ? -UNITS[e.type].cost * 100 + d : d + 10000; // snipers: priciest target in reach
    if (S.cavalry && S.melee && UNITS[e.type].proj) score -= 90; // knights love raiding shooters
    if (straight && d <= R + 60) {
      if (e.zone.forest) score += S.proj === 'bullet' ? 3000 : 60;
      if (lineOfFire(b, u, e.x, e.y)) score += S.proj === 'bullet' ? 50000 : 400;
    }
    if (score < bestScore) { bestScore = score; best = e; }
  }
  return best;
}

// Catapults: hit the biggest cluster in range, or an enemy wall sheltering troops.
function pickCatapult(b, u, alive) {
  const S = UNITS[u.type], R = effRange(u);
  const enemies = alive.filter((e) => e.team !== u.team);
  let best = null, bs = -Infinity;
  for (const e of enemies) {
    const gap = Math.hypot(e.x - u.x, e.y - u.y) - S.r - UNITS[e.type].r;
    if (gap < S.minRange || gap > R) continue;
    let c = 0;
    for (const f of enemies) if ((f.x - e.x) ** 2 + (f.y - e.y) ** 2 < S.splash * S.splash) c++;
    const score = c * 10 + UNITS[e.type].cost * 0.04 - gap * 0.004;
    if (score > bs) { bs = score; best = e; }
  }
  for (const o of b.obs) {
    if (o.kind === 'rock' || !breakable(o) || o.team === u.team) continue;
    const gap = surfDist(o, u.x, u.y) - S.r;
    if (gap < S.minRange || gap > R) continue;
    let c = 0;
    for (const f of enemies) if (surfDist(o, f.x, f.y) < 90) c++;
    if (o.team === -1 && c === 0) continue;
    const score = (o.team === -1 ? 2 : 6) + c * 9;
    if (score > bs) { bs = score; best = o; }
  }
  if (best) return best;
  let near = null, nd = Infinity;
  for (const e of enemies) { const d = Math.hypot(e.x - u.x, e.y - u.y); if (d < nd) { nd = d; near = e; } }
  return near;
}

function pickHeal(u, alive) {
  let best = null, bestScore = -Infinity, near = null, nearD = Infinity;
  for (const a of alive) {
    if (a.team !== u.team || a === u) continue;
    const d = Math.hypot(a.x - u.x, a.y - u.y);
    if (a.hp < a.maxHp) {
      const score = (1 - a.hp / a.maxHp) * 2 - d / 300;
      if (d < 350 && score > bestScore) { bestScore = score; best = a; }
    }
    if (!UNITS[a.type].healer && d < nearD) { nearD = d; near = a; }
  }
  u.follow = !best;
  return best || near;
}

function nearestEnemy(u, alive, meleeOnly = false) {
  let bd = Infinity, be = null;
  for (const e of alive) {
    if (e.team === u.team || (meleeOnly && !UNITS[e.type].melee)) continue;
    const d = Math.hypot(e.x - u.x, e.y - u.y) - UNITS[e.type].r;
    if (d < bd) { bd = d; be = e; }
  }
  return [be, bd];
}

// ---------- attacks ----------
function attack(b, u, t, d, dx, dy, alive) {
  const S = UNITS[u.type];
  u.cd = S.cd * (0.9 + b.rng() * 0.2);
  u.atkT = 0;
  if (S.proj === 'bullet') {
    const miss = t.zone.forest && b.rng() < ZONE.forest.missVsInside;
    const lof = lineOfFire(b, u, t.x, t.y);
    if (lof) {
      const hx = u.x + (t.x - u.x) * lof.t, hy = u.y + (t.y - u.y) * lof.t;
      damageWall(b, lof.o, S.dmg * WALL_MUL.bullet, hx, hy);
      b.events.push({ k: 'shot', x: u.x + u.face * 14, y: u.y - 3, x2: hx, y2: hy });
    } else if (miss) {
      b.events.push({ k: 'shot', x: u.x + u.face * 14, y: u.y - 3, x2: t.x + (b.rng() - 0.5) * 40, y2: t.y - 18 });
    } else {
      damage(b, t, S.dmg, u.type, u.team, 'bullet');
      b.events.push({ k: 'shot', x: u.x + u.face * 14, y: u.y - 3, x2: t.x, y2: t.y });
    }
    return;
  }
  if (S.proj) {
    const isWall = !!t.shape;
    const speed = S.proj === 'arrow' ? 520 : S.proj === 'boulder' ? 240 : 300;
    const dur = Math.max(0.15, d / speed);
    let tx = isWall ? t.x : t.x + t.vx * dur * 0.8, ty = isWall ? t.y : t.y + t.vy * dur * 0.8;
    let hitObs = null;
    if (S.proj === 'arrow') {
      const lof = lineOfFire(b, u, tx, ty);
      if (lof) { tx = u.x + (tx - u.x) * lof.t; ty = u.y + (ty - u.y) * lof.t; hitObs = lof.o; }
    }
    const arc = S.proj === 'arrow' ? Math.min(70, d * 0.18) : S.proj === 'boulder' ? Math.min(230, 60 + d * 0.4) : Math.min(140, 30 + d * 0.35);
    b.proj.push({
      kind: S.proj, team: u.team, srcType: u.type, x0: u.x + u.face * 8, y0: u.y - 6, x1: tx, y1: ty, t: 0, dur,
      dmg: S.dmg, splash: S.splash || 0, arc, targetId: isWall ? -1 : t.id, hitObs,
    });
    b.events.push({ k: S.proj === 'arrow' ? 'bow' : 'throw', x: u.x, y: u.y, kind: S.proj });
    return;
  }
  let dmg = S.dmg;
  if (S.charge && u.run > 70) {
    dmg *= S.charge;
    knock(t, u.x, u.y, 260);
    b.events.push({ k: 'charge', x: t.x, y: t.y });
  }
  u.run = 0;
  if (S.cleave) {
    const px = u.x + (dx / d) * (S.r + 14), py = u.y + (dy / d) * (S.r + 14);
    for (const e of alive) {
      if (e.team === u.team || !e.alive) continue;
      if (Math.hypot(e.x - px, e.y - py) <= S.cleave + UNITS[e.type].r) {
        damage(b, e, dmg, u.type, u.team, 'melee');
        knock(e, u.x, u.y, 160);
      }
    }
    for (const o of b.obs) if (breakable(o) && o.team !== u.team && surfDist(o, px, py) <= S.cleave) damageWall(b, o, dmg * (S.wreck || 1), px, py);
    b.events.push({ k: 'smash', x: px, y: py });
  } else {
    damage(b, t, dmg, u.type, u.team, 'melee');
    knock(t, u.x, u.y, 40);
    b.events.push({ k: 'hit', x: (u.x + t.x) / 2, y: (u.y + t.y) / 2 - 4 });
  }
}

function hitWall(b, u, w) {
  const S = UNITS[u.type];
  u.cd = S.cd * (0.9 + b.rng() * 0.2);
  u.atkT = 0; u.run = 0;
  const [qx, qy] = nearPoint(w, u.x, u.y);
  if (Math.abs(qx - u.x) > 2) u.face = qx > u.x ? 1 : -1;
  damageWall(b, w, S.dmg * (S.wreck || 1) * WALL_MUL.melee, qx, qy);
  if (S.cleave) b.events.push({ k: 'smash', x: qx, y: qy });
}

// Shooters with one of their own walls just in front of them hold position early on and let the enemy come.
const GARRISON_TIME = 30;
function behindOwnWall(b, u) {
  const dir = u.team === 0 ? 1 : -1;
  let best = null, bd = 260;
  for (const o of b.obs) {
    if (o.kind !== 'wall' || !o.alive || o.team !== u.team) continue;
    const ahead = (o.x - u.x) * dir;
    if (ahead > -4 && ahead < bd && Math.abs(o.y - u.y) < o.hh + 26) { bd = ahead; best = o; }
  }
  return best;
}

function engaged(u, t, alive) {
  for (const f of alive) {
    if (f.team !== u.team || f === u || UNITS[f.type].healer) continue;
    if (Math.hypot(f.x - t.x, f.y - t.y) < UNITS[f.type].r + UNITS[t.type].r + 24) return true;
  }
  return false;
}

// ---------- per-unit brain ----------
function think(b, u, dt, alive) {
  const S = UNITS[u.type];
  u.cd -= dt; u.atkT += dt; u.hitT += dt;
  u.retarget -= dt;
  u.moving = false; u.intent = 0;
  if (u.zone.forest || u.zone.mud) u.run = 0; // no charging through trees or bog
  if (u.retarget <= 0 || !u.target || !u.target.alive) {
    u.target = S.healer ? pickHeal(u, alive) : S.proj === 'boulder' ? pickCatapult(b, u, alive) : pickEnemy(b, u, alive);
    u.retarget = (S.proj === 'boulder' ? 0.5 : 0.25) + b.rng() * 0.15;
    // garrison: stay in cover until the enemy is fighting our troops somewhere, then move up to help
    u.covered = S.proj && !S.kite && b.t < GARRISON_TIME && u.target && !u.target.shape && !engaged(u, u.target, alive) ? behindOwnWall(b, u) : null;
  }
  const t = u.target;
  if (!t) return;
  const stepLen = S.speed * speedMul(u) * dt;
  const isWall = !!t.shape;
  const dx = t.x - u.x, dy = t.y - u.y, d = Math.hypot(dx, dy) || 0.001;
  const gap = isWall ? surfDist(t, u.x, u.y) - S.r : d - S.r - UNITS[t.type].r;
  if (Math.abs(dx) > 2) u.face = dx > 0 ? 1 : -1;

  if (S.healer) {
    const [threat, td] = nearestEnemy(u, alive);
    if (threat && td < 70) { flee(b, u, threat.x, threat.y, stepLen, alive); return; }
    const want = u.follow ? 40 : S.range - 10;
    if (gap > want) steer(b, u, t.x, t.y, stepLen);
    if (!u.follow && gap <= S.range && t.hp < t.maxHp) {
      t.hp = Math.min(t.maxHp, t.hp + S.heal * dt);
      u.healT += dt; u.atkT = 0;
      if (u.healT > 0.45) { u.healT = 0; b.events.push({ k: 'heal', x: t.x, y: t.y - 14 }); }
    }
    return;
  }

  const R = effRange(u);

  // melee units stuck on an enemy wall start bashing it (unless their target is already in reach)
  if (S.melee && u.wallT) {
    const w = u.wallT;
    if (!w.alive || surfDist(w, u.x, u.y) > S.r + S.range + 14) u.wallT = null;
    else if (gap > S.range) { if (u.cd <= 0) hitWall(b, u, w); return; }
  }

  if (S.kite) { // horse archers: never let melee catch them, shoot on the move
    const [th, td] = nearestEnemy(u, alive, true);
    const danger = th && td - S.r < 85;
    if (danger) flee(b, u, th.x, th.y, stepLen, alive);
    else if (gap > R * 0.92) steer(b, u, t.x, t.y, stepLen);
    if (u.cd <= 0 && gap <= R) {
      const lof = lineOfFire(b, u, t.x, t.y);
      if (!lof || u.stuckT > 1) attack(b, u, t, d, dx, dy, alive);
      else if (!danger) steer(b, u, t.x, t.y, stepLen);
    }
    return;
  }

  if (S.proj === 'boulder') { // catapult: useless up close, so back off
    const [ne, nd] = nearestEnemy(u, alive);
    if (ne && nd - S.r < S.minRange * 0.7) { flee(b, u, ne.x, ne.y, stepLen, alive); return; }
    if (gap > R) {
      if (!u.covered) steer(b, u, t.x, t.y, stepLen);
      else { const w = u.covered, dir = u.team === 0 ? 1 : -1; if ((w.x - u.x) * dir > w.hw + S.r + 14) steer(b, u, w.x - dir * (w.hw + S.r + 8), u.y, stepLen); }
    }
    else if (gap >= S.minRange && u.cd <= 0) attack(b, u, t, d, dx, dy, alive);
    return;
  }

  if (gap > R) {
    if (u.covered) { // garrisoned: move up to just behind the wall, then wait there
      const w = u.covered, dir = u.team === 0 ? 1 : -1;
      if ((w.x - u.x) * dir > w.hw + S.r + 14) steer(b, u, w.x - dir * (w.hw + S.r + 8), u.y, stepLen);
      return;
    }
    steer(b, u, t.x, t.y, stepLen);
    u.run += stepLen;
    return;
  }
  // ranged units step back from melee attackers while reloading
  if (S.proj && gap < 35 && !isWall && UNITS[t.type].melee && u.cd > 0.3) {
    u.x -= (dx / d) * stepLen * 0.6; u.y -= (dy / d) * stepLen * 0.6; u.moving = true;
  }
  if (u.cd > 0) return;
  if (straightShot(S) && gap > 40 && u.stuckT < 1.2 && lineOfFire(b, u, t.x, t.y)) {
    steer(b, u, t.x, t.y, stepLen); // no clear shot: work around the cover
    return;
  }
  attack(b, u, t, d, dx, dy, alive);
}

function separate(alive) {
  const CELL = 48, grid = new Map();
  for (const u of alive) {
    const k = ((u.x / CELL) | 0) + ((u.y / CELL) | 0) * 1000;
    let c = grid.get(k); if (!c) grid.set(k, (c = [])); c.push(u);
  }
  for (const u of alive) {
    const cx = (u.x / CELL) | 0, cy = (u.y / CELL) | 0, ru = UNITS[u.type].r;
    for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gy = cy - 1; gy <= cy + 1; gy++) {
      const c = grid.get(gx + gy * 1000); if (!c) continue;
      for (const v of c) {
        if (v.id <= u.id) continue;
        const rv = UNITS[v.type].r, min = ru + rv + 1;
        let dx = v.x - u.x, dy = v.y - u.y, d = Math.hypot(dx, dy);
        if (d >= min) continue;
        if (d < 0.01) { dx = ((u.id * 7) % 5) - 2 || 1; dy = ((v.id * 3) % 5) - 2; d = Math.hypot(dx, dy); }
        const o = (min - d) * 0.5, wu = (rv * rv) / (ru * ru + rv * rv);
        u.x -= (dx / d) * o * wu; u.y -= (dy / d) * o * wu;
        v.x += (dx / d) * o * (1 - wu); v.y += (dy / d) * o * (1 - wu);
      }
    }
  }
}

function updateProj(b, dt, alive) {
  for (const p of b.proj) {
    p.t += dt;
    if (p.t < p.dur) continue;
    p.done = true;
    if (p.kind === 'arrow') {
      if (p.hitObs) {
        damageWall(b, p.hitObs, p.dmg * WALL_MUL.arrow, p.x1, p.y1);
        b.events.push({ k: 'miss', x: p.x1, y: p.y1 });
        continue;
      }
      let best = null, bd = Infinity;
      for (const e of alive) {
        if (e.team === p.team || !e.alive) continue;
        const d = Math.hypot(e.x - p.x1, e.y - p.y1) - UNITS[e.type].r - (e.id === p.targetId ? 6 : 0);
        if (d < 8 && d < bd) { bd = d; best = e; }
      }
      if (best && best.zone.forest && b.rng() < ZONE.forest.missVsInside) best = null; // lost in the trees
      if (best) { damage(b, best, p.dmg, p.srcType, p.team, 'arrow'); b.events.push({ k: 'thunk', x: best.x, y: best.y }); }
      else b.events.push({ k: 'miss', x: p.x1, y: p.y1 });
    } else {
      const kind = p.kind === 'boulder' ? 'boulder' : 'bomb';
      for (const e of alive) {
        if (e.team === p.team || !e.alive) continue;
        const d = Math.hypot(e.x - p.x1, e.y - p.y1);
        if (d <= p.splash + UNITS[e.type].r) {
          damage(b, e, p.dmg * (1 - 0.5 * Math.min(1, d / p.splash)), p.srcType, p.team, kind);
          knock(e, p.x1, p.y1, kind === 'boulder' ? 170 : 120);
        }
      }
      for (const o of b.obs) if (breakable(o) && o.team !== p.team && surfDist(o, p.x1, p.y1) <= p.splash * 0.6) damageWall(b, o, p.dmg * WALL_MUL[kind]);
      b.events.push({ k: 'boom', x: p.x1, y: p.y1, r: p.splash, kind });
    }
  }
  b.proj = b.proj.filter((p) => !p.done);
}

export function step(b, dt) {
  if (b.over) return;
  b.t += dt;
  const alive = b.units.filter((u) => u.alive);
  for (const u of alive) { u.px = u.x; u.py = u.y; u.zone = zonesAt(b.map, u.x, u.y); }
  for (const u of alive) {
    u.x += u.kx * dt; u.y += u.ky * dt;
    const f = Math.pow(0.004, dt); u.kx *= f; u.ky *= f;
    think(b, u, dt, alive);
  }
  separate(alive);
  for (const u of alive) {
    const S = UNITS[u.type], r = S.r;
    u.blockedBy = null;
    for (const o of b.obs) if (blocksMove(o, u) && pushOut(o, u, r)) u.blockedBy = o;
    u.x = Math.max(r, Math.min(WORLD.w - r, u.x));
    u.y = Math.max(r + 10, Math.min(WORLD.h - r, u.y));
    // stuck against an enemy wall? melee troops start smashing it
    const moved = Math.hypot(u.x - u.px, u.y - u.py);
    if (u.intent > 0 && moved < u.intent * 0.35) u.stuckT += dt; else u.stuckT = Math.max(0, u.stuckT - dt);
    if (S.melee && !u.wallT) {
      const w = u.blockedBy && breakable(u.blockedBy) ? u.blockedBy
        : u.avoid && breakable(u.avoid.o) && u.avoid.o.team !== u.team && surfDist(u.avoid.o, u.x, u.y) < r + S.range + 8 ? u.avoid.o : null;
      if (w && u.stuckT > (S.wreck ? 0.15 : w === u.blockedBy ? 0.5 : 1.1)) u.wallT = w;
    }
    u.vx = (u.x - u.px) / dt; u.vy = (u.y - u.py) / dt;
    if (u.moving) u.walk += dt * (6 + S.speed / 12);
  }
  updateProj(b, dt, alive);
  for (const u of b.units) if (!u.alive) u.deadT += dt;
  for (const o of b.obs) if (o.hitT !== undefined) o.hitT += dt;

  const count = [0, 0], fighters = [0, 0];
  for (const u of b.units) if (u.alive) { count[u.team]++; if (!UNITS[u.type].healer) fighters[u.team]++; }
  if (count[0] === 0 || count[1] === 0 || (fighters[0] === 0 && fighters[1] === 0)) {
    b.over = true;
    b.winner = count[0] && !count[1] ? 0 : count[1] && !count[0] ? 1 : -1;
    b.reason = 'annihilation';
  } else if (b.t >= b.timeLimit) {
    const v0 = teamValue(b.units, 0), v1 = teamValue(b.units, 1);
    b.over = true;
    b.winner = Math.abs(v0 - v1) < 0.5 ? -1 : v0 > v1 ? 0 : 1;
    b.reason = 'time';
  }
}

// Run a whole battle with no rendering (for fast tournaments / server-side use).
export function runHeadless(placements, opts = {}) {
  const b = createBattle(placements, opts);
  while (!b.over) { step(b, 1 / 60); b.events.length = 0; }
  return b;
}
