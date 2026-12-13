// Shared game data + pure helpers. Used by the browser AND the Node server (no DOM here).

export const WORLD = { w: 1400, h: 720 };
export const MID = WORLD.w / 2;
export const DEFAULT_BUDGET = 500;

export const TEAMS = [
  { name: 'Red', main: '#f05d4f', dark: '#b33a2e', light: '#ff9a8c' },
  { name: 'Blue', main: '#4f8af0', dark: '#2d5cb8', light: '#94bcff' },
];

// range = gap between unit edges needed to attack. speed in px/s. cd = seconds between attacks.
// Flags: melee, large (spears deal 3x), cavalry (slowed hard by forest/mud), siege (slowed, wrecks walls).
export const UNITS = {
  recruit:     { code: 'R', name: 'Recruit',      cost: 5,  hp: 48,  dmg: 6,  cd: 0.8, range: 5,   speed: 62,  r: 9,  row: 'f', melee: true,
                 desc: 'Cheap melee fodder. Wins by numbers.' },
  spear:       { code: 'S', name: 'Spearman',     cost: 10, hp: 60,  dmg: 10, cd: 0.9, range: 16,  speed: 56,  r: 9,  row: 'f', melee: true, vsLarge: 3,
                 desc: 'Long reach. 3x damage vs cavalry, giants and catapults.' },
  shield:      { code: 'H', name: 'Shieldbearer', cost: 20, hp: 170, dmg: 9,  cd: 1.0, range: 5,   speed: 42,  r: 11, row: 'f', melee: true, projArmor: 0.7,
                 desc: 'Tank. Blocks 70% of arrow and bomb damage.' },
  knight:      { code: 'K', name: 'Knight',       cost: 25, hp: 150, dmg: 16, cd: 1.0, range: 6,   speed: 125, r: 13, row: 'm', melee: true, large: true, cavalry: true, charge: 2.8,
                 desc: 'Fast cavalry. Charging hits deal 2.8x and knock back.' },
  giant:       { code: 'G', name: 'Giant',        cost: 65, hp: 350, dmg: 30, cd: 1.8, range: 12,  speed: 32,  r: 20, row: 'f', melee: true, large: true, cleave: 28, wreck: 3,
                 desc: 'Huge HP. Club smashes everything in front of it, walls too.' },
  archer:      { code: 'A', name: 'Archer',       cost: 13, hp: 35,  dmg: 11, cd: 1.1, range: 225, speed: 56,  r: 9,  row: 'b', proj: 'arrow',
                 desc: 'Ranged volleys. Fragile up close.' },
  horsearcher: { code: 'C', name: 'Horse Archer', cost: 28, hp: 70,  dmg: 14, cd: 1.1, range: 170, speed: 112, r: 13, row: 'm', proj: 'arrow', large: true, cavalry: true, kite: true,
                 desc: 'Mounted archer. Shoots, then rides away from melee.' },
  grenadier:   { code: 'N', name: 'Grenadier',    cost: 30, hp: 45,  dmg: 26, cd: 2.6, range: 200, speed: 46,  r: 10, row: 'b', proj: 'bomb', splash: 46,
                 desc: 'Lobs bombs over cover. Splash shreds crowds.' },
  sniper:      { code: 'P', name: 'Sniper',       cost: 40, hp: 35,  dmg: 65, cd: 3.5, range: 400, speed: 46,  r: 9,  row: 'b', proj: 'bullet',
                 desc: 'Huge range. Shoots the priciest target. Ignores shields.' },
  catapult:    { code: 'T', name: 'Catapult',     cost: 45, hp: 110, dmg: 30, cd: 5.0, range: 560, minRange: 130, speed: 24, r: 16, row: 'b', proj: 'boulder', splash: 56,
                 large: true, siege: 4, desc: 'Lobs boulders at clusters and walls. Cannot hit anything close.' },
  medic:       { code: 'M', name: 'Medic',        cost: 16, hp: 45,  heal: 30,         range: 60,  speed: 58,  r: 9,  row: 'm', healer: true,
                 desc: 'Heals the most hurt nearby ally. Cannot attack.' },
};

// Buildable fortifications (bought like units, placed like units, but they don't fight).
export const FORTS = {
  wall: { code: 'W', name: 'Wall', cost: 5, hp: 320, w: 14, h: 64, r: 32, row: 'f', fort: true, max: 20,
          desc: 'Stone wall (max 20). Blocks enemy movement and stops arrows and bullets. Your own troops step over it.' },
};
export const CATALOG = { ...UNITS, ...FORTS };

export const UNIT_ORDER = ['recruit', 'spear', 'shield', 'knight', 'giant', 'archer', 'horsearcher', 'grenadier', 'sniper', 'catapult', 'medic'];
export const BUY_ORDER = [...UNIT_ORDER, 'wall'];

// Pacing: battles last longer without changing who beats whom (all HP scaled together).
export const PACE = { hp: 1.5 };
for (const u of Object.values(UNITS)) {
  u.hp = Math.round(u.hp * PACE.hp);
  if (u.heal) u.heal = Math.round(u.heal * PACE.hp);
}

// ---------- AI prompt (kept small: ~330 input tokens incl. terrain) ----------
const BRIEF = {
  recruit: 'cheap melee', spear: 'reach, 3x vs K/G/C/T', shield: 'tank, -70% arrow/bomb dmg', knight: 'fast cavalry, charge 2.8x, raids shooters',
  giant: 'huge hp, cleaves, breaks walls', archer: 'ranged', horsearcher: 'fast ranged cavalry, hit-and-run', grenadier: 'splash bombs, arc over cover',
  sniper: 'long range, hits priciest, ignores H', catapult: 'longest range splash, breaks walls, useless up close', medic: 'heals, no attack',
  wall: 'wall segment (max 20): blocks enemy movement and arrows/bullets; your units pass it; field edges stay open',
};
export function buildPrompt(opponent, budget = DEFAULT_BUDGET, mapDesc = 'open field') {
  const list = BUY_ORDER.map((k) => `${CATALOG[k].code} $${CATALOG[k].cost} ${k}: ${BRIEF[k]}`).join('\n');
  return `Army battle vs ${opponent}. Spend <=$${budget}. Enemy army hidden. Fight to last unit. Win. Answer instantly, no deliberation needed.
${list}
Your half: ROW f/m/b = front/middle/back, LANE 1/2/3 = top/center/bottom, 0 = spread. Enemy half is a mirror.
Terrain (both halves): ${mapDesc}. Cover (walls/rocks) stops arrows/bullets, not bombs/boulders/melee. Forest: slow, hard to shoot into, cavalry slowest. Hill: +range for shooters. Mud: very slow.
Lines past budget are dropped. Reply only lines CODE COUNT ROW LANE, e.g.
S 12 f 0
K 4 m 1`;
}

// ---------- Parse an LLM's plain-text reply into an army ----------
const NAME_TO_TYPE = (() => {
  const m = {};
  for (const k of BUY_ORDER) {
    const u = CATALOG[k];
    m[u.code.toLowerCase()] = k;
    m[u.name.toLowerCase().replace(/\s+/g, '')] = k;
    m[k] = k;
  }
  Object.assign(m, {
    spearmen: 'spear', shieldbearer: 'shield', shields: 'shield', cavalry: 'knight', bomber: 'grenadier', healer: 'medic',
    horsearchers: 'horsearcher', ha: 'horsearcher', trebuchet: 'catapult', siege: 'catapult', walls: 'wall', fort: 'wall', barricade: 'wall',
  });
  return m;
})();

function toType(word) {
  if (!word) return null;
  const w = word.toLowerCase();
  if (NAME_TO_TYPE[w]) return NAME_TO_TYPE[w];
  const s = w.replace(/men$/, 'man').replace(/ies$/, 'y').replace(/s$/, '');
  return NAME_TO_TYPE[s] || null;
}

function toRow(word) {
  if (!word) return null;
  const w = word.toLowerCase();
  if (w === 'f' || w.startsWith('front')) return 'f';
  if (w === 'm' || w.startsWith('mid')) return 'm';
  if (w === 'b' || w.startsWith('back') || w.startsWith('rear')) return 'b';
  return null;
}

export function parseArmy(text, budget = DEFAULT_BUDGET) {
  const out = [];
  let spent = 0;
  const parts = String(text || '')
    .replace(/```[a-z]*|```/gi, '\n')
    .replace(/horse\s+archers?/gi, 'horsearcher')
    .split(/[\n,;]+/)
    .map((s) => s.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/[*_`$]/g, ' ').trim())
    .filter(Boolean);
  for (const p of parts) {
    let type = null, count = 0, row = null, lane = 0, m;
    if ((m = p.match(/^([a-z]+)\s*[:x×=\-]?\s*(\d{1,4})\s*([a-z]+)?\s*([0-3])?\b/i))) {
      type = toType(m[1]); count = +m[2]; row = toRow(m[3]); lane = +(m[4] || 0);
    } else if ((m = p.match(/^(\d{1,4})\s*[x×]?\s*([a-z]+)\s*([a-z]+)?\s*([0-3])?\b/i))) {
      type = toType(m[2]); count = +m[1]; row = toRow(m[3]); lane = +(m[4] || 0);
    }
    if (!type || !(count > 0)) continue;
    const u = CATALOG[type];
    const afford = Math.floor((budget - spent) / u.cost);
    count = Math.min(count, afford);
    if (u.max) count = Math.min(count, u.max - out.filter((e) => e.type === type).reduce((q, e) => q + e.count, 0));
    if (count <= 0) continue;
    spent += count * u.cost;
    row = row || u.row;
    const prev = out.find((e) => e.type === type && e.row === row && e.lane === lane);
    if (prev) prev.count += count; else out.push({ type, count, row, lane });
  }
  return { army: out, spent };
}

export function armyCost(army) {
  return army.reduce((s, e) => s + CATALOG[e.type].cost * e.count, 0);
}

// ---------- Auto-formation: turn {type,count,row,lane} into placed units ----------
// Row = depth (front is nearest the midline). Lane = vertical third (1 top, 2 center, 3 bottom) or 0 = full height.
// Walls in a row are built first, at that row's front edge, with gaps between segments so units can sally out.
export const FIELD = { top: 36, bottom: WORLD.h - 36, front: MID - 70 };
export const FLANK = 80; // walls can't be built this close to the top/bottom edge
const BAND = { f: MID - 70, m: MID - 250, b: MID - 430 };
export const cellOf = (x, y) => {
  // x on red's half (mirror blue first). Returns {row, lane}.
  const row = x > MID - 250 ? 'f' : x > MID - 430 ? 'm' : 'b';
  const lane = y < FIELD.top + (FIELD.bottom - FIELD.top) / 3 ? 1 : y < FIELD.top + (2 * (FIELD.bottom - FIELD.top)) / 3 ? 2 : 3;
  return { row, lane };
};

export function buildFormation(army, team, seed = 1) {
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const { top, bottom } = FIELD;
  const third = (bottom - top) / 3;
  const span = (lane) => (lane ? [top + (lane - 1) * third, top + lane * third] : [top, bottom]);
  const out = [];
  const put = (type, px, py) => out.push({ type, team, x: team === 0 ? px : WORLD.w - px, y: py });
  let rowCursor = FIELD.front;
  for (const row of ['f', 'm', 'b']) {
    const start = Math.min(rowCursor, BAND[row]);
    const cur = [start, start, start, start]; // x cursor per lane (index 0 = spread)
    const inRow = army.filter((a) => (a.row || CATALOG[a.type].row) === row);
    // walls first (front of the row), then spread groups, then lane groups
    const groups = inRow.sort((a, b) => (a.type === 'wall' ? -1 : 0) - (b.type === 'wall' ? -1 : 0) || (a.lane ? 1 : 0) - (b.lane ? 1 : 0));
    for (const e of groups) {
      const lane = e.lane || 0;
      const [y0, y1] = span(lane);
      let x = lane ? cur[lane] : Math.min(...cur);
      if (e.type === 'wall') {
        // one even line across the cell (segments overlap into a solid wall when there are enough),
        // a second line only if there are more than fit
        // walls never reach the field's top/bottom edge: flank corridors always stay open for raids
        const W = FORTS.wall, wy0 = Math.max(y0, top + FLANK), wy1 = Math.min(y1, bottom - FLANK), L = Math.max(W.h, wy1 - wy0);
        const perCol = Math.max(1, Math.ceil(L / (W.h * 0.85)));
        let left = e.count;
        while (left > 0) {
          const n = Math.min(perCol, left);
          const step = L / n;
          x -= W.w / 2;
          for (let i = 0; i < n; i++) put('wall', Math.max(20, x), wy0 + step * (i + 0.5));
          x -= W.w / 2 + 14;
          left -= n;
        }
      } else {
        const u = UNITS[e.type];
        const sp = u.r * 2 + 6;
        const perCol = Math.max(1, Math.floor((y1 - y0) / sp));
        let left = e.count, col = 0;
        while (left > 0) {
          const n = Math.min(perCol, left);
          const yStart = (y0 + y1) / 2 - ((n - 1) * sp) / 2 + (col % 2 && n < perCol ? sp / 2 : 0);
          x -= u.r;
          for (let i = 0; i < n; i++) {
            put(e.type, Math.max(18, x) + (rnd() - 0.5) * 3, Math.max(top, Math.min(bottom, yStart + i * sp + (rnd() - 0.5) * 3)));
          }
          x -= u.r + 6;
          left -= n; col++;
        }
      }
      x -= 8;
      if (lane) { cur[lane] = x; cur[0] = Math.min(cur[0], x); }
      else cur.fill(x);
    }
    rowCursor = Math.min(...cur) - 16;
  }
  return out;
}

// Summarize placed units back into an army list (for logging human armies)
export function summarize(placements, team) {
  const counts = {};
  for (const p of placements) if (p.team === team) counts[p.type] = (counts[p.type] || 0) + 1;
  return BUY_ORDER.filter((k) => counts[k]).map((k) => ({ type: k, count: counts[k] }));
}
