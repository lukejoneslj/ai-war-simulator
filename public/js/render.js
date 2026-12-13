// Polished Option A (Faithful Pawn+) animated sprite renderer + projectiles + effects + terrain.
// Plays 9-frame Nano Banana action/gallop strips synced cleanly to sim.js combat & movement timing.
import { UNITS, FORTS, WORLD, MID } from './units.js';

const INK = '#1c1c22';
export const ART_SCALE = 1.4; // preserved export for compatibility
const TAU = Math.PI * 2;
const FRAMES = 9;

// Per-unit animated strip geometry (from public/assets/anim/manifest.json) + combat sync timing.
// size: world-space square cell draw size; ax, ay: normalized foot/body pivot inside each frame cell.
const UNIT_SPEC = {
  recruit:     { size: 46, ax: 0.417, ay: 0.919, shadowRx: 12.5, hpOff: 37 },
  spear:       { size: 56, ax: 0.385, ay: 0.922, shadowRx: 13.0, hpOff: 39 },
  shield:      { size: 48, ax: 0.408, ay: 0.912, shadowRx: 15.0, hpOff: 43 },
  knight:      { size: 76, ax: 0.457, ay: 0.901, shadowRx: 22.5, hpOff: 56 },
  giant:       { size: 98, ax: 0.358, ay: 0.915, shadowRx: 25.5, hpOff: 74 },
  archer:      { size: 48, ax: 0.392, ay: 0.922, shadowRx: 12.5, hpOff: 38 },
  horsearcher: { size: 74, ax: 0.496, ay: 0.909, shadowRx: 21.5, hpOff: 54 },
  grenadier:   { size: 54, ax: 0.466, ay: 0.919, shadowRx: 13.0, hpOff: 46 },
  sniper:      { size: 56, ax: 0.228, ay: 0.922, shadowRx: 12.5, hpOff: 38 },
  catapult:    { size: 78, ax: 0.478, ay: 0.927, shadowRx: 26.0, hpOff: 56 },
  medic:       { size: 48, ax: 0.423, ay: 0.915, shadowRx: 13.0, hpOff: 39 },
};

const CAVALRY = new Set(['knight', 'horsearcher']);

// ---------------- Asset registry & preloader ----------------
const IMG = new Map();        // key -> HTMLImageElement
const ANIM_IMG = new Map();   // key -> HTMLImageElement (9-frame horizontal strip)
const FLASH_IMG = new Map();  // key -> white silhouette offscreen canvas (hit flash)
const DEAD_IMG = new Map();   // key -> desaturated muted canvas (fallen units)

const ASSET_MANIFEST = [];
for (const type of Object.keys(UNIT_SPEC)) {
  // Static Option A Pawn+ PNGs (used for crisp tightly-cropped palette & roster icons)
  ASSET_MANIFEST.push([`icon_${type}_0`, `assets/units/${type}_red.png?v=pawn1`, false, false]);
  ASSET_MANIFEST.push([`icon_${type}_1`, `assets/units/${type}_blue.png?v=pawn1`, false, false]);
  // 9-frame animated strips (used on the live battlefield & setup canvas)
  ASSET_MANIFEST.push([`anim_${type}_0`, `assets/anim/${type}_red_strip.png?v=anim1`, true, true]);
  ASSET_MANIFEST.push([`anim_${type}_1`, `assets/anim/${type}_blue_strip.png?v=anim1`, true, true]);
}
for (const [k, p, flash] of [
  ['wall_0', 'assets/terrain/wall_red.png', true],
  ['wall_1', 'assets/terrain/wall_blue.png', true],
  ['ruin_v', 'assets/terrain/ruin_v.png', true],
  ['ruin_h', 'assets/terrain/ruin_h.png', true],
  ['rubble', 'assets/terrain/rubble.png', false],
  ['rock_1', 'assets/terrain/rock_1.png', false],
  ['rock_2', 'assets/terrain/rock_2.png', false],
  ['rock_3', 'assets/terrain/rock_3.png', false],
  ['tree_1_trunk', 'assets/terrain/tree_1_trunk.png', false],
  ['tree_1_canopy', 'assets/terrain/tree_1_canopy.png', false],
  ['tree_2_trunk', 'assets/terrain/tree_2_trunk.png', false],
  ['tree_2_canopy', 'assets/terrain/tree_2_canopy.png', false],
  ['tree_3_trunk', 'assets/terrain/tree_3_trunk.png', false],
  ['tree_3_canopy', 'assets/terrain/tree_3_canopy.png', false],
  ['forest_floor', 'assets/terrain/forest_floor.png', false],
  ['hill_1', 'assets/terrain/hill_1.png', false],
  ['hill_2', 'assets/terrain/hill_2.png', false],
  ['mud_1', 'assets/terrain/mud_1.png', false],
  ['mud_2', 'assets/terrain/mud_2.png', false],
  ['proj_arrow_0', 'assets/fx/proj_arrow_red.png', false],
  ['proj_arrow_1', 'assets/fx/proj_arrow_blue.png', false],
  ['proj_bomb', 'assets/fx/proj_bomb.png', false],
  ['proj_boulder', 'assets/fx/proj_boulder.png', false],
  ['fx_crater', 'assets/fx/fx_crater.png', false],
  ['fx_scorch', 'assets/fx/fx_scorch.png', false],
  ['fx_ghost', 'assets/fx/fx_ghost.png', false],
]) {
  ASSET_MANIFEST.push([k, p, flash, false]);
}

function makeWhiteSilhouette(img) {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth || img.width;
  c.height = img.naturalHeight || img.height;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, c.width, c.height);
  return c;
}

function makeDesaturatedFrame0(stripImg) {
  const fh = stripImg.naturalHeight || stripImg.height;
  const c = document.createElement('canvas');
  c.width = fh;
  c.height = fh;
  const g = c.getContext('2d');
  g.filter = 'grayscale(0.88) brightness(1.06) contrast(0.92)';
  g.drawImage(stripImg, 0, 0, fh, fh, 0, 0, fh, fh);
  return c;
}

let preloadPromise = null;
export function preloadAssets() {
  if (preloadPromise) return preloadPromise;
  preloadPromise = Promise.all(
    ASSET_MANIFEST.map(([key, src, needAux, isStrip]) => new Promise((resolve) => {
      const im = new Image();
      im.decoding = 'async';
      im.onload = () => {
        if (isStrip) ANIM_IMG.set(key, im);
        else IMG.set(key, im);
        if (needAux) {
          FLASH_IMG.set(key, makeWhiteSilhouette(im));
          if (isStrip) DEAD_IMG.set(key, makeDesaturatedFrame0(im));
        }
        resolve();
      };
      im.onerror = () => resolve();
      im.src = src;
    })),
  );
  return preloadPromise;
}

// ---------------- Frame selection synced to sim.js ----------------
function seqFrame(seq, t, dur) {
  const idx = Math.min(seq.length - 1, Math.max(0, Math.floor((t / dur) * seq.length)));
  return seq[idx];
}

// Returns { frame: 0..8, activeAnim: boolean }
// activeAnim = true suppresses redundant procedural bounce/tilt when the hand-drawn frames already animate motion.
function pickAnimFrame(type, o) {
  if (o.alive === false || o.ghost || o.atkT === undefined) {
    return { frame: 0, activeAnim: false };
  }
  const atkT = o.atkT;
  const cd = o.cd ?? 9;
  const moving = !!o.moving;
  const walk = o.walk || 0;

  // Medic: continuous cheerful healing pulse while healing an ally (sim.js resets atkT = 0 during heal)
  if (type === 'medic') {
    if (atkT < 0.35) {
      const f = Math.floor(((o.idle || 0) * 11) % FRAMES);
      return { frame: f, activeAnim: true };
    }
    return { frame: 0, activeAnim: false };
  }

  // Cavalry: horses have full 9-frame gallop strides baked into their strips!
  if (type === 'knight') {
    if (atkT < 0.50) {
      return { frame: seqFrame([3, 4, 5, 6, 7, 8], atkT, 0.50), activeAnim: true };
    }
    if (moving) {
      const stride = [0, 1, 2, 6, 7, 8];
      return { frame: stride[Math.floor(walk * 1.4) % stride.length], activeAnim: true };
    }
    return { frame: 0, activeAnim: false };
  }

  if (type === 'horsearcher') {
    if (atkT < 0.54) {
      return { frame: seqFrame([4, 5, 6, 7, 8], atkT, 0.54), activeAnim: true };
    }
    if (cd < 0.38 && cd > 0) {
      return { frame: seqFrame([1, 2, 3], 0.38 - cd, 0.38), activeAnim: true };
    }
    if (moving) {
      const stride = [0, 1, 2, 6, 7, 8];
      return { frame: stride[Math.floor(walk * 1.45) % stride.length], activeAnim: true };
    }
    return { frame: 0, activeAnim: false };
  }

  // Ranged & Siege: anticipation wind-up right before shot (cd -> 0), then impact/release & reload on atkT!
  if (type === 'archer') {
    if (atkT < 0.56) return { frame: seqFrame([5, 6, 7, 8], atkT, 0.56), activeAnim: true };
    if (!moving && cd < 0.42 && cd > 0) return { frame: seqFrame([1, 2, 3, 4], 0.42 - cd, 0.42), activeAnim: true };
    return { frame: 0, activeAnim: false };
  }

  if (type === 'grenadier') {
    if (atkT < 0.72) return { frame: seqFrame([4, 5, 6, 7, 8], atkT, 0.72), activeAnim: true };
    if (!moving && cd < 0.55 && cd > 0) return { frame: seqFrame([1, 2, 3], 0.55 - cd, 0.55), activeAnim: true };
    return { frame: 0, activeAnim: false };
  }

  if (type === 'sniper') {
    if (atkT < 1.05) return { frame: seqFrame([3, 4, 5, 6, 7, 8], atkT, 1.05), activeAnim: true };
    if (!moving && cd < 0.75 && cd > 0) return { frame: seqFrame([1, 2], 0.75 - cd, 0.75), activeAnim: true };
    return { frame: 0, activeAnim: false };
  }

  if (type === 'catapult') {
    if (atkT < 1.35) return { frame: seqFrame([4, 5, 6, 7, 8], atkT, 1.35), activeAnim: true };
    if (!moving && cd < 0.85 && cd > 0) return { frame: seqFrame([1, 2, 3], 0.85 - cd, 0.85), activeAnim: true };
    return { frame: 0, activeAnim: false };
  }

  // Melee units: snappy full attack sequence (wind-up -> slash/bash/thrust/smash -> recover)
  if (type === 'giant') {
    if (atkT < 0.88) return { frame: seqFrame([2, 3, 4, 5, 6, 7, 8], atkT, 0.88), activeAnim: true };
    if (!moving && cd < 0.35 && cd > 0) return { frame: 1, activeAnim: true };
    return { frame: 0, activeAnim: false };
  }

  // Recruit, Spearman, Shieldbearer
  if (atkT < 0.50) {
    return { frame: seqFrame([2, 3, 4, 5, 6, 7, 8], atkT, 0.50), activeAnim: true };
  }
  if (!moving && cd < 0.16 && cd > 0) {
    return { frame: 1, activeAnim: true };
  }
  return { frame: 0, activeAnim: false };
}

export function getAsset(key) { return IMG.get(key); }
export function getUnitSpec(type) { return UNIT_SPEC[type]; }

// Reusable 2.5D billboard renderer (used by cam3d.js so 3D shares exact 9-frame animations & hit flashes)
export function drawUnitBillboard(ctx, type, team, o, sx, sy, pScale, screenFace) {
  const S = UNITS[type];
  const sp = UNIT_SPEC[type];
  const key = `anim_${type}_${team}`;
  const strip = ANIM_IMG.get(key);
  if (!strip || !sp) return;

  const alive = o.alive !== false;
  const moving = alive && !!o.moving;
  const walk = o.walk || 0;
  const idle = o.idle || 0;
  const hitT = o.hitT ?? 9;
  const hitFlash = alive && hitT < 0.045;
  const { frame, activeAnim } = pickAnimFrame(type, o);
  const sz = sp.size * pScale;
  const sw = strip.naturalHeight;

  let bob = 0, tilt = 0, scaleX = 1, scaleY = 1;
  if (alive && !activeAnim) {
    if (moving) {
      if (type === 'catapult') {
        bob = -Math.abs(Math.sin(walk * 2.1)) * 1.1 * pScale;
        tilt = Math.sin(walk * 2.1) * 0.025;
      } else if (type === 'giant') {
        const g = Math.sin(walk * 0.9);
        bob = -Math.abs(g) * 2.6 * pScale;
        tilt = g * 0.06;
        scaleY = 1 + Math.abs(g) * 0.03; scaleX = 1 / scaleY;
      } else {
        const g = Math.sin(walk * 1.15);
        bob = -Math.abs(g) * 2.8 * pScale;
        tilt = g * 0.075;
        scaleY = 1 + Math.abs(g) * 0.045; scaleX = 1 / scaleY;
      }
    } else {
      const br = Math.sin(idle * 3.0);
      scaleY = 1 + br * 0.02; scaleX = 1 - br * 0.014;
    }
  } else if (alive && CAVALRY.has(type) && moving) {
    bob = -Math.abs(Math.sin(walk * 1.4)) * 1.8 * pScale;
  }

  ctx.save();
  ctx.translate(sx, sy);
  if (o.ghost) ctx.globalAlpha = 0.48;

  // Ground contact shadow projected onto turf
  if (alive) {
    const shScale = Math.max(0.75, 1 + (bob / Math.max(1, pScale)) * 0.03);
    ctx.fillStyle = 'rgba(20, 34, 16, 0.24)';
    ctx.beginPath();
    ctx.ellipse(0, 0, sp.shadowRx * pScale * shScale, sp.shadowRx * 0.26 * pScale * shScale, 0, 0, TAU);
    ctx.fill();
  }

  if (!alive) {
    const fall = Math.min(1, (o.deadT || 0) / 0.25);
    ctx.globalAlpha = Math.max(0.22, 1 - (o.deadT || 0) / 1.6);
    ctx.rotate((o.deathDir || 1) * fall * (Math.PI / 2));
  }

  ctx.scale(screenFace || 1, 1);
  ctx.translate(0, bob);
  if (tilt) ctx.rotate(tilt);
  ctx.scale(scaleX, scaleY);

  const drawX = -sz * sp.ax;
  const drawY = -sz * sp.ay;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (!alive) {
    const deadImg = DEAD_IMG.get(key);
    if (deadImg) ctx.drawImage(deadImg, drawX, drawY, sz, sz);
    else ctx.drawImage(strip, 0, 0, sw, sw, drawX, drawY, sz, sz);
  } else {
    ctx.drawImage(strip, frame * sw, 0, sw, sw, drawX, drawY, sz, sz);
    if (hitFlash) {
      const fl = FLASH_IMG.get(key);
      if (fl) {
        ctx.save();
        ctx.globalAlpha *= 0.34 * (1 - hitT / 0.045);
        ctx.drawImage(fl, frame * sw, 0, sw, sw, drawX, drawY, sz, sz);
        ctx.restore();
      }
    }
  }
  ctx.restore();

  // HP bar floating cleanly over damaged units
  if (alive && o.hp < o.maxHp) {
    const w = Math.max(16, S.r * 2 * pScale);
    const f = Math.max(0, o.hp / o.maxHp);
    const h = Math.max(2.5, 3 * pScale);
    const y = sy - sp.hpOff * pScale - 5;
    ctx.fillStyle = 'rgba(28, 28, 34, 0.36)';
    ctx.beginPath();
    ctx.roundRect(sx - w / 2 - 1, y - 1, w + 2, h + 2, 2);
    ctx.fill();
    ctx.fillStyle = f > 0.5 ? '#46c46a' : f > 0.25 ? '#f2b33d' : '#ef4b4b';
    ctx.fillRect(sx - w / 2, y, w * f, h);
  }
}

// ---------------- Units ----------------
export function drawUnit(ctx, type, team, o) {
  if (type === 'wall') {
    drawWall(ctx, { x: o.x, y: o.y, hw: FORTS.wall.w / 2, hh: FORTS.wall.h / 2, team, hp: 1, maxHp: 1, alive: true, kind: 'wall' }, o.ghost);
    return;
  }
  const S = UNITS[type];
  const sp = UNIT_SPEC[type];
  const key = `anim_${type}_${team}`;
  const strip = ANIM_IMG.get(key);
  if (!strip || !sp) return;

  const alive = o.alive !== false;
  const moving = alive && !!o.moving;
  const walk = o.walk || 0;
  const idle = o.idle || 0;
  const hitT = o.hitT ?? 9;
  const hitFlash = alive && hitT < 0.045;

  const { frame, activeAnim } = pickAnimFrame(type, o);
  const footY = S.r * 0.95;
  const sz = sp.size;
  const sw = strip.naturalHeight; // each frame cell is sw x sw square

  // Light procedural polish (walk hop & idle breathing) ONLY when not already playing a full-body sprite animation
  let bob = 0;
  let tilt = 0;
  let sx = 1;
  let sy = 1;

  if (alive && !activeAnim) {
    if (moving) {
      if (type === 'catapult') {
        bob = -Math.abs(Math.sin(walk * 2.1)) * 1.1;
        tilt = Math.sin(walk * 2.1) * 0.025;
      } else if (type === 'giant') {
        const g = Math.sin(walk * 0.9);
        bob = -Math.abs(g) * 2.6;
        tilt = g * 0.06;
        sy = 1 + Math.abs(g) * 0.03;
        sx = 1 / sy;
      } else {
        const g = Math.sin(walk * 1.15);
        bob = -Math.abs(g) * 2.8;
        tilt = g * 0.075;
        sy = 1 + Math.abs(g) * 0.045;
        sx = 1 / sy;
      }
    } else if (!o.iconMode) {
      const br = Math.sin(idle * 3.0);
      sy = 1 + br * 0.02;
      sx = 1 - br * 0.014;
    }
  } else if (alive && CAVALRY.has(type) && moving) {
    // Subtle extra gallop glide lift for cavalry so horse movement feels extra buoyant
    bob = -Math.abs(Math.sin(walk * 1.4)) * 1.6;
  }

  ctx.save();
  ctx.translate(o.x, o.y);
  if (o.ghost) ctx.globalAlpha = 0.48;

  // Ground contact shadow
  if (alive && !o.iconMode) {
    const shScale = Math.max(0.76, 1 + bob * 0.035);
    ctx.fillStyle = 'rgba(28, 28, 34, 0.16)';
    ctx.beginPath();
    ctx.ellipse(0, footY + 1, sp.shadowRx * shScale, sp.shadowRx * 0.30 * shScale, 0, 0, TAU);
    ctx.fill();
  }

  // Transform around grounded foot pivot
  ctx.translate(0, footY);
  if (!alive) {
    const fall = Math.min(1, (o.deadT || 0) / 0.25);
    ctx.globalAlpha = Math.max(0.22, 1 - (o.deadT || 0) / 1.6);
    ctx.rotate((o.deathDir || 1) * fall * (Math.PI / 2));
  }

  const face = o.face || 1;
  ctx.scale(face, 1);
  ctx.translate(0, bob);
  if (tilt) ctx.rotate(tilt);
  ctx.scale(sx, sy);

  const drawX = -sz * sp.ax;
  const drawY = -sz * sp.ay;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (!alive) {
    const deadImg = DEAD_IMG.get(key);
    if (deadImg) ctx.drawImage(deadImg, drawX, drawY, sz, sz);
    else ctx.drawImage(strip, 0, 0, sw, sw, drawX, drawY, sz, sz);
  } else {
    ctx.drawImage(strip, frame * sw, 0, sw, sw, drawX, drawY, sz, sz);
    // Subtle brief hit-brighten tint (never jarring solid white strobe)
    if (hitFlash) {
      const fl = FLASH_IMG.get(key);
      if (fl) {
        const fade = 1 - hitT / 0.045;
        ctx.save();
        ctx.globalAlpha *= 0.34 * fade;
        ctx.drawImage(fl, frame * sw, 0, sw, sw, drawX, drawY, sz, sz);
        ctx.restore();
      }
    }
  }

  ctx.restore();

  // HP bar
  if (alive && !o.iconMode && o.hp < o.maxHp) {
    const w = Math.max(18, S.r * 2);
    const f = Math.max(0, o.hp / o.maxHp);
    const y = o.y + footY - sp.hpOff - 5;
    ctx.fillStyle = 'rgba(28, 28, 34, 0.32)';
    ctx.beginPath();
    ctx.roundRect(o.x - w / 2 - 1, y - 1, w + 2, 5, 2);
    ctx.fill();
    ctx.fillStyle = f > 0.5 ? '#46c46a' : f > 0.25 ? '#f2b33d' : '#ef4b4b';
    ctx.fillRect(o.x - w / 2, y, w * f, 3);
  }
}

// ---------------- Projectiles ----------------
export function drawProjectile(ctx, p) {
  const f = Math.min(1, p.t / p.dur);
  const pos = (q) => [p.x0 + (p.x1 - p.x0) * q, p.y0 + (p.y1 - p.y0) * q - Math.sin(Math.PI * q) * p.arc];
  const [x, y] = pos(f);
  const gx = p.x0 + (p.x1 - p.x0) * f;
  const gy = p.y0 + (p.y1 - p.y0) * f + 6;

  // Ground shadow scales with projectile height
  const hFactor = Math.max(0.5, 1 - (Math.sin(Math.PI * f) * p.arc) / 140);
  const shR = p.kind === 'boulder' ? 7 : p.kind === 'bomb' ? 4.5 : 3.5;
  ctx.fillStyle = 'rgba(28, 28, 34, 0.13)';
  ctx.beginPath();
  ctx.ellipse(gx, gy, shR * hFactor, shR * 0.42 * hFactor, 0, 0, TAU);
  ctx.fill();

  if (p.kind === 'arrow') {
    const [x2, y2] = pos(Math.min(1, f + 0.02));
    const ang = Math.atan2(y2 - y, x2 - x);
    const img = IMG.get(`proj_arrow_${p.team}`);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ang);
    if (img) {
      ctx.drawImage(img, -14, -5.5, 25, 10);
    } else {
      ctx.strokeStyle = INK; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(-9, 0); ctx.lineTo(4, 0); ctx.stroke();
    }
    ctx.restore();
  } else if (p.kind === 'boulder') {
    const img = IMG.get('proj_boulder');
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.t * 5.2);
    if (img) ctx.drawImage(img, -9.5, -9.5, 19, 19);
    ctx.restore();
  } else {
    const img = IMG.get('proj_bomb');
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.t * 9.5);
    if (img) ctx.drawImage(img, -8.5, -8.5, 17, 17);
    ctx.restore();
  }
}

// ---------------- Effects ----------------
export class Fx {
  constructor() { this.list = []; this.ground = []; this.shake = 0; }
  clear() { this.list = []; this.ground = []; this.shake = 0; }
  push(o) { this.list.push({ t: 0, ...o }); }
  add(ev) {
    const R = Math.random;
    switch (ev.k) {
      case 'hit':
        for (let i = 0; i < 4; i++) this.push({ kind: 'spark', x: ev.x, y: ev.y, a: R() * TAU, life: 0.19 });
        break;
      case 'thunk':
        for (let i = 0; i < 2; i++) this.push({ kind: 'spark', x: ev.x, y: ev.y - 4, a: R() * TAU, life: 0.15 });
        break;
      case 'miss':
        this.ground.push({ kind: 'stuck', x: ev.x, y: ev.y, a: -0.5 - R() * 0.6, life: 4, t: 0 });
        break;
      case 'charge':
      case 'smash':
        for (let i = 0; i < 8; i++) this.push({ kind: 'dust', x: ev.x, y: ev.y + 6, vx: (R() - 0.5) * 85, vy: -R() * 42, r: 3 + R() * 3.5, life: 0.5 + R() * 0.3 });
        this.shake = Math.max(this.shake, ev.k === 'smash' ? 3 : 2);
        break;
      case 'wallhit':
        for (let i = 0; i < 4; i++) this.push({ kind: 'chip', x: ev.x, y: ev.y, vx: (R() - 0.5) * 95, vy: -30 - R() * 55, r: 1.8 + R() * 1.6, life: 0.42 });
        break;
      case 'wallbreak':
        for (let i = 0; i < 14; i++) this.push({ kind: 'dust', x: ev.x + (R() - 0.5) * 16, y: ev.y + (R() - 0.5) * 50, vx: (R() - 0.5) * 70, vy: -R() * 40, r: 4 + R() * 4.5, life: 0.8 + R() * 0.4 });
        for (let i = 0; i < 9; i++) this.push({ kind: 'chip', x: ev.x, y: ev.y + (R() - 0.5) * 40, vx: (R() - 0.5) * 160, vy: -40 - R() * 80, r: 2.2 + R() * 2.2, life: 0.62 });
        this.shake = Math.max(this.shake, 4);
        break;
      case 'boom':
        if (ev.kind === 'boulder') {
          for (let i = 0; i < 12; i++) this.push({ kind: 'dust', x: ev.x + (R() - 0.5) * 30, y: ev.y + (R() - 0.5) * 16, vx: (R() - 0.5) * 120, vy: -R() * 50, r: 4 + R() * 5, life: 0.7 + R() * 0.4 });
          for (let i = 0; i < 7; i++) this.push({ kind: 'chip', x: ev.x, y: ev.y, vx: (R() - 0.5) * 180, vy: -50 - R() * 90, r: 2.2 + R() * 2.5, life: 0.6 });
          this.push({ kind: 'ring', x: ev.x, y: ev.y, r: ev.r, life: 0.35 });
          this.ground.push({ kind: 'crater', x: ev.x, y: ev.y, r: ev.r * 0.55, life: 30, t: 0 });
          this.shake = Math.max(this.shake, 7);
          break;
        }
        this.push({ kind: 'flash', x: ev.x, y: ev.y, r: ev.r, life: 0.24 });
        this.push({ kind: 'ring', x: ev.x, y: ev.y, r: ev.r, life: 0.32 });
        for (let i = 0; i < 9; i++) this.push({ kind: 'smoke', x: ev.x + (R() - 0.5) * 20, y: ev.y + (R() - 0.5) * 14, vx: (R() - 0.5) * 50, vy: -20 - R() * 32, r: 5 + R() * 6, life: 0.7 + R() * 0.5 });
        this.ground.push({ kind: 'scorch', x: ev.x, y: ev.y, r: ev.r * 0.75, life: 25, t: 0 });
        this.shake = Math.max(this.shake, 6);
        break;
      case 'shot':
        this.push({ kind: 'tracer', x: ev.x, y: ev.y, x2: ev.x2, y2: ev.y2, life: 0.13 });
        break;
      case 'die':
        for (let i = 0; i < 5; i++) this.push({ kind: 'dust', x: ev.x, y: ev.y + 4, vx: (R() - 0.5) * 50, vy: -R() * 30, r: 2.5 + R() * 2.5, life: 0.45 });
        this.push({ kind: 'ghost', x: ev.x, y: ev.y - 10, life: 1.15, dir: R() < 0.5 ? -1 : 1 });
        break;
      case 'heal':
        this.push({ kind: 'plus', x: ev.x + (R() - 0.5) * 10, y: ev.y - 6, life: 0.75 });
        break;
    }
  }
  update(dt) {
    for (const f of this.list) {
      f.t += dt;
      if (f.vx !== undefined) { f.x += f.vx * dt; f.y += f.vy * dt; f.vx *= 0.92; f.vy *= 0.92; }
    }
    this.list = this.list.filter((f) => f.t < f.life);
    for (const g of this.ground) g.t += dt;
    this.ground = this.ground.filter((g) => g.t < g.life);
    this.shake *= Math.pow(0.001, dt);
  }
  drawGround(ctx) {
    for (const g of this.ground) {
      const fade = Math.min(1, (g.life - g.t) / 2);
      if (g.kind === 'crater') {
        const img = IMG.get('fx_crater');
        ctx.save();
        ctx.globalAlpha = fade * 0.85;
        if (img) ctx.drawImage(img, g.x - g.r * 1.15, g.y - g.r * 0.72, g.r * 2.3, g.r * 1.44);
        ctx.restore();
      } else if (g.kind === 'scorch') {
        const img = IMG.get('fx_scorch');
        ctx.save();
        ctx.globalAlpha = fade * 0.72;
        if (img) ctx.drawImage(img, g.x - g.r * 1.1, g.y - g.r * 0.68, g.r * 2.2, g.r * 1.36);
        ctx.restore();
      } else if (g.kind === 'stuck') {
        ctx.save();
        ctx.globalAlpha = fade * 0.82;
        ctx.translate(g.x, g.y);
        ctx.rotate(g.a);
        ctx.strokeStyle = INK; ctx.lineWidth = 1.6; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-9, 0); ctx.stroke();
        ctx.strokeStyle = '#c99b62'; ctx.lineWidth = 0.9;
        ctx.beginPath(); ctx.moveTo(-1, 0); ctx.lineTo(-8, 0); ctx.stroke();
        ctx.restore();
      }
    }
  }
  draw(ctx) {
    for (const f of this.list) {
      const q = f.t / f.life;
      ctx.save();
      switch (f.kind) {
        case 'spark': {
          ctx.strokeStyle = INK; ctx.lineWidth = 2.4; ctx.lineCap = 'round';
          const d0 = 3 + q * 6, d1 = 7 + q * 9;
          ctx.beginPath();
          ctx.moveTo(f.x + Math.cos(f.a) * d0, f.y + Math.sin(f.a) * d0);
          ctx.lineTo(f.x + Math.cos(f.a) * d1, f.y + Math.sin(f.a) * d1);
          ctx.stroke();
          ctx.strokeStyle = '#ffdf6b'; ctx.lineWidth = 1.2;
          ctx.stroke();
          break;
        }
        case 'dust':
          ctx.globalAlpha = (1 - q) * 0.85;
          ctx.fillStyle = '#ddd5c7';
          ctx.beginPath(); ctx.arc(f.x, f.y, f.r * (1 + q * 0.9), 0, TAU); ctx.fill();
          break;
        case 'smoke':
          ctx.globalAlpha = (1 - q) * 0.82;
          ctx.fillStyle = '#9b9ba6'; ctx.strokeStyle = INK; ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.arc(f.x, f.y, f.r * (1 + q * 0.8), 0, TAU); ctx.fill(); ctx.stroke();
          break;
        case 'flash': {
          const R = f.r * (0.48 + q * 0.52);
          ctx.fillStyle = q < 0.35 ? '#fff7b0' : '#ff9f33';
          ctx.strokeStyle = INK; ctx.lineWidth = 2;
          ctx.beginPath();
          for (let i = 0; i < 14; i++) {
            const ang = (i / 14) * TAU;
            const rad = i % 2 === 0 ? R : R * 0.72;
            i ? ctx.lineTo(f.x + Math.cos(ang) * rad, f.y + Math.sin(ang) * rad)
              : ctx.moveTo(f.x + Math.cos(ang) * rad, f.y + Math.sin(ang) * rad);
          }
          ctx.closePath(); ctx.fill(); ctx.stroke();
          ctx.fillStyle = '#fff9c4';
          ctx.beginPath(); ctx.arc(f.x, f.y, R * 0.45, 0, TAU); ctx.fill();
          break;
        }
        case 'ring':
          ctx.globalAlpha = (1 - q) * 0.85;
          ctx.strokeStyle = INK; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.ellipse(f.x, f.y, f.r * (0.6 + q * 0.8), f.r * (0.3 + q * 0.4), 0, 0, TAU); ctx.stroke();
          break;
        case 'tracer':
          ctx.globalAlpha = 1 - q;
          ctx.strokeStyle = INK; ctx.lineWidth = 3.2; ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(f.x, f.y); ctx.lineTo(f.x2, f.y2); ctx.stroke();
          ctx.strokeStyle = '#ffdf4d'; ctx.lineWidth = 1.8;
          ctx.stroke();
          break;
        case 'ghost': {
          ctx.globalAlpha = (1 - q) * 0.9;
          const gx = f.x + Math.sin(q * 8) * 3.5 * f.dir;
          const gy = f.y - q * 34;
          const img = IMG.get('fx_ghost');
          if (img) ctx.drawImage(img, gx - 9, gy - 10, 18, 21);
          break;
        }
        case 'chip':
          ctx.globalAlpha = 1 - q;
          ctx.fillStyle = '#cbc3b5'; ctx.strokeStyle = INK; ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(f.x - f.r, f.y - f.r + q * q * 40, f.r * 2, f.r * 1.8, 1);
          ctx.fill(); ctx.stroke();
          break;
        case 'plus': {
          ctx.globalAlpha = 1 - q;
          const py = f.y - q * 18;
          ctx.fillStyle = '#3cb371'; ctx.strokeStyle = INK; ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(f.x - 1.6, py - 4.5); ctx.lineTo(f.x + 1.6, py - 4.5);
          ctx.lineTo(f.x + 1.6, py - 1.6); ctx.lineTo(f.x + 4.5, py - 1.6);
          ctx.lineTo(f.x + 4.5, py + 1.6); ctx.lineTo(f.x + 1.6, py + 1.6);
          ctx.lineTo(f.x + 1.6, py + 4.5); ctx.lineTo(f.x - 1.6, py + 4.5);
          ctx.lineTo(f.x - 1.6, py + 1.6); ctx.lineTo(f.x - 4.5, py + 1.6);
          ctx.lineTo(f.x - 4.5, py - 1.6); ctx.lineTo(f.x - 1.6, py - 1.6);
          ctx.closePath();
          ctx.fill(); ctx.stroke();
          break;
        }
      }
      ctx.restore();
    }
  }
}

// Render a unit into a crisp auto-cropped icon canvas (palette buttons, roster chips).
const iconCache = new Map();
export function unitIcon(type, team = 0, size = 52) {
  const dpr = window.devicePixelRatio || 1;
  const key = `${type}|${team}|${size}|${dpr}`;
  let src = iconCache.get(key);
  if (!src) {
    src = document.createElement('canvas');
    src.width = src.height = Math.round(size * dpr);
    const c = src.getContext('2d');
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';

    const img = type === 'wall' ? IMG.get(`wall_${team}`) : IMG.get(`icon_${type}_${team}`);
    if (img) {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      const pad = size * 0.05 * dpr;
      const fit = Math.min((src.width - 2 * pad) / w, (src.height - 2 * pad) / h);
      const dw = w * fit;
      const dh = h * fit;
      c.drawImage(img, (src.width - dw) / 2, (src.height - dh) / 2, dw, dh);
    }
    iconCache.set(key, src);
  }
  const cv = document.createElement('canvas');
  cv.width = cv.height = Math.round(size * dpr);
  cv.style.width = cv.style.height = size + 'px';
  cv.getContext('2d').drawImage(src, 0, 0);
  return cv;
}

// ---------------- Striped Cartoon Turf Battlefield ----------------
let turfCache = { key: '', canvas: null };

function drawLightTuft(ctx, x, y, sc, stroke, lw = 2.1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(sc, sc);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lw;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-5, 1); ctx.quadraticCurveTo(-7, -5, -9, -7);
  ctx.moveTo(0, 1);  ctx.quadraticCurveTo(0, -6, 1, -9);
  ctx.moveTo(5, 1);  ctx.quadraticCurveTo(7, -4, 9, -6);
  ctx.stroke();
  ctx.restore();
}

function drawDaisy(ctx, x, y, sc) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(sc, sc);
  ctx.fillStyle = '#ffffff';
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU;
    ctx.beginPath();
    ctx.arc(Math.cos(a) * 3, Math.sin(a) * 3, 2.1, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = '#f5c542';
  ctx.beginPath();
  ctx.arc(0, 0, 1.9, 0, TAU);
  ctx.fill();
  ctx.restore();
}

// Pre-bake seamless Striped Cartoon Turf aligned to WORLD coordinates (1400x720) with generous outer bleed
const BLEED = 640;
function getTurfCanvas(seed) {
  const key = String(seed || 1);
  if (turfCache.key === key && turfCache.canvas) return turfCache.canvas;

  const W = WORLD.w + BLEED * 2;
  const H = WORLD.h + BLEED * 2;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');

  // 14 mowed vertical stripes across the 1400px battlefield (100px each, centered cleanly on MID=700)
  const stripeW = 100;
  const firstIdx = -Math.ceil(BLEED / stripeW) - 1;
  const lastIdx = Math.ceil((WORLD.w + BLEED) / stripeW) + 1;
  for (let i = firstIdx; i <= lastIdx; i++) {
    const sx = BLEED + i * stripeW;
    ctx.fillStyle = ((i % 2) + 2) % 2 === 0 ? '#a8d672' : '#9acc66';
    ctx.fillRect(sx, 0, stripeW + 1, H);
  }

  // Soft sunlit warm glow in center + gentle natural vignette toward outer edges
  const rad = ctx.createRadialGradient(BLEED + MID, BLEED + WORLD.h * 0.5, 140, BLEED + MID, BLEED + WORLD.h * 0.5, WORLD.w * 0.72);
  rad.addColorStop(0, 'rgba(255, 255, 232, 0.14)');
  rad.addColorStop(0.65, 'rgba(255, 255, 232, 0)');
  rad.addColorStop(1, 'rgba(58, 96, 32, 0.20)');
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, W, H);

  // Subtle rounded chalk/mowed pitch perimeter framing the 1400x720 battleground
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(BLEED + 6, BLEED + 6, WORLD.w - 12, WORLD.h - 12, 22);
  ctx.stroke();
  ctx.restore();

  // Deterministic mirrored cartoon grass tufts & tiny meadow daisies
  let s = ((seed || 1) * 2654435761) >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);

  for (let i = 0; i < 42; i++) {
    const x = 32 + rnd() * (MID - 50);
    const y = 28 + rnd() * (WORLD.h - 56);
    const sc = 0.7 + rnd() * 0.48;
    drawLightTuft(ctx, BLEED + x, BLEED + y, sc, 'rgba(70, 116, 40, 0.45)', 2.1);
    drawLightTuft(ctx, BLEED + (WORLD.w - x), BLEED + y, sc, 'rgba(70, 116, 40, 0.45)', 2.1);
  }
  for (let i = 0; i < 11; i++) {
    const x = 44 + rnd() * (MID - 72);
    const y = 36 + rnd() * (WORLD.h - 72);
    const sc = 0.72 + rnd() * 0.28;
    drawDaisy(ctx, BLEED + x, BLEED + y, sc);
    drawDaisy(ctx, BLEED + (WORLD.w - x), BLEED + y, sc);
  }
  // Sparse tufts in the outer bleed margin so big wide monitors stay lush edge-to-edge
  for (let i = 0; i < 36; i++) {
    const x = rnd() * W;
    const y = rnd() * H;
    if (x > BLEED && x < BLEED + WORLD.w && y > BLEED && y < BLEED + WORLD.h) continue;
    drawLightTuft(ctx, x, y, 0.75 + rnd() * 0.4, 'rgba(66, 108, 38, 0.36)', 2.0);
  }

  turfCache = { key, canvas: c };
  return c;
}

export function drawGrassBackground(ctx, map) {
  const turf = getTurfCanvas(map?.seed || 1);
  ctx.drawImage(turf, -BLEED, -BLEED);
}

// ---------------- Terrain ----------------
function pickTreeVariant(t, idx) {
  const h = Math.abs(Math.round((t.s * 100 + idx * 17)));
  return (h % 3) + 1;
}

export function drawTerrainGround(ctx, map) {
  if (!map || !map.zones?.length) return;
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  for (const z of map.zones) {
    const mirror = z.x > MID + 1;
    const w = z.r * 2.26;
    const h = z.r * 2.04;
    if (z.kind === 'hill') {
      const v = (Math.round(z.r) % 2) + 1;
      const img = IMG.get(`hill_${v}`);
      if (img) {
        ctx.save(); ctx.translate(z.x, z.y); if (mirror) ctx.scale(-1, 1);
        ctx.drawImage(img, -w / 2, -h / 2, w, h); ctx.restore();
      }
    } else if (z.kind === 'mud') {
      const v = (Math.round(z.r) % 2) + 1;
      const img = IMG.get(`mud_${v}`);
      if (img) {
        ctx.save(); ctx.translate(z.x, z.y); if (mirror) ctx.scale(-1, 1);
        ctx.drawImage(img, -w / 2, -h / 2, w, h); ctx.restore();
      }
    } else if (z.kind === 'forest') {
      const img = IMG.get('forest_floor');
      if (img) {
        ctx.save(); ctx.translate(z.x, z.y); if (mirror) ctx.scale(-1, 1);
        ctx.drawImage(img, -w / 2, -h / 2, w, h); ctx.restore();
      }
    }
  }

  for (const z of map.zones) {
    if (z.kind !== 'forest' || !z.trees) continue;
    const trees = z.trees.map((t, i) => ({ t, i })).sort((a, b) => a.t.dy - b.t.dy);
    for (const { t, i } of trees) {
      const v = pickTreeVariant(t, i);
      const trunk = IMG.get(`tree_${v}_trunk`);
      if (!trunk) continue;
      const tw = 38 * t.s;
      const th = 42.75 * t.s;
      const tx = z.x + t.dx;
      const ty = z.y + t.dy + 9 * t.s;
      ctx.drawImage(trunk, tx - tw / 2, ty - th * 0.88, tw, th);
    }
  }

  ctx.restore();
}

export function drawCanopies(ctx, map, alpha = 0.84) {
  if (!map) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  for (const z of map.zones) {
    if (z.kind !== 'forest' || !z.trees) continue;
    const trees = z.trees.map((t, i) => ({ t, i })).sort((a, b) => a.t.dy - b.t.dy);
    for (const { t, i } of trees) {
      const v = pickTreeVariant(t, i);
      const canopy = IMG.get(`tree_${v}_canopy`);
      if (!canopy) continue;
      const tw = 38 * t.s;
      const th = 42.75 * t.s;
      const tx = z.x + t.dx;
      const ty = z.y + t.dy + 9 * t.s;
      ctx.drawImage(canopy, tx - tw / 2, ty - th * 0.88, tw, th);
    }
  }
  ctx.restore();
}

function drawRock(ctx, o) {
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = 'rgba(28, 28, 34, 0.15)';
  ctx.beginPath();
  ctx.ellipse(o.x + 2, o.y + o.r * 0.62, o.r * 1.08, o.r * 0.42, 0, 0, TAU);
  ctx.fill();

  const v = (Math.floor((o.v || 0.3) * 100) % 3) + 1;
  const img = IMG.get(`rock_${v}`);
  if (img) {
    const w = o.r * 2.42;
    const h = w * (img.naturalHeight / img.naturalWidth);
    ctx.translate(o.x, o.y);
    if (o.x > MID + 1) ctx.scale(-1, 1);
    ctx.drawImage(img, -w / 2, -h * 0.53, w, h);
  }
  ctx.restore();
}

export function drawWall(ctx, o, ghost = false) {
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (ghost) ctx.globalAlpha = 0.48;
  const x0 = o.x - o.hw;
  const y0 = o.y - o.hh;
  const w = o.hw * 2;
  const h = o.hh * 2;

  if (o.alive === false) {
    const rub = IMG.get('rubble');
    ctx.globalAlpha *= 0.9;
    if (rub) {
      const vertical = h >= w;
      const len = vertical ? h : w;
      const count = Math.max(1, Math.round(len / 30));
      const sz = Math.max(24, Math.min(34, (vertical ? w : h) * 1.9));
      for (let i = 0; i < count; i++) {
        const frac = count === 1 ? 0.5 : (i + 0.5) / count;
        const rx = vertical ? o.x : x0 + frac * w;
        const ry = vertical ? y0 + frac * h : o.y;
        ctx.drawImage(rub, rx - sz / 2, ry - sz / 2, sz, sz);
      }
    }
    ctx.restore();
    return;
  }

  ctx.fillStyle = 'rgba(28, 28, 34, 0.16)';
  ctx.beginPath();
  ctx.roundRect(x0 + 3, y0 + 5, w, h, 3);
  ctx.fill();

  const vertical = h >= w;
  const key = o.kind === 'ruin'
    ? (vertical ? 'ruin_v' : 'ruin_h')
    : `wall_${o.team >= 0 ? o.team : 0}`;
  const img = IMG.get(key);
  const hitT = o.hitT ?? 9;
  const flash = hitT < 0.045;

  if (img) {
    const padX = vertical ? 4.5 : 3.5;
    const padY = vertical ? 3.5 : 4.5;
    ctx.save();
    ctx.translate(o.x, o.y);
    if (o.kind !== 'ruin' && o.team === 1) ctx.scale(-1, 1);
    ctx.drawImage(img, -(o.hw + padX), -(o.hh + padY), w + padX * 2, h + padY * 2);
    if (flash) {
      const fl = FLASH_IMG.get(key);
      if (fl) {
        ctx.globalAlpha *= 0.32 * (1 - hitT / 0.045);
        ctx.drawImage(fl, -(o.hw + padX), -(o.hh + padY), w + padX * 2, h + padY * 2);
      }
    }
    ctx.restore();
  }

  const dmg = 1 - o.hp / o.maxHp;
  if (dmg > 0.2) {
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const cracks = dmg > 0.66 ? 3 : dmg > 0.4 ? 2 : 1;
    for (let c = 0; c < cracks; c++) {
      const cx = vertical ? x0 + w * (0.28 + 0.18 * c) : x0 + w * (0.22 + 0.28 * c);
      const cy = vertical ? y0 + h * (0.18 + 0.28 * c) : y0 + h * (0.25 + 0.16 * c);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + 3.5, cy + 5);
      ctx.lineTo(cx - 1.5, cy + 9.5);
      ctx.lineTo(cx + 2.5, cy + 14);
      ctx.stroke();
    }
  }

  ctx.restore();
}

export function drawObstacles(ctx, obs) {
  const sorted = obs.slice().sort((a, b) => a.y - b.y);
  for (const o of sorted) {
    if (o.kind === 'rock') drawRock(ctx, o);
    else drawWall(ctx, o);
  }
}
