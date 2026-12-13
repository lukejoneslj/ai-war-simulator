// Live 2.5D / 3D Cinematic Diorama Battlefield Camera + Smart Action Director.
// Zero dependencies: true 3D perspective projection on Canvas 2D reusing our 9-frame animated sprites.
import { WORLD, MID, UNITS, FORTS, TEAMS } from './units.js';
import { drawUnitBillboard, getAsset } from './render.js';

const TAU = Math.PI * 2;
const INK = '#1c1c22';
const NEAR = 28;

const PITCH_PRESETS = {
  low:  0.29, // ~16.5° dramatic eye-level battlefield action
  mid:  0.46, // ~26.5° heroic 2.5D diorama
  high: 0.74, // ~42.5° tactical 3D overview
};

const EVENT_WEIGHT = {
  boom: 7.0,
  wallbreak: 6.0,
  smash: 4.5,
  charge: 4.5,
  die: 3.5,
  shot: 2.2,
  hit: 1.4,
  thunk: 1.2,
  heal: 1.0,
};

// Deterministic mirrored grass tufts & daisies on the 3D turf
let decorSeed = null;
let decorItems = [];
function getDecor3D(seed) {
  if (seed === decorSeed) return decorItems;
  decorSeed = seed;
  let s = ((seed || 1) * 2654435761) >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const out = [];
  for (let i = 0; i < 44; i++) {
    const x = 35 + rnd() * (MID - 55);
    const y = 30 + rnd() * (WORLD.h - 60);
    const sc = 0.75 + rnd() * 0.45;
    const kind = i < 12 ? 'daisy' : 'tuft';
    out.push({ x, y, sc, kind });
    out.push({ x: WORLD.w - x, y, sc, kind });
  }
  decorItems = out;
  return out;
}

// Deterministic fluffy storybook clouds in the sky
const CLOUDS = [
  { a: 0.08, y: 0.22, s: 1.15, sp: 0.0045 },
  { a: 0.27, y: 0.34, s: 0.85, sp: 0.0032 },
  { a: 0.46, y: 0.18, s: 1.25, sp: 0.0040 },
  { a: 0.68, y: 0.30, s: 0.95, sp: 0.0036 },
  { a: 0.86, y: 0.21, s: 1.10, sp: 0.0048 },
];

export class Cam3D {
  constructor() {
    this.active = false;
    this.auto = true;
    this.preset = 'mid';
    // Current smoothed camera state
    this.tx = MID;
    this.ty = WORLD.h * 0.52;
    this.yaw = 0.0;
    this.pitch = PITCH_PRESETS.mid;
    this.dist = 640;
    // Target goals for smooth critically-damped easing
    this.goalTx = MID;
    this.goalTy = WORLD.h * 0.52;
    this.goalYaw = 0.0;
    this.goalPitch = PITCH_PRESETS.mid;
    this.goalDist = 640;
    // Rolling combat event hotspots for the smart Action Director
    this.hotspots = [];
    this.onChange = null; // optional UI callback when auto/preset changes
  }

  reset(snap = false) {
    this.auto = true;
    this.hotspots = [];
    this.goalTx = MID;
    this.goalTy = WORLD.h * 0.52;
    this.goalYaw = 0.0;
    this.goalPitch = PITCH_PRESETS[this.preset] ?? PITCH_PRESETS.mid;
    this.goalDist = 660;
    if (snap) {
      this.tx = this.goalTx; this.ty = this.goalTy;
      this.yaw = this.goalYaw; this.pitch = this.goalPitch;
      this.dist = this.goalDist;
    }
    this.onChange?.();
  }

  setPreset(p) {
    if (!PITCH_PRESETS[p]) return;
    this.preset = p;
    this.goalPitch = PITCH_PRESETS[p];
    if (p === 'low') this.goalDist = Math.min(this.goalDist, 540);
    else if (p === 'high') this.goalDist = Math.max(this.goalDist, 720);
    this.onChange?.();
  }

  setAuto(v) {
    this.auto = !!v;
    if (this.auto) this.goalPitch = PITCH_PRESETS[this.preset] ?? PITCH_PRESETS.mid;
    this.onChange?.();
  }

  onEvent(ev) {
    const w = EVENT_WEIGHT[ev.k];
    if (!w || ev.x == null || ev.y == null) return;
    this.hotspots.push({ x: ev.x, y: ev.y, w, t: 0, life: 2.2 });
    if (this.hotspots.length > 48) this.hotspots.shift();
  }

  orbit(dx, dy) {
    this.auto = false;
    this.goalYaw -= dx * 0.0065;
    this.goalPitch = Math.max(0.16, Math.min(1.22, this.goalPitch + dy * 0.0055));
    this.onChange?.();
  }

  pan(dx, dy) {
    this.auto = false;
    const scale = this.dist * 0.0014;
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    // Screen right = (cy, -sy)? With eye at (+sy, +cy), Fg = (-sy, -cy) and R = (+cy, -sy)
    this.goalTx = Math.max(60, Math.min(WORLD.w - 60, this.goalTx - (dx * cy + dy * sy) * scale));
    this.goalTy = Math.max(40, Math.min(WORLD.h - 40, this.goalTy - (-dx * sy + dy * cy) * scale));
    this.onChange?.();
  }

  zoom(deltaY) {
    this.auto = false;
    const mul = deltaY > 0 ? 1.1 : 0.91;
    this.goalDist = Math.max(250, Math.min(1350, this.goalDist * mul));
    this.onChange?.();
  }

  // Smart Action-Tracking Director
  update(dt, state, time) {
    // Age hotspots
    for (const h of this.hotspots) h.t += dt;
    this.hotspots = this.hotspots.filter((h) => h.t < h.life);

    if (this.auto) {
      let wx = 0, wy = 0, wSum = 0;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      const b = state.battle;
      const fighting = ['countdown', 'battle', 'over'].includes(state.mode) && b;

      if (fighting) {
        const alive = b.units.filter((u) => u.alive);
        // 1) Recent dramatic combat events pull focus strongly
        for (const h of this.hotspots) {
          const decay = 1 - h.t / h.life;
          const wt = h.w * decay * decay;
          wx += h.x * wt; wy += h.y * wt; wSum += wt;
          if (h.x < minX) minX = h.x; if (h.x > maxX) maxX = h.x;
          if (h.y < minY) minY = h.y; if (h.y > maxY) maxY = h.y;
        }

        // 2) Active frontline clashes (opposing units close together or recently attacking!)
        const red = alive.filter((u) => u.team === 0);
        const blue = alive.filter((u) => u.team === 1);
        for (const u of alive) {
          const attacking = u.atkT < 0.7 ? 2.6 : 0.6;
          // Higher weight for units near the opponent front
          const opp = u.team === 0 ? blue : red;
          let nearD = 999;
          for (const e of opp) {
            const d = Math.hypot(e.x - u.x, e.y - u.y);
            if (d < nearD) nearD = d;
          }
          const prox = nearD < 110 ? 3.2 : nearD < 240 ? 1.4 : 0.45;
          const wt = attacking * prox;
          wx += u.x * wt; wy += u.y * wt; wSum += wt;
          if (nearD < 260) {
            if (u.x < minX) minX = u.x; if (u.x > maxX) maxX = u.x;
            if (u.y < minY) minY = u.y; if (u.y > maxY) maxY = u.y;
          }
        }
        // Fallback bounds if armies are still marching toward each other
        if (!Number.isFinite(minX) && alive.length) {
          for (const u of alive) {
            if (u.x < minX) minX = u.x; if (u.x > maxX) maxX = u.x;
            if (u.y < minY) minY = u.y; if (u.y > maxY) maxY = u.y;
          }
        }
      } else if (state.placements?.length) {
        for (const p of state.placements) {
          wx += p.x; wy += p.y; wSum += 1;
          if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
        }
      }

      if (wSum > 0) {
        this.goalTx = Math.max(180, Math.min(WORLD.w - 180, wx / wSum));
        this.goalTy = Math.max(120, Math.min(WORLD.h - 120, wy / wSum));
      } else {
        this.goalTx = MID;
        this.goalTy = WORLD.h * 0.52;
      }

      // Auto-zoom to frame the hot action naturally
      const span = Number.isFinite(minX) ? Math.max(maxX - minX, (maxY - minY) * 1.4) : 520;
      const baseDist = this.preset === 'low' ? 420 : this.preset === 'high' ? 680 : 530;
      this.goalDist = Math.max(360, Math.min(920, baseDist + span * 0.36));

      // Gentle living cinematic drift (subtle side-angle sweep so 3D depth shines!)
      const driftAmp = fighting ? 0.24 : 0.16;
      this.goalYaw = Math.sin(time * 0.26) * driftAmp;
      this.goalPitch = PITCH_PRESETS[this.preset] ?? PITCH_PRESETS.mid;
    }

    // Critically damped smooth glide
    const kPos = 1 - Math.pow(0.025, dt);
    const kAng = 1 - Math.pow(0.015, dt);
    this.tx += (this.goalTx - this.tx) * kPos;
    this.ty += (this.goalTy - this.ty) * kPos;
    this.dist += (this.goalDist - this.dist) * kPos;
    this.yaw += (this.goalYaw - this.yaw) * kAng;
    this.pitch += (this.goalPitch - this.pitch) * kAng;
  }

  // Build camera basis + projection helpers for the current frame
  makeBasis(W, H, shakeX = 0, shakeY = 0) {
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    const targetZ = 16;
    const eyeX = this.tx + sy * cp * this.dist;
    const eyeY = this.ty + cy * cp * this.dist;
    const eyeZ = sp * this.dist + targetZ;

    // Forward vector from eye to target
    let fx = this.tx - eyeX, fy = this.ty - eyeY, fz = targetZ - eyeZ;
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;

    // Right vector in Y-down world so Red (x<MID) stays on LEFT and Blue (x>MID) stays on RIGHT!
    // When looking North (fy = -1), R = (-fy, fx, 0) = (+1, 0, 0) = East = screen right.
    let rx = -fy, ry = fx, rz = 0;
    const rl = Math.hypot(rx, ry) || 1;
    rx /= rl; ry /= rl;

    // Up vector = F x R (so uz = fx*ry - fy*rx = +cos(pitch) > 0 points strictly UP into +Z sky!)
    const ux = fy * rz - fz * ry;
    const uy = fz * rx - fx * rz;
    const uz = fx * ry - fy * rx;

    const focal = H * 1.04;
    const halfW = W * 0.5 + shakeX;
    const halfH = H * 0.52 + shakeY;

    const toCam = (wx, wy, wz) => {
      const dx = wx - eyeX, dy = wy - eyeY, dz = wz - eyeZ;
      return {
        cx: dx * rx + dy * ry + dz * rz,
        cy: dx * ux + dy * uy + dz * uz,
        cz: dx * fx + dy * fy + dz * fz,
      };
    };

    const project = (wx, wy, wz = 0) => {
      const p = toCam(wx, wy, wz);
      if (p.cz <= NEAR) return null;
      const scale = focal / p.cz;
      return {
        sx: halfW + p.cx * scale,
        sy: halfH - p.cy * scale,
        scale,
        cz: p.cz,
      };
    };

    // Clip a 3D polygon against near plane cz >= NEAR, then project to 2D points
    const projectPoly = (pts3) => {
      const camPts = pts3.map(([x, y, z]) => toCam(x, y, z));
      const clipped = [];
      for (let i = 0; i < camPts.length; i++) {
        const a = camPts[i];
        const b = camPts[(i + 1) % camPts.length];
        const aIn = a.cz >= NEAR, bIn = b.cz >= NEAR;
        if (aIn) clipped.push(a);
        if (aIn !== bIn) {
          const t = (NEAR - a.cz) / (b.cz - a.cz);
          clipped.push({
            cx: a.cx + (b.cx - a.cx) * t,
            cy: a.cy + (b.cy - a.cy) * t,
            cz: NEAR,
          });
        }
      }
      if (clipped.length < 3) return null;
      return clipped.map((p) => {
        const sc = focal / p.cz;
        return [halfW + p.cx * sc, halfH - p.cy * sc];
      });
    };

    // Exact screen Y of the distant horizon
    const hLen = Math.hypot(fx, fy) || 1;
    const hor = project(eyeX + (fx / hLen) * 50000, eyeY + (fy / hLen) * 50000, 0);
    const horizonY = hor ? hor.sy : H * 0.25;

    return { eyeX, eyeY, eyeZ, fx, fy, fz, rx, ry, rz, ux, uy, uz, focal, halfW, halfH, project, projectPoly, horizonY };
  }

  render(ctx, W, H, dpr, state, fx, mapObs, time) {
    const sh = fx.shake || 0;
    const sxOff = (Math.random() - 0.5) * sh * 1.4;
    const syOff = (Math.random() - 0.5) * sh * 1.4;
    const cam = this.makeBasis(W, H, sxOff, syOff);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // 1) Painted Storybook Sky + Fluffy Clouds + Distant Horizon Hills
    this.drawSkyAndHorizon(ctx, W, H, cam, time);

    // 2) True-Perspective Striped Cartoon Turf + Pitch Chalk + Ground Decals
    this.drawTurfPlane(ctx, W, H, cam, state, fx);

    // 3) Collect all 3D entities (Walls/Ruins, Units, Projectiles, 3D FX) and Painter-sort back-to-front
    const drawables = [];
    const fighting = ['countdown', 'battle', 'over'].includes(state.mode) && state.battle;
    const screenFlip = cam.rx >= 0 ? 1 : -1;

    // Obstacles / Walls (respect blind pass-and-play hidden team during setup)
    const isHidden = (team) => !fighting && (
      state.blind === 'handoff' ||
      (state.blind === 'blue' && team === 0) ||
      (state.blind === 'red' && team === 1)
    );
    const obsList = fighting ? state.battle.obs : mapObs.concat(
      state.placements.filter((p) => p.type === 'wall' && !isHidden(p.team)).map((p) => ({
        shape: 'rect', kind: 'wall', team: p.team, x: p.x, y: p.y,
        hw: FORTS.wall.w / 2, hh: FORTS.wall.h / 2, hp: 1, maxHp: 1, alive: true, hitT: 9,
      })),
    );
    for (const o of obsList) {
      const pr = cam.project(o.x, o.y, 0);
      if (!pr) continue;
      drawables.push({
        cz: pr.cz,
        draw: () => this.drawWall3D(ctx, cam, o),
      });
    }

    // Units (alive + fallen)
    if (fighting) {
      const b = state.battle;
      for (const u of b.units) {
        const pr = cam.project(u.x, u.y, 0);
        if (!pr) continue;
        const sf = (u.face || 1) * screenFlip;
        const unitObj = u.alive ? { ...u, idle: time + u.id, ready: u.cd < 0.5 } : u;
        drawables.push({
          cz: pr.cz + (u.alive ? 0 : 12), // dead corpses render slightly behind standing units at same spot
          draw: () => drawUnitBillboard(ctx, u.type, u.team, unitObj, pr.sx, pr.sy, pr.scale, sf),
        });
      }

      // Soaring 3D Projectiles (arrows, bombs, catapult boulders!)
      for (const p of b.proj) {
        const f = Math.min(1, p.t / p.dur);
        const wx = p.x0 + (p.x1 - p.x0) * f;
        const wy = p.y0 + (p.y1 - p.y0) * f;
        const wz = 14 + Math.sin(Math.PI * f) * p.arc * 1.45;
        const pr = cam.project(wx, wy, wz);
        const shPr = cam.project(wx, wy, 0);
        if (!pr) continue;
        drawables.push({
          cz: pr.cz,
          draw: () => this.drawProjectile3D(ctx, cam, p, f, pr, shPr),
        });
      }

      // 3D Battle Effects (sparks, dust, smoke, explosions, tracers, rising halo ghosts, heal +)
      for (const e of fx.list) {
        const q = e.t / e.life;
        if (e.kind === 'tracer') {
          const p1 = cam.project(e.x, e.y, 16);
          const p2 = cam.project(e.x2, e.y2, 16);
          if (!p1 || !p2) continue;
          drawables.push({
            cz: (p1.cz + p2.cz) * 0.5,
            draw: () => {
              ctx.save();
              ctx.globalAlpha = 1 - q;
              ctx.strokeStyle = INK; ctx.lineWidth = Math.max(2, 3.2 * p1.scale); ctx.lineCap = 'round';
              ctx.beginPath(); ctx.moveTo(p1.sx, p1.sy); ctx.lineTo(p2.sx, p2.sy); ctx.stroke();
              ctx.strokeStyle = '#ffdf4d'; ctx.lineWidth = Math.max(1.2, 1.8 * p1.scale);
              ctx.stroke();
              ctx.restore();
            },
          });
          continue;
        }
        let wz = 12;
        let wx = e.x, wy = e.y;
        if (e.kind === 'ghost') { wz = 16 + q * 54; wx += Math.sin(q * 8) * 4 * (e.dir || 1); }
        else if (e.kind === 'plus') { wz = 22 + q * 28; }
        else if (e.kind === 'smoke') { wz = 14 + q * 34; }
        else if (e.kind === 'dust') { wz = 6 + q * 16; }
        else if (e.kind === 'chip') { wz = Math.max(1, 22 * (1 - q * q)); }
        else if (e.kind === 'ring') { wz = 2; }
        else if (e.kind === 'flash') { wz = 16; }
        const pr = cam.project(wx, wy, wz);
        if (!pr) continue;
        drawables.push({
          cz: pr.cz - 2,
          draw: () => this.drawFx3D(ctx, e, q, pr),
        });
      }
    } else {
      // Setup mode diorama preview!
      const nonWalls = state.placements.filter((p) => p.type !== 'wall' && !isHidden(p.team));
      for (let i = 0; i < nonWalls.length; i++) {
        const p = nonWalls[i];
        const pr = cam.project(p.x, p.y, 0);
        if (!pr) continue;
        const sf = (p.team === 0 ? 1 : -1) * screenFlip;
        const unitObj = { x: p.x, y: p.y, face: p.team === 0 ? 1 : -1, idle: time + i * 0.37, ready: true, hp: 1, maxHp: 1 };
        drawables.push({
          cz: pr.cz,
          draw: () => drawUnitBillboard(ctx, p.type, p.team, unitObj, pr.sx, pr.sy, pr.scale, sf),
        });
      }
    }

    // Painter's algorithm: farthest depth (largest cz) drawn first!
    drawables.sort((a, b) => b.cz - a.cz);
    for (const d of drawables) d.draw();
  }

  drawSkyAndHorizon(ctx, W, H, cam, time) {
    const horY = Math.max(-40, Math.min(H * 0.65, cam.horizonY));

    // Sunlit storybook sky gradient
    const sky = ctx.createLinearGradient(0, 0, 0, Math.max(120, horY + 40));
    sky.addColorStop(0, '#72c2f7');
    sky.addColorStop(0.55, '#b9e4ff');
    sky.addColorStop(1, '#eaf7e4');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, Math.max(0, horY + 40));

    // Distant base turf below horizon (seamlessly catches any gaps past clipped grass quad)
    ctx.fillStyle = '#8ec25b';
    ctx.fillRect(0, Math.max(0, horY - 2), W, H - Math.max(0, horY - 2) + 4);

    if (horY < -10) return;

    // Fluffy storybook clouds scrolling gently in the blue sky (always cleanly above distant hilltops!)
    const yawShift = (this.yaw / TAU);
    ctx.save();
    for (const cl of CLOUDS) {
      let u = (cl.a + time * cl.sp - yawShift * 1.2) % 1;
      if (u < 0) u += 1;
      const cx = (u * 1.3 - 0.15) * W;
      const maxCloudY = horY - 48;
      if (maxCloudY < 16) continue;
      const cy = Math.min(maxCloudY, Math.max(22, horY * cl.y));
      const s = cl.s * Math.min(1.1, W / 1100);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.beginPath();
      ctx.arc(cx, cy, 24 * s, 0, TAU);
      ctx.arc(cx - 24 * s, cy + 6 * s, 18 * s, 0, TAU);
      ctx.arc(cx + 25 * s, cy + 5 * s, 19 * s, 0, TAU);
      ctx.arc(cx + 42 * s, cy + 10 * s, 13 * s, 0, TAU);
      ctx.arc(cx - 38 * s, cy + 11 * s, 12 * s, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    // Two gentle parallax silhouettes of distant sunlit hills right along the horizon
    const drawHillBand = (color, amp, freq, phase, lift) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, horY + 14);
      for (let x = 0; x <= W + 24; x += 24) {
        const ang = (x / W) * freq + this.yaw * 1.8 + phase;
        const y = horY - lift - (Math.sin(ang) * 0.55 + Math.sin(ang * 2.1 + 1.3) * 0.45) * amp;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(W, horY + 14);
      ctx.closePath();
      ctx.fill();
    };
    drawHillBand('#a3d17a', 26, 4.2, 0.4, 16);
    drawHillBand('#8fc460', 16, 6.0, 2.1, 6);
  }

  drawTurfPlane(ctx, W, H, cam, state, fx) {
    const fillPoly = (pts, style) => {
      if (!pts) return;
      ctx.fillStyle = style;
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fill();
    };
    const strokePoly = (pts, style, lw, dash = []) => {
      if (!pts) return;
      ctx.save();
      ctx.strokeStyle = style;
      ctx.lineWidth = lw;
      if (dash.length) ctx.setLineDash(dash);
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    };

    // Wide mowed alternating stripes across the 3D ground plane (centered on MID = 700)
    const stripeW = 100;
    const yMin = -1800, yMax = WORLD.h + 1800;
    for (let i = -14; i < 28; i++) {
      const x0 = i * stripeW;
      const x1 = x0 + stripeW + 0.5;
      const col = ((i % 2) + 2) % 2 === 0 ? '#a8d672' : '#9acc66';
      fillPoly(cam.projectPoly([[x0, yMin, 0], [x1, yMin, 0], [x1, yMax, 0], [x0, yMax, 0]]), col);
    }

    // Subtle atmospheric horizon blend so far stripes melt softly into the hills
    const horY = Math.max(-20, Math.min(H * 0.65, cam.horizonY));
    const haze = ctx.createLinearGradient(0, horY - 4, 0, horY + 75);
    haze.addColorStop(0, 'rgba(155, 206, 108, 0.72)');
    haze.addColorStop(1, 'rgba(155, 206, 108, 0)');
    ctx.fillStyle = haze;
    ctx.fillRect(0, Math.max(0, horY - 4), W, 80);

    // Playable 1400x720 chalk pitch border
    strokePoly(
      cam.projectPoly([[6, 6, 0], [WORLD.w - 6, 6, 0], [WORLD.w - 6, WORLD.h - 6, 0], [6, WORLD.h - 6, 0]]),
      'rgba(255, 255, 255, 0.34)',
      2.5,
    );

    // Setup team territory washes & dashed center line
    const fighting = ['countdown', 'battle', 'over'].includes(state.mode);
    if (!fighting) {
      fillPoly(cam.projectPoly([[0, 0, 0], [MID, 0, 0], [MID, WORLD.h, 0], [0, WORLD.h, 0]]), 'rgba(240, 93, 79, 0.08)');
      fillPoly(cam.projectPoly([[MID, 0, 0], [WORLD.w, 0, 0], [WORLD.w, WORLD.h, 0], [MID, WORLD.h, 0]]), 'rgba(79, 138, 240, 0.08)');
      const mPts = cam.projectPoly([[MID - 2, 12, 0], [MID + 2, 12, 0], [MID + 2, WORLD.h - 12, 0], [MID - 2, WORLD.h - 12, 0]]);
      fillPoly(mPts, 'rgba(255, 255, 255, 0.48)');
    }

    // 3D-projected cartoon grass tufts & tiny meadow daisies
    for (const d of getDecor3D(state.map?.seed || 1)) {
      const pr = cam.project(d.x, d.y, 0);
      if (!pr || pr.sx < -30 || pr.sx > W + 30 || pr.sy < -30 || pr.sy > H + 30) continue;
      const sc = d.sc * pr.scale;
      if (sc < 0.22) continue;
      ctx.save();
      ctx.translate(pr.sx, pr.sy);
      ctx.scale(sc, sc);
      if (d.kind === 'tuft') {
        ctx.strokeStyle = 'rgba(70, 116, 40, 0.48)';
        ctx.lineWidth = 2.1;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-5, 1); ctx.quadraticCurveTo(-7, -5, -9, -7);
        ctx.moveTo(0, 1);  ctx.quadraticCurveTo(0, -6, 1, -9);
        ctx.moveTo(5, 1);  ctx.quadraticCurveTo(7, -4, 9, -6);
        ctx.stroke();
      } else {
        ctx.fillStyle = '#ffffff';
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * TAU;
          ctx.beginPath();
          ctx.arc(Math.cos(a) * 2.8, Math.sin(a) * 1.9, 1.9, 0, TAU);
          ctx.fill();
        }
        ctx.fillStyle = '#f5c542';
        ctx.beginPath();
        ctx.ellipse(0, 0, 1.8, 1.2, 0, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }

    // Ground decals (craters, scorches, stuck arrows) flattened on the 3D turf
    for (const g of fx.ground) {
      const pr = cam.project(g.x, g.y, 0);
      if (!pr) continue;
      const fade = Math.min(1, (g.life - g.t) / 2);
      const tiltSq = Math.max(0.28, Math.sin(this.pitch));
      if (g.kind === 'crater' || g.kind === 'scorch') {
        const img = getAsset(g.kind === 'crater' ? 'fx_crater' : 'fx_scorch');
        if (!img) continue;
        const rw = g.r * 2.2 * pr.scale;
        const rh = rw * 0.62 * (0.45 + 0.55 * tiltSq);
        ctx.save();
        ctx.globalAlpha = fade * (g.kind === 'crater' ? 0.85 : 0.72);
        ctx.drawImage(img, pr.sx - rw / 2, pr.sy - rh / 2, rw, rh);
        ctx.restore();
      } else if (g.kind === 'stuck') {
        ctx.save();
        ctx.globalAlpha = fade * 0.82;
        ctx.translate(pr.sx, pr.sy);
        ctx.rotate(g.a);
        ctx.strokeStyle = INK; ctx.lineWidth = Math.max(1.2, 1.6 * pr.scale); ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-9 * pr.scale, 0); ctx.stroke();
        ctx.restore();
      }
    }
  }

  // True 3D extruded medieval stone barricade walls!
  drawWall3D(ctx, cam, o) {
    if (o.alive === false) {
      const rub = getAsset('rubble');
      const pr = cam.project(o.x, o.y, 0);
      if (rub && pr) {
        const sz = 36 * pr.scale;
        ctx.save();
        ctx.globalAlpha = 0.9;
        ctx.drawImage(rub, pr.sx - sz / 2, pr.sy - sz * 0.6, sz, sz * 0.75);
        ctx.restore();
      }
      return;
    }

    const x0 = o.x - o.hw, x1 = o.x + o.hw;
    const y0 = o.y - o.hh, y1 = o.y + o.hh;
    const zH = 22;
    const hitT = o.hitT ?? 9;
    const flash = hitT < 0.045;
    const team = o.team >= 0 ? TEAMS[o.team] : null;

    // Ground shadow
    const sh = cam.projectPoly([[x0 + 4, y0 + 5, 0], [x1 + 4, y0 + 5, 0], [x1 + 4, y1 + 5, 0], [x0 + 4, y1 + 5, 0]]);
    if (sh) {
      ctx.fillStyle = 'rgba(20, 34, 16, 0.22)';
      ctx.beginPath();
      sh.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fill();
    }

    const faces = [
      // South (+Y)
      { pts: [[x0, y1, 0], [x1, y1, 0], [x1, y1, zH], [x0, y1, zH]], col: '#c8bfb0', cx: o.x, cy: y1, cz: zH * 0.5 },
      // North (-Y)
      { pts: [[x1, y0, 0], [x0, y0, 0], [x0, y0, zH], [x1, y0, zH]], col: '#bfb6a6', cx: o.x, cy: y0, cz: zH * 0.5 },
      // East (+X) — Red team's front heraldic face!
      { pts: [[x1, y1, 0], [x1, y0, 0], [x1, y0, zH], [x1, y1, zH]], col: o.team === 0 ? team.main : '#d4cbbd', cx: x1, cy: o.y, cz: zH * 0.5 },
      // West (-X) — Blue team's front heraldic face!
      { pts: [[x0, y0, 0], [x0, y1, 0], [x0, y1, zH], [x0, y0, zH]], col: o.team === 1 ? team.main : '#d4cbbd', cx: x0, cy: o.y, cz: zH * 0.5 },
      // Top battlement cap (+Z)
      { pts: [[x0, y0, zH], [x1, y0, zH], [x1, y1, zH], [x0, y1, zH]], col: '#ebe4d6', cx: o.x, cy: o.y, cz: zH },
    ];

    // Sort faces farthest-to-nearest from eye
    faces.sort((a, b) => {
      const da = (a.cx - cam.eyeX) ** 2 + (a.cy - cam.eyeY) ** 2 + (a.cz - cam.eyeZ) ** 2;
      const db = (b.cx - cam.eyeX) ** 2 + (b.cy - cam.eyeY) ** 2 + (b.cz - cam.eyeZ) ** 2;
      return db - da;
    });

    ctx.save();
    ctx.lineJoin = 'round';
    for (const f of faces) {
      const poly = cam.projectPoly(f.pts);
      if (!poly) continue;
      ctx.fillStyle = f.col;
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      poly.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fill();
      if (flash) {
        ctx.fillStyle = `rgba(255,255,255,${0.32 * (1 - hitT / 0.045)})`;
        ctx.fill();
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  drawProjectile3D(ctx, cam, p, f, pr, shPr) {
    // Ground shadow directly beneath projectile
    if (shPr) {
      const hScale = Math.max(0.45, 1 - Math.sin(Math.PI * f) * 0.45);
      const r = (p.kind === 'boulder' ? 8 : p.kind === 'bomb' ? 5 : 3.5) * shPr.scale * hScale;
      ctx.fillStyle = 'rgba(20, 34, 16, 0.22)';
      ctx.beginPath();
      ctx.ellipse(shPr.sx, shPr.sy, r, r * 0.38, 0, 0, TAU);
      ctx.fill();
    }

    if (p.kind === 'arrow') {
      const f2 = Math.min(1, f + 0.03);
      const pr2 = cam.project(
        p.x0 + (p.x1 - p.x0) * f2,
        p.y0 + (p.y1 - p.y0) * f2,
        14 + Math.sin(Math.PI * f2) * p.arc * 1.45,
      );
      const ang = pr2 ? Math.atan2(pr2.sy - pr.sy, pr2.sx - pr.sx) : 0;
      const img = getAsset(`proj_arrow_${p.team}`);
      ctx.save();
      ctx.translate(pr.sx, pr.sy);
      ctx.rotate(ang);
      const aw = 26 * pr.scale, ah = 10.5 * pr.scale;
      if (img) ctx.drawImage(img, -aw * 0.55, -ah / 2, aw, ah);
      ctx.restore();
    } else if (p.kind === 'boulder') {
      const img = getAsset('proj_boulder');
      const sz = 21 * pr.scale;
      ctx.save();
      ctx.translate(pr.sx, pr.sy);
      ctx.rotate(p.t * 5.2);
      if (img) ctx.drawImage(img, -sz / 2, -sz / 2, sz, sz);
      ctx.restore();
    } else {
      const img = getAsset('proj_bomb');
      const sz = 18 * pr.scale;
      ctx.save();
      ctx.translate(pr.sx, pr.sy);
      ctx.rotate(p.t * 9.5);
      if (img) ctx.drawImage(img, -sz / 2, -sz / 2, sz, sz);
      ctx.restore();
    }
  }

  drawFx3D(ctx, f, q, pr) {
    const s = pr.scale;
    ctx.save();
    switch (f.kind) {
      case 'spark': {
        ctx.strokeStyle = INK; ctx.lineWidth = Math.max(1.5, 2.4 * s); ctx.lineCap = 'round';
        const d0 = (3 + q * 6) * s, d1 = (7 + q * 9) * s;
        ctx.beginPath();
        ctx.moveTo(pr.sx + Math.cos(f.a) * d0, pr.sy + Math.sin(f.a) * d0);
        ctx.lineTo(pr.sx + Math.cos(f.a) * d1, pr.sy + Math.sin(f.a) * d1);
        ctx.stroke();
        ctx.strokeStyle = '#ffdf6b'; ctx.lineWidth = Math.max(1, 1.2 * s);
        ctx.stroke();
        break;
      }
      case 'dust':
        ctx.globalAlpha = (1 - q) * 0.85;
        ctx.fillStyle = '#e2dac9';
        ctx.beginPath(); ctx.arc(pr.sx, pr.sy, f.r * (1 + q * 0.9) * s, 0, TAU); ctx.fill();
        break;
      case 'smoke':
        ctx.globalAlpha = (1 - q) * 0.82;
        ctx.fillStyle = '#9b9ba6'; ctx.strokeStyle = INK; ctx.lineWidth = Math.max(1, 1.2 * s);
        ctx.beginPath(); ctx.arc(pr.sx, pr.sy, f.r * (1 + q * 0.8) * s, 0, TAU); ctx.fill(); ctx.stroke();
        break;
      case 'flash': {
        const R = f.r * (0.48 + q * 0.52) * s;
        ctx.fillStyle = q < 0.35 ? '#fff7b0' : '#ff9f33';
        ctx.strokeStyle = INK; ctx.lineWidth = Math.max(1.4, 2 * s);
        ctx.beginPath();
        for (let i = 0; i < 14; i++) {
          const ang = (i / 14) * TAU;
          const rad = i % 2 === 0 ? R : R * 0.72;
          i ? ctx.lineTo(pr.sx + Math.cos(ang) * rad, pr.sy + Math.sin(ang) * rad)
            : ctx.moveTo(pr.sx + Math.cos(ang) * rad, pr.sy + Math.sin(ang) * rad);
        }
        ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#fff9c4';
        ctx.beginPath(); ctx.arc(pr.sx, pr.sy, R * 0.45, 0, TAU); ctx.fill();
        break;
      }
      case 'ring':
        ctx.globalAlpha = (1 - q) * 0.85;
        ctx.strokeStyle = INK; ctx.lineWidth = Math.max(1.4, 2 * s);
        ctx.beginPath();
        ctx.ellipse(pr.sx, pr.sy, f.r * (0.6 + q * 0.8) * s, f.r * (0.22 + q * 0.28) * s, 0, 0, TAU);
        ctx.stroke();
        break;
      case 'ghost': {
        ctx.globalAlpha = (1 - q) * 0.92;
        const img = getAsset('fx_ghost');
        const gw = 19 * s, gh = 22 * s;
        if (img) ctx.drawImage(img, pr.sx - gw / 2, pr.sy - gh / 2, gw, gh);
        break;
      }
      case 'chip':
        ctx.globalAlpha = 1 - q;
        ctx.fillStyle = '#cbc3b5'; ctx.strokeStyle = INK; ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(pr.sx - f.r * s, pr.sy - f.r * s, f.r * 2 * s, f.r * 1.8 * s, 1);
        ctx.fill(); ctx.stroke();
        break;
      case 'plus': {
        ctx.globalAlpha = 1 - q;
        ctx.fillStyle = '#3cb371'; ctx.strokeStyle = INK; ctx.lineWidth = Math.max(1, 1.2 * s);
        ctx.translate(pr.sx, pr.sy);
        ctx.scale(s, s);
        ctx.beginPath();
        ctx.moveTo(-1.6, -4.5); ctx.lineTo(1.6, -4.5); ctx.lineTo(1.6, -1.6); ctx.lineTo(4.5, -1.6);
        ctx.lineTo(4.5, 1.6); ctx.lineTo(1.6, 1.6); ctx.lineTo(1.6, 4.5); ctx.lineTo(-1.6, 4.5);
        ctx.lineTo(-1.6, 1.6); ctx.lineTo(-4.5, 1.6); ctx.lineTo(-4.5, -1.6); ctx.lineTo(-1.6, -1.6);
        ctx.closePath();
        ctx.fill(); ctx.stroke();
        break;
      }
    }
    ctx.restore();
  }
}
