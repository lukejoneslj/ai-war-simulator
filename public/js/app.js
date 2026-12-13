import { CATALOG, BUY_ORDER, FORTS, FIELD, FLANK, WORLD, MID, TEAMS, DEFAULT_BUDGET, buildFormation, summarize, buildPrompt, parseArmy } from './units.js';
import { generateMap, describeMap, buildObstacles, surfDist } from './terrain.js';
import { createBattle, step, teamValue } from './sim.js';
import { drawUnit, drawProjectile, Fx, unitIcon, drawGrassBackground, drawTerrainGround, drawCanopies, drawObstacles, preloadAssets } from './render.js';
import { Cam3D } from './cam3d.js';
import { play, setMuted, isMuted } from './audio.js';
import { BYE, createBracket, nextReadyMatch, recordMatchResult, bracketProgress, bracketColumns } from './bracket.js';

// ================================================================ constants / state
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const HUMAN = 'human';
const DT = 1 / 60;
const BASE_RATE = 0.5; // "1x" runs the sim at half speed so battles last ~30-60s
const SPEEDS = [0.5, 1, 2, 4, 8];
const COUNTDOWN = 2.6; // seconds of 3-2-1 before the fight

// Top-10 OpenRouter models by usage (Dec 2026). Edit in Settings.
const RECOMMENDED_MODELS = [
  'deepseek/deepseek-v4.1-flash-1017', 'z-ai/glm-5.3-flash', 'deepseek/deepseek-v4.1-flash', 'anthropic/claude-opus-5.5',
  'tencent/hy4-flash', 'openai/gpt-6-luna', 'moonshotai/kimi-k3.1-pro', 'nvidia/nemotron-3-ultra-550b-a55b:free',
  'minimax/minimax-m3.1-flash', 'google/gemini-4-neon',
];
const MODELS_VERSION = 2;

const load = (k, fallback) => {
  const v = localStorage.getItem('aiwar.' + k) ?? localStorage.getItem('warchest.' + k); // migrate old keys
  try { return v ? JSON.parse(v) : fallback; } catch { return fallback; }
};
const store = (k, v) => localStorage.setItem('aiwar.' + k, JSON.stringify(v));

const settings = Object.assign({ budget: DEFAULT_BUDGET, timeLimit: 180, reasoning: 'off', maxTokens: 400, unlimited: false, models: null, mapStyle: 'open' }, load('settings', {}));
if (!settings.timeV2) { settings.timeLimit = 180; settings.timeV2 = true; } // time limit is now "seconds at 1x"
if (!settings.grassV1) { settings.mapStyle = 'open'; settings.grassV1 = true; } // default to clean flat grass turf
const saveSettings = () => store('settings', settings);

const state = {
  mode: 'setup', // setup | drafting | countdown | battle | over
  placements: [],
  snapshot: null,
  controllers: load('ctrl', [HUMAN, HUMAN]),
  brush: 'recruit',
  tool: 'paint',
  battle: null,
  paused: false,
  speed: 1,
  countdown: 0,
  replies: [null, null],
  drafts: [null, null],
  hover: null,
  tourney: null,
  onEnd: null,
  map: null,
  blind: null, // null | 'red' | 'handoff' | 'blue' (blind pass-and-play for Human vs Human)
};
let mapObs = []; // rocks + ruins of the current map (for setup drawing / placement checks)
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '='];
const STYLE_NAME = { mixed: 'Mixed', open: 'Open field', rocks: 'Rocks', woods: 'Woods', hills: 'Hills', marsh: 'Marsh', ruins: 'Ruins' };
function newMap(seed = (Math.random() * 2 ** 31) | 0) {
  state.map = generateMap(settings.mapStyle, seed);
  mapObs = buildObstacles(state.map);
  // drop human units that now sit inside a rock or ruin
  state.placements = state.placements.filter((p) => isAI(p.team) || !blockedSpot(p.type, p.x, p.y));
  $('#btnMap').title = `New map (M) · now: ${STYLE_NAME[state.map.style]}`;
}
function blockedSpot(type, x, y) {
  const r = type === 'wall' ? 8 : CATALOG[type].r;
  return mapObs.some((o) => surfDist(o, x, y) < r);
}

let catalog = [], catalogById = new Map(), hasKey = false, mustReason = new Set();
const fx = new Fx();
const cam3d = new Cam3D();
const canvas = $('#arena');
const ctx = canvas.getContext('2d');
let view = { s: 1, ox: 0, oy: 0, dpr: 1 };
let viewTarget = null;

// ================================================================ helpers & logos
const KNOWN_LOGOS = new Set([
  'anthropic', 'cohere', 'deepseek', 'google', 'human', 'meta-llama', 'minimax',
  'mistralai', 'moonshotai', 'nvidia', 'openai', 'perplexity', 'qwen', 'tencent', 'x-ai', 'z-ai',
]);
const LOGO_ALIASES = {
  meta: 'meta-llama', mistral: 'mistralai', xai: 'x-ai', zhipu: 'z-ai', zhipuai: 'z-ai',
  moonshot: 'moonshotai', alibaba: 'qwen',
};
const isHumanId = (id) => id === HUMAN || String(id || '').startsWith('human:');
const humanName = (id) => (id === HUMAN ? 'You' : String(id).slice(6));
const modelLabel = (id) => (isHumanId(id) ? (id === HUMAN ? 'Human' : humanName(id)) : String(id || '').split('/').pop());
const modelLong = (id) => (isHumanId(id) ? (id === HUMAN ? 'a human player' : `human player ${humanName(id)}`) : catalogById.get(id)?.name || id);
const isAI = (team) => !isHumanId(state.controllers[team]);
const sideName = (team) => {
  const id = state.controllers[team];
  if (id === HUMAN) return TEAMS[team].name;
  return modelLabel(id);
};
function logoUrl(id) {
  if (!id || id === BYE) return '';
  if (isHumanId(id)) return 'assets/logos/human.svg';
  const raw = String(id).split('/')[0].toLowerCase();
  const v = LOGO_ALIASES[raw] || raw;
  return KNOWN_LOGOS.has(v) ? `assets/logos/${v}.svg` : '';
}
const logoImg = (id, cls = 'plogo') => {
  const url = logoUrl(id);
  return url ? `<img class="${cls}" src="${url}" alt="">` : '';
};

const isHumanVsHuman = () => !isAI(0) && !isAI(1);
const canEditSetup = () => state.mode === 'setup' && (!state.tourney || state.tourney.awaitingHuman) && state.blind !== 'handoff';
const activePaintTeam = () => (state.blind === 'red' ? 0 : state.blind === 'blue' ? 1 : state.blind === 'handoff' ? -1 : null);
function teamHidden(team) {
  if (state.mode !== 'setup' || !state.blind) return false;
  if (state.blind === 'handoff') return true;
  if (state.blind === 'blue' && team === 0) return true;
  if (state.blind === 'red' && team === 1) return true;
  return false;
}
function syncBlind() {
  if (state.mode === 'setup' && isHumanVsHuman()) {
    if (!state.blind) state.blind = 'red';
  } else {
    state.blind = null;
  }
  $('#handoff').classList.toggle('hidden', state.blind !== 'handoff');
}

const budgetFor = (team) => (!isAI(team) && settings.unlimited ? Infinity : settings.budget);
const spentBy = (team) => state.placements.reduce((s, p) => s + (p.team === team ? CATALOG[p.type].cost : 0), 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fighting = () => ['countdown', 'battle', 'over'].includes(state.mode);
const simRate = () => {
  if (!state.tourney) return state.speed * BASE_RATE;
  const spd = !isAI(0) || !isAI(1) ? Math.min(state.tourney.speed, 2) : state.tourney.speed;
  return spd * BASE_RATE;
};

function setStatus(msg, warn = false) {
  const el = $('#status');
  el.textContent = msg || '';
  el.classList.toggle('warn', warn);
}

// ================================================================ canvas / camera
// The field is fitted into the space between the top UI and the bottom dock, so nothing is ever drawn under the UI.
function computeView() {
  const teamsEl = $('.teams').getBoundingClientRect();
  const topInset = Math.max(teamsEl.bottom, 60) + 10;
  const dock = $('#dock');
  const dockRect = dock.getBoundingClientRect();
  const dockVisible = !dock.classList.contains('hidden') && dockRect.height > 0;
  let bottomInset = dockVisible ? innerHeight - dockRect.top + 10 : 16;
  const tp = $('#tpanel');
  if (!tp.classList.contains('hidden') && tp.classList.contains('min')) bottomInset = Math.max(bottomInset, innerHeight - tp.getBoundingClientRect().top + 8);
  const availH = Math.max(120, innerHeight - topInset - bottomInset);
  const availW = innerWidth - 24;
  const s = Math.min(availW / WORLD.w, availH / WORLD.h);
  return { s, ox: (innerWidth - WORLD.w * s) / 2, oy: topInset + (availH - WORLD.h * s) / 2 };
}
function resize(snap = true) {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr;
  viewTarget = computeView();
  if (snap) view = { ...viewTarget, dpr };
  view.dpr = dpr;
}
addEventListener('resize', () => {
  resize(true);
  if (!$('#bracketScene').classList.contains('hidden')) {
    const T = state.tourney ?? lastTourney;
    if (T?.bracket) requestAnimationFrame(() => drawBracketLines(T));
  }
});
const relayout = () => requestAnimationFrame(() => { viewTarget = computeView(); });
const toWorld = (cx, cy) => [(cx - view.ox) / view.s, (cy - view.oy) / view.s];

// ================================================================ icons / palette
const ICONS = {};
function initIcons() {
  for (const t of BUY_ORDER) ICONS[t] = [0, 1].map((team) => unitIcon(t, team, 30).toDataURL());
}
const chip = (type, team, n, extra = '') => `<span class="chip" title="${CATALOG[type].name}"><img src="${ICONS[type]?.[team] || ''}" alt="">${n}${extra}</span>`;

function buildPalette() {
  const pal = $('#palette');
  pal.innerHTML = '';
  BUY_ORDER.forEach((t, i) => {
    const u = CATALOG[t];
    const b = document.createElement('button');
    b.className = 'unit-btn';
    b.dataset.type = t;
    b.innerHTML = `<span class="key">${KEYS[i]}</span>`;
    b.appendChild(unitIcon(t, 0, 48));
    b.insertAdjacentHTML('beforeend', `<span class="nm">${u.name}</span><span class="price">$${u.cost}</span>`);
    b.onclick = () => selectBrush(t);
    b.onmouseenter = () => showTip(b, t);
    b.onmouseleave = hideTip;
    pal.appendChild(b);
  });
  selectBrush(state.brush);
  $('#ordersCodes').innerHTML = BUY_ORDER.map((t) => `<span class="chip"><img src="${ICONS[t][0]}" alt=""><b>${CATALOG[t].code}</b>&nbsp;${CATALOG[t].name} $${CATALOG[t].cost}</span>`).join('');
}

let tipEl = null;
function showTip(anchor, t) {
  const u = CATALOG[t];
  hideTip();
  tipEl = document.createElement('div');
  tipEl.className = 'tip';
  const stats = u.healer
    ? `HP ${u.hp} · heals ${u.heal}/s · speed ${u.speed}`
    : `HP ${u.hp} · dmg ${u.dmg} every ${u.cd}s · range ${u.range} · speed ${u.speed}`;
  tipEl.innerHTML = `<b>${u.name}</b> · $${u.cost} · code <b>${u.code}</b><div>${u.desc}</div><div class="stats">${stats}</div>`;
  document.body.appendChild(tipEl);
  const r = anchor.getBoundingClientRect();
  tipEl.style.left = Math.min(innerWidth - tipEl.offsetWidth - 8, Math.max(8, r.left + r.width / 2 - tipEl.offsetWidth / 2)) + 'px';
  tipEl.style.top = r.top - tipEl.offsetHeight - 10 + 'px';
}
function hideTip() { tipEl?.remove(); tipEl = null; }

function selectBrush(t) {
  state.brush = t;
  setTool('paint');
  $$('.unit-btn').forEach((b) => b.classList.toggle('sel', b.dataset.type === t));
}
function setTool(t) {
  state.tool = t;
  $('#btnErase').classList.toggle('on', t === 'erase');
  canvas.classList.toggle('erase', t === 'erase');
}

// ================================================================ team cards + HUD
function refreshControllers() {
  const models = settings.models || [];
  $$('.team-card').forEach((card) => {
    const team = +card.dataset.team;
    const sel = $('.ctrl', card);
    const cur = state.controllers[team];
    const opts = [HUMAN, ...models];
    if (!opts.includes(cur)) opts.push(cur);
    sel.innerHTML = opts.map((id) => {
      const label = id === HUMAN ? 'You (human)' : isHumanId(id) ? `${humanName(id)} (human)` : modelLabel(id);
      return `<option value="${esc(id)}">${esc(label)}</option>`;
    }).join('');
    sel.value = cur;
  });
  syncBlind();
  refreshUI();
}

function countsOf(list, team) {
  const c = {};
  for (const u of list) if (u.team === team) c[u.type] = (c[u.type] || 0) + 1;
  return c;
}

function renderCards() {
  const b = state.battle;
  $$('.team-card').forEach((card) => {
    const team = +card.dataset.team;
    const money = $('.money', card), bar = $('.bar i', card), army = $('.tc-army', card), meta = $('.tc-meta', card);
    const logoEl = $('.tc-logo', card);
    if (logoEl) {
      const url = logoUrl(state.controllers[team]);
      if (url) {
        if (logoEl.getAttribute('src') !== url) logoEl.setAttribute('src', url);
        logoEl.classList.remove('hidden');
      } else {
        logoEl.classList.add('hidden');
      }
    }
    let armyHtml = '';
    if (fighting() && b) {
      const alive = b.units.filter((u) => u.alive);
      const n = alive.filter((u) => u.team === team).length;
      const total = b.units.filter((u) => u.team === team).length;
      money.textContent = `${n}/${total} left`;
      bar.style.width = `${Math.max(0, Math.min(100, (teamValue(b.units, team) / (b.startValue[team] || 1)) * 100))}%`;
      const c = countsOf(alive, team);
      armyHtml = BUY_ORDER.filter((k) => c[k]).map((k) => chip(k, team, c[k])).join('') || '<span>wiped out</span>';
    } else if (teamHidden(team)) {
      const locked = team === 0 && (state.blind === 'handoff' || state.blind === 'blue');
      money.textContent = locked ? '🔒 Locked' : 'Builds next';
      bar.style.width = locked ? '100%' : '0%';
      armyHtml = locked ? '<span>🔒 Army locked &amp; hidden</span>' : '<span>Waits for Red to finish</span>';
    } else {
      const budget = budgetFor(team), spent = spentBy(team);
      money.textContent = budget === Infinity ? `$${spent} spent` : `$${budget - spent} left`;
      bar.style.width = budget === Infinity ? '100%' : `${Math.max(0, ((budget - spent) / budget) * 100)}%`;
      const c = countsOf(state.placements, team);
      armyHtml = BUY_ORDER.filter((k) => c[k]).map((k) => chip(k, team, c[k])).join('');
      if (!armyHtml) {
        if (isAI(team)) armyHtml = '<span>Drafts blind when you hit FIGHT</span>';
        else if (state.blind === 'red' && team === 0) armyHtml = `<span>Build ${esc(sideName(0))}'s army (blind)</span>`;
        else if (state.blind === 'blue' && team === 1) armyHtml = `<span>Build ${esc(sideName(1))}'s army (blind)</span>`;
        else armyHtml = '<span>Paint units or type orders</span>';
      }
    }
    const r = state.replies[team];
    if (r?.thinking) armyHtml = '<span class="thinking">drafting</span>';
    if (army.innerHTML !== armyHtml) army.innerHTML = armyHtml;
    // meta line: tokens + cost; hover for the raw reply
    let metaHtml = '';
    meta.classList.toggle('err', !!r?.error);
    if (r && !r.thinking) {
      const u = r.usage || {};
      const think = u.reasoning_tokens ? `, ${u.reasoning_tokens} thinking` : '';
      metaHtml = r.error
        ? `⚠ ${esc(r.error)}`
        : `<span class="raw" title="${esc(r.raw || '')}">reply</span> · ${u.prompt_tokens || 0} in / ${u.completion_tokens || 0} out${think} · $${(u.cost || 0).toFixed(5)}`;
    } else if (!isAI(team) && !fighting()) metaHtml = '';
    if (meta.innerHTML !== metaHtml) meta.innerHTML = metaHtml;
    $('.ctrl', card).disabled = state.mode !== 'setup' || !!state.tourney;
  });

  // HUD: clock + tug-of-war
  const clock = $('#clock'), tug = $('#tug');
  if (b && fighting()) {
    const left = Math.max(0, (b.timeLimit - b.t) / BASE_RATE);
    clock.textContent = `${Math.ceil(left)}s`;
    const v0 = teamValue(b.units, 0), v1 = teamValue(b.units, 1);
    $('.r', tug).style.width = `${(v0 / Math.max(1, v0 + v1)) * 100}%`;
    tug.classList.remove('hidden');
  } else {
    clock.textContent = 'VS';
    tug.classList.add('hidden');
  }
}

function refreshUI() {
  syncBlind();
  document.body.classList.toggle('battling', fighting());
  const active = activePaintTeam();
  const editableHumans = active === null
    ? [0, 1].filter((t) => !isAI(t))
    : (active >= 0 ? [active] : []);
  $$('.unit-btn').forEach((btn) => {
    const cost = CATALOG[btn.dataset.type].cost;
    btn.classList.toggle('poor', editableHumans.length > 0 && editableHumans.every((t) => budgetFor(t) - spentBy(t) < cost));
  });
  const inSetup = state.mode === 'setup' || state.mode === 'drafting';
  const showDock = inSetup && (!state.tourney || !!state.tourney.awaitingHuman) && state.blind !== 'handoff';
  document.body.classList.toggle('dock-open', showDock);
  $('#palette').classList.toggle('hidden', editableHumans.length === 0);
  $('#dock').classList.toggle('hidden', !showDock);
  $('#fight').disabled = state.mode === 'drafting';
  $('#fight').textContent = state.blind === 'red' ? `${sideName(0).toUpperCase()} READY →` : 'FIGHT!';
  $('#btnType').classList.toggle('hidden', editableHumans.length === 0 || !showDock);
  renderCards();
  relayout();
}

$$('.team-card .ctrl').forEach((sel) => {
  sel.onchange = () => {
    const team = +sel.closest('.team-card').dataset.team;
    state.controllers[team] = sel.value;
    store('ctrl', state.controllers);
    if (isAI(team)) state.placements = state.placements.filter((p) => p.team !== team);
    state.replies[team] = null;
    state.blind = null;
    syncBlind();
    if (isAI(team) && !hasKey) setStatus('No OpenRouter key: add OPENROUTER_API_KEY to .env and restart the server', true);
    else setStatus(hint());
    refreshUI();
  };
});

function hint() {
  if (state.blind === 'red') return `${sideName(0)}'s turn (blind): build on the left, then hit READY`;
  if (state.blind === 'blue') return `${sideName(1)}'s turn (blind): ${sideName(0)}'s army is hidden — build on the right, then FIGHT!`;
  if (state.blind === 'handoff') return `Pass controls to ${sideName(1)}`;
  const h = [0, 1].filter((t) => !isAI(t));
  if (h.length === 2) return 'Paint units on either side, then FIGHT';
  if (h.length === 1) return `Build ${sideName(h[0])}'s army on the ${h[0] === 0 ? 'left' : 'right'}. The AI drafts blind when you hit FIGHT`;
  return 'Hit FIGHT to let both AIs draft';
}

// ================================================================ painting & 3D orbit
let painting = false, paintErase = false;
let camDrag = null; // { x, y, pan }
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerdown', (e) => {
  if (cam3d.active) {
    camDrag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey };
    canvas.classList.add('dragging');
    canvas.setPointerCapture(e.pointerId);
    return;
  }
  if (!canEditSetup()) return;
  painting = true;
  paintErase = e.button === 2 || state.tool === 'erase';
  canvas.setPointerCapture(e.pointerId);
  paintAt(e);
});
canvas.addEventListener('pointermove', (e) => {
  if (cam3d.active && camDrag) {
    const dx = e.clientX - camDrag.x, dy = e.clientY - camDrag.y;
    camDrag.x = e.clientX; camDrag.y = e.clientY;
    if (camDrag.pan) cam3d.pan(dx, dy); else cam3d.orbit(dx, dy);
    return;
  }
  state.hover = toWorld(e.clientX, e.clientY);
  if (painting) paintAt(e);
});
canvas.addEventListener('pointerup', () => {
  if (camDrag) { camDrag = null; canvas.classList.remove('dragging'); return; }
  painting = false; refreshUI();
});
canvas.addEventListener('pointerleave', () => { state.hover = null; });
canvas.addEventListener('wheel', (e) => {
  if (!cam3d.active) return;
  e.preventDefault();
  cam3d.zoom(e.deltaY);
}, { passive: false });

function paintAt(e) {
  const [x, y] = toWorld(e.clientX, e.clientY);
  if (x < 0 || x > WORLD.w || y < 0 || y > WORLD.h) return;
  const team = x < MID ? 0 : 1;
  const active = activePaintTeam();
  if (paintErase) {
    const before = state.placements.length;
    state.placements = state.placements.filter((p) => {
      if (Math.hypot(p.x - x, p.y - y) > 22) return true;
      if (isAI(p.team)) return true;
      if (active !== null && p.team !== active) return true;
      return false;
    });
    if (state.placements.length !== before) renderCards();
    return;
  }
  if (active !== null && team !== active) {
    setStatus(active === 0 ? `It's ${sideName(0)}'s turn on the left!` : `It's ${sideName(1)}'s turn on the right (${sideName(0)}'s army is hidden)!`, true);
    return;
  }
  if (isAI(team)) { setStatus(`${TEAMS[team].name} is commanded by ${modelLabel(state.controllers[team])}`, true); return; }
  const u = CATALOG[state.brush];
  const isWall = state.brush === 'wall';
  const rx = isWall ? FORTS.wall.w / 2 + 2 : u.r, ry = isWall ? FORTS.wall.h / 2 : u.r;
  const edge = team === 0 ? x > MID - rx - 4 : x < MID + rx + 4;
  if (edge || y < ry + 6 || y > WORLD.h - ry) return;
  if (isWall && (y - ry < FIELD.top + FLANK - 4 || y + ry > FIELD.bottom - FLANK + 4)) { setStatus('Walls can\'t block the flank corridors along the top and bottom edges', true); return; }
  if (blockedSpot(state.brush, x, y)) return;
  if (budgetFor(team) - spentBy(team) < u.cost) { setStatus(`${TEAMS[team].name} can't afford a ${u.name}`, true); return; }
  if (isWall && state.placements.filter((p) => p.team === team && p.type === 'wall').length >= u.max) { setStatus(`Max ${u.max} walls per army`, true); return; }
  for (const p of state.placements) {
    const pw = p.type === 'wall';
    if (isWall || pw) {
      const ax = (isWall ? rx : 0) + (pw ? FORTS.wall.w / 2 + 2 : CATALOG[p.type].r), ay = (isWall ? ry : 0) + (pw ? FORTS.wall.h / 2 : CATALOG[p.type].r);
      if (Math.abs(p.x - x) < (isWall && pw ? ax : ax * 0.9) && Math.abs(p.y - y) < (isWall && pw ? ay * 0.92 : ay * 0.9)) return;
    } else if (Math.hypot(p.x - x, p.y - y) < (CATALOG[p.type].r + u.r) * 1.05) return;
  }
  state.placements.push({ type: state.brush, team, x, y });
  play('place');
  setStatus(hint());
  renderCards();
}

// ================================================================ typed orders (humans use the AI format)
function ordersPreview() {
  const team = +$('#ordersTeam').value;
  const { spent, army } = parseArmy($('#ordersText').value, budgetFor(team) === Infinity ? 1e9 : budgetFor(team));
  $('#ordersCost').value = `$${spent} · ${army.reduce((s, e) => s + e.count, 0)} units`;
}
$('#btnType').onclick = () => {
  if (!canEditSetup()) return;
  const active = activePaintTeam();
  const humans = active !== null ? (active >= 0 ? [active] : []) : [0, 1].filter((t) => !isAI(t));
  if (!humans.length) return;
  $('#ordersTeam').innerHTML = humans.map((t) => `<option value="${t}">${esc(sideName(t))} (${TEAMS[t].name})</option>`).join('');
  ordersPreview();
  $('#dlgOrders').showModal();
};
$('#ordersText').addEventListener('input', ordersPreview);
$('#ordersTeam').addEventListener('change', ordersPreview);
$('#ordersCancel').onclick = () => $('#dlgOrders').close();
$('#ordersApply').onclick = () => {
  const team = +$('#ordersTeam').value;
  const { army } = parseArmy($('#ordersText').value, budgetFor(team) === Infinity ? 1e9 : budgetFor(team));
  state.placements = state.placements.filter((p) => p.team !== team).concat(buildFormation(army, team, (Math.random() * 1e9) | 0));
  $('#dlgOrders').close();
  play('place');
  refreshUI();
};

// ================================================================ AI drafting
async function draftTeam(team) {
  const model = state.controllers[team];
  const opponent = modelLong(state.controllers[1 - team]);
  state.replies[team] = { thinking: true };
  renderCards();
  let res;
  try {
    const r = await fetch('/api/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, opponent, budget: settings.budget, maxTokens: settings.maxTokens, reasoning: settings.reasoning, mapDesc: describeMap(state.map) }),
    });
    res = await r.json();
    if (!r.ok) res = { army: [], spent: 0, raw: '', error: res.error || `HTTP ${r.status}` };
  } catch (e) {
    res = { army: [], spent: 0, raw: '', error: e.message };
  }
  state.replies[team] = res;
  state.drafts[team] = { army: res.army, spent: res.spent, raw: res.raw, usage: res.usage, error: res.error };
  state.placements = state.placements.filter((p) => p.team !== team).concat(buildFormation(res.army, team, (Math.random() * 1e9) | 0));
  renderCards();
  return res;
}

// ================================================================ battle flow
$('#hoGo').onclick = () => {
  if (state.blind !== 'handoff') return;
  state.blind = 'blue';
  $('#handoff').classList.add('hidden');
  play('place');
  setStatus(hint());
  refreshUI();
};

async function fight() {
  if (state.mode !== 'setup') return;
  if (state.blind === 'handoff') return;
  hideBanner();

  // Blind Pass-and-Play (Human vs Human): Red goes first, hides army, then Blue goes
  if (state.blind === 'red') {
    if (!state.placements.some((p) => p.team === 0)) {
      setStatus(`Place some units for ${sideName(0)} first`, true);
      return;
    }
    state.blind = 'handoff';
    $('#hoTitle').textContent = `PASS TO ${sideName(1).toUpperCase()}!`;
    $('#hoSub').textContent = `${sideName(0)}'s army is locked and hidden. Make sure ${sideName(0)} looks away before continuing!`;
    $('#hoGo').textContent = `Start ${sideName(1)}'s Turn`;
    $('#handoff').classList.remove('hidden');
    play('place');
    setStatus(hint());
    refreshUI();
    return;
  }
  if (state.blind === 'blue') {
    if (!state.placements.some((p) => p.team === 1)) {
      setStatus(`Place some units for ${sideName(1)} first`, true);
      return;
    }
    state.blind = null;
  }

  const aiTeams = [0, 1].filter(isAI);
  const humanTeams = [0, 1].filter((t) => !isAI(t));
  for (const t of humanTeams) {
    if (!state.placements.some((p) => p.team === t)) { setStatus(`Place some units for ${sideName(t)} first`, true); return; }
  }
  for (const t of humanTeams) state.drafts[t] = { army: summarize(state.placements, t), spent: spentBy(t) };

  // If inside a tournament waiting for human setup, hand control back to playMatch()
  if (state.tourney?.awaitingHuman) {
    state.tourney.awaitingHuman = false;
    const res = state.tourney.humanReadyResolve;
    state.tourney.humanReadyResolve = null;
    res?.('go');
    return;
  }

  if (aiTeams.length) {
    if (!hasKey) { setStatus('No OpenRouter key: add OPENROUTER_API_KEY to .env and restart the server', true); return; }
    state.mode = 'drafting';
    setStatus(aiTeams.length === 2 ? 'Both commanders are drafting blind…' : 'The AI is drafting blind…');
    refreshUI();
    await Promise.all(aiTeams.map(draftTeam));
  }
  startBattle();
}

function startBattle(seed = (Math.random() * 2 ** 31) | 0) {
  state.blind = null;
  $('#handoff').classList.add('hidden');
  state.snapshot = state.placements.map((p) => ({ ...p }));
  state.battle = createBattle(state.placements, { seed, timeLimit: settings.timeLimit * BASE_RATE, map: state.map });
  state.paused = false;
  $('#btnPause').classList.remove('on');
  fx.clear();
  cam3d.reset(true);
  setStatus('');
  hideBanner();
  const fast = state.tourney && state.tourney.speed >= 40 && isAI(0) && isAI(1);
  state.mode = fast ? 'battle' : 'countdown';
  state.countdown = fast ? 0 : COUNTDOWN;
  lastTick = null;
  refreshUI();
}

function endBattle() {
  const b = state.battle;
  state.mode = 'over';
  const w = b.winner;
  const names = state.controllers.map(modelLabel);
  const alive = [0, 1].map((t) => b.units.filter((u) => u.alive && u.team === t).length);
  const result = {
    mode: state.tourney ? 'tournament' : 'single',
    red: { ctrl: state.controllers[0], ...state.drafts[0] },
    blue: { ctrl: state.controllers[1], ...state.drafts[1] },
    winner: w === 0 ? 'red' : w === 1 ? 'blue' : 'draw',
    winnerCtrl: w >= 0 ? state.controllers[w] : null,
    reason: b.reason, duration: +(b.t / BASE_RATE).toFixed(1), seed: b.seed, survivors: alive,
    value: [teamValue(b.units, 0), teamValue(b.units, 1)].map((v) => Math.round(v)),
    killsBy: b.killsBy, budget: settings.budget, map: state.map?.style, mapSeed: state.map?.seed,
  };
  fetch('/api/results', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(result) }).catch(() => {});
  play('win');

  const title = w < 0 ? 'DRAW!' : `${TEAMS[w].name.toUpperCase()} WINS!`;
  const who = w < 0 ? `${names[0]} vs ${names[1]}` : `${names[w]} beats ${names[1 - w]}`;
  const why = b.reason === 'time'
    ? `time's up, judged on army value left (${result.value[0]} vs ${result.value[1]})`
    : `${alive[w] ?? 0} survivors`;
  const sides = [0, 1].map((t) => {
    const start = countsOf(b.units, t), left = countsOf(b.units.filter((u) => u.alive), t);
    const chips = BUY_ORDER.filter((k) => start[k]).map((k) => chip(k, t, start[k], left[k] ? '' : '<span class="ln">✗</span>')).join('') || '<span class="muted">nothing</span>';
    return `<div class="side"><div class="who"><span class="dot" style="background:${TEAMS[t].main}"></span>${logoImg(state.controllers[t])}${esc(names[t])}</div><div class="chips">${chips}</div></div>`;
  });
  let mvp = null;
  for (const t of [0, 1]) for (const [k, n] of Object.entries(b.killsBy[t])) if (!mvp || n > mvp.n) mvp = { t, k, n };
  showBanner({
    title, color: w < 0 ? '#ffd23f' : TEAMS[w].main,
    sub: `${who} · ${why} · ${Math.round(b.t / BASE_RATE)}s`,
    armies: `${sides[0]}<div class="vs">VS</div>${sides[1]}`,
    mvp: mvp ? `MVP: ${TEAMS[mvp.t].name} ${CATALOG[mvp.k].name.replace(/man$/, 'men').replace(/([^n])$/, '$1s')}, ${mvp.n} kills` : '',
    buttons: !state.tourney,
  });
  refreshUI();
  const cb = state.onEnd; state.onEnd = null;
  cb?.(result);
}

function showBanner({ title, sub = '', color, armies = '', mvp = '', buttons = false }) {
  const el = $('#banner');
  $('.b-title', el).textContent = title;
  $('.b-title', el).style.color = color;
  $('.b-sub', el).textContent = sub;
  $('.b-armies', el).innerHTML = armies;
  $('.b-armies', el).classList.toggle('hidden', !armies);
  $('.b-mvp', el).textContent = mvp;
  $('.b-btns', el).classList.toggle('hidden', !buttons);
  $('[data-act="redraft"]', el).classList.toggle('hidden', ![0, 1].some(isAI));
  el.classList.remove('hidden');
  el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
}
function hideBanner() { $('#banner').classList.add('hidden'); }

$('#banner').addEventListener('click', (e) => {
  const act = e.target.dataset?.act;
  if (!act) return;
  if (act === 'replay') { state.placements = state.snapshot.map((p) => ({ ...p })); startBattle(); }
  if (act === 'edit') backToSetup(true);
  if (act === 'redraft') { backToSetup(true); fight(); }
});

function backToSetup(restore) {
  hideBanner();
  state.mode = 'setup';
  state.battle = null;
  state.blind = null;
  $('#countdown').classList.add('hidden');
  fx.clear();
  if (restore && state.snapshot) state.placements = state.snapshot.map((p) => ({ ...p }));
  syncBlind();
  setStatus(hint());
  refreshUI();
}

$('#fight').onclick = () => fight();

// ================================================================ tools
$('#btnErase').onclick = () => setTool(state.tool === 'erase' ? 'paint' : 'erase');
$('#btnMap').onclick = () => {
  if (state.mode !== 'setup' || state.tourney) return;
  newMap();
  // AI armies were drafted for the old map: let them draft again
  for (const t of [0, 1]) if (isAI(t)) { state.placements = state.placements.filter((p) => p.team !== t); state.replies[t] = null; }
  play('place');
  setStatus(`Map: ${STYLE_NAME[state.map.style]}`);
  refreshUI();
};
$('#btnClear').onclick = () => {
  if (state.tourney && !state.tourney.awaitingHuman) { stopTournament(); return; }
  if (state.mode === 'drafting' || state.blind === 'handoff') return;
  if (state.mode !== 'setup') { backToSetup(true); return; } // stop the battle, keep armies
  const active = activePaintTeam();
  if (active !== null && active >= 0) {
    state.placements = state.placements.filter((p) => p.team !== active);
  } else if (state.tourney?.awaitingHuman) {
    state.placements = state.placements.filter((p) => isAI(p.team));
  } else {
    state.placements = [];
    state.replies = [null, null];
  }
  setStatus(hint());
  refreshUI();
};
function togglePause() {
  state.paused = !state.paused;
  $('#btnPause').classList.toggle('on', state.paused);
}
$('#btnPause').onclick = togglePause;
function syncSpeed() { $('#btnSpeed').textContent = `${state.speed}x`; }
$('#btnSpeed').onclick = () => {
  state.speed = SPEEDS[(SPEEDS.indexOf(state.speed) + 1) % SPEEDS.length] ?? 1;
  syncSpeed();
};
function sync3D() {
  $('#btn3D').classList.toggle('on', cam3d.active);
  $('#cam3dBar').classList.toggle('hidden', !cam3d.active);
  canvas.classList.toggle('cam3d', cam3d.active);
  $('#btnCamAuto').classList.toggle('on', cam3d.auto);
  $$('#cam3dBar [data-preset]').forEach((b) => b.classList.toggle('on', b.dataset.preset === cam3d.preset));
}
cam3d.onChange = sync3D;
function toggle3D() {
  cam3d.active = !cam3d.active;
  if (cam3d.active) cam3d.reset(true);
  sync3D();
}
$('#btn3D').onclick = toggle3D;
$('#btnCam2D').onclick = () => { cam3d.active = false; sync3D(); };
$('#btnCamAuto').onclick = () => { cam3d.setAuto(true); };
$$('#cam3dBar [data-preset]').forEach((b) => {
  b.onclick = () => { cam3d.setPreset(b.dataset.preset); };
});
function syncSound() { $('#btnSound').classList.toggle('on', isMuted()); }
$('#btnSound').onclick = () => { setMuted(!isMuted()); syncSound(); };

addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea, dialog')) return;
  if (!$('#bracketScene').classList.contains('hidden')) return;
  if (state.blind === 'handoff') return;
  if (e.code === 'Space') { e.preventDefault(); togglePause(); }
  if (e.key === 'e') setTool(state.tool === 'erase' ? 'paint' : 'erase');
  if (e.key === 'c') $('#btnClear').click();
  if (e.key === 'Enter' && canEditSetup()) fight();
  if (e.key === 'm' && state.mode === 'setup' && !state.tourney) $('#btnMap').click();
  if (e.key === 'v' || e.key === 'V') toggle3D();
  const k = KEYS.indexOf(e.key);
  if (k >= 0 && k < BUY_ORDER.length) selectBrush(BUY_ORDER[k]);
});

// ================================================================ main loop
let last = performance.now(), acc = 0, cardT = 0, lastTick = null;
const SOUND_FOR = { hit: 'hit', thunk: 'thunk', smash: 'smash', charge: 'charge', bow: 'bow', throw: 'throw', boom: 'boom', shot: 'shot', die: 'die', heal: 'heal', wallhit: 'hit', wallbreak: 'smash' };

function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  // ease the camera toward its target (smooth zoom when the dock hides/shows)
  if (viewTarget) {
    const k = 1 - Math.pow(0.0005, dt);
    view.s += (viewTarget.s - view.s) * k; view.ox += (viewTarget.ox - view.ox) * k; view.oy += (viewTarget.oy - view.oy) * k;
  }
  const b = state.battle;
  const rate = simRate();
  if (state.mode === 'countdown' && !state.paused) {
    state.countdown -= dt * Math.max(1, rate / BASE_RATE / 2);
    const n = Math.ceil((state.countdown / COUNTDOWN) * 3);
    const label = state.countdown <= 0 ? 'FIGHT!' : String(Math.max(1, n));
    const cd = $('#countdown');
    if (label !== lastTick) {
      lastTick = label;
      cd.textContent = label;
      cd.classList.remove('hidden', 'tick'); void cd.offsetWidth; cd.classList.add('tick');
      play(label === 'FIGHT!' ? 'start' : 'place');
    }
    if (state.countdown <= 0) { state.mode = 'battle'; setTimeout(() => $('#countdown').classList.add('hidden'), 600); refreshUI(); }
  } else if (b && state.mode === 'battle' && !state.paused) {
    const max = rate >= 20;
    acc += dt * rate;
    let n = 0;
    const maxSteps = max ? 3000 : 240;
    while (acc >= DT && n < maxSteps && !b.over) {
      step(b, DT);
      for (const ev of b.events) {
        if (!max) { fx.add(ev); cam3d.onEvent(ev); }
        if (rate <= 4) play(SOUND_FOR[ev.k]);
      }
      b.events.length = 0;
      acc -= DT; n++;
    }
    if (n >= maxSteps) acc = 0;
    if (b.over) endBattle();
  }
  fx.update(state.paused ? 0 : dt * Math.min(1, rate * 2));
  if (cam3d.active) cam3d.update(dt, state, now / 1000);
  draw(now / 1000);
  cardT -= dt;
  if (cardT <= 0 && fighting()) { cardT = 0.2; renderCards(); }
  requestAnimationFrame(frame);
}

function draw(time) {
  if (cam3d.active) {
    cam3d.render(ctx, innerWidth, innerHeight, view.dpr, state, fx, mapObs, time);
    return;
  }
  const { s, ox, oy, dpr } = view;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const sh = fx.shake;
  ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (ox + (Math.random() - 0.5) * sh), dpr * (oy + (Math.random() - 0.5) * sh));

  drawGrassBackground(ctx, state.map);

  if (!fighting()) {
    const g0 = ctx.createLinearGradient(0, 0, MID, 0);
    g0.addColorStop(0, 'rgba(240,93,79,0.13)'); g0.addColorStop(1, 'rgba(240,93,79,0)');
    ctx.fillStyle = g0; ctx.fillRect(0, 0, MID, WORLD.h);
    const g1 = ctx.createLinearGradient(WORLD.w, 0, MID, 0);
    g1.addColorStop(0, 'rgba(79,138,240,0.13)'); g1.addColorStop(1, 'rgba(79,138,240,0)');
    ctx.fillStyle = g1; ctx.fillRect(MID, 0, MID, WORLD.h);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.58)'; ctx.lineWidth = 3; ctx.setLineDash([8, 10]); ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(MID, 14); ctx.lineTo(MID, WORLD.h - 14); ctx.stroke();
    ctx.restore();
  }
  drawTerrainGround(ctx, state.map);
  fx.drawGround(ctx);

  if (state.battle && fighting()) {
    const b = state.battle;
    drawObstacles(ctx, b.obs);
    for (const u of b.units.filter((u) => !u.alive).sort((a, c) => a.y - c.y)) drawUnit(ctx, u.type, u.team, u);
    const alive = b.units.filter((u) => u.alive).sort((a, c) => a.y - c.y);
    for (const u of alive) drawUnit(ctx, u.type, u.team, { ...u, idle: time + u.id, ready: u.cd < 0.5 });
    drawCanopies(ctx, state.map);
    for (const p of b.proj) drawProjectile(ctx, p);
    fx.draw(ctx);
  } else {
    drawObstacles(ctx, mapObs);
    for (const p of state.placements) if (p.type === 'wall' && !teamHidden(p.team)) drawUnit(ctx, 'wall', p.team, p);
    const sorted = state.placements.filter((p) => p.type !== 'wall' && !teamHidden(p.team)).sort((a, c) => a.y - c.y);
    for (const [i, p] of sorted.entries()) {
      drawUnit(ctx, p.type, p.team, { x: p.x, y: p.y, face: p.team === 0 ? 1 : -1, idle: time + i * 0.37, ready: true, hp: 1, maxHp: 1 });
    }
    if (state.hover && canEditSetup()) {
      const [hx, hy] = state.hover;
      const team = hx < MID ? 0 : 1;
      const active = activePaintTeam();
      if (hx >= 0 && hx <= WORLD.w && hy >= 0 && hy <= WORLD.h && (active === null || active === team)) {
        if (state.tool === 'erase') {
          ctx.strokeStyle = '#1c1c22'; ctx.lineWidth = 1.5; ctx.setLineDash([4, 4]);
          ctx.beginPath(); ctx.arc(hx, hy, 22, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
        } else if (!isAI(team)) {
          drawUnit(ctx, state.brush, team, { x: hx, y: hy, face: team === 0 ? 1 : -1, ghost: true, ready: true, hp: 1, maxHp: 1 });
        }
      }
    }
    drawCanopies(ctx, state.map, 0.55);

    // Blind Pass-and-Play fog veil on the locked/waiting half
    if (state.mode === 'setup' && state.blind) {
      const veilSide = (side, label, sub) => {
        const vx = side === 0 ? 0 : MID;
        ctx.save();
        ctx.fillStyle = 'rgba(28, 36, 26, 0.42)';
        ctx.fillRect(vx, 0, MID, WORLD.h);
        const cx = vx + MID / 2, cy = WORLD.h / 2;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
        ctx.strokeStyle = '#1c1c22';
        ctx.lineWidth = 3;
        const bw = 270, bh = 74, bx = cx - bw / 2, by = cy - bh / 2;
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, 16);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = side === 0 ? '#f05d4f' : '#4f8af0';
        ctx.font = '900 22px "Lilita One", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, cx, cy - 10);
        ctx.fillStyle = '#4a4a58';
        ctx.font = '800 13px "Nunito", sans-serif';
        ctx.fillText(sub, cx, cy + 16);
        ctx.restore();
      };
      if (state.blind === 'red') {
        veilSide(1, `${sideName(1).toUpperCase()} BUILDS NEXT`, 'Blind turn — Red goes first');
      } else if (state.blind === 'blue') {
        veilSide(0, `🔒 ${sideName(0).toUpperCase()} HIDDEN`, 'Army locked — build yours on the right');
      } else if (state.blind === 'handoff') {
        veilSide(0, `🔒 ${sideName(0).toUpperCase()} HIDDEN`, 'Army locked');
        veilSide(1, `${sideName(1).toUpperCase()} UP NEXT`, 'Pass controls');
      }
    }
  }
}

// ================================================================ settings
const pickDefaultModels = () => RECOMMENDED_MODELS.slice();

function priceStr(id) {
  const m = catalogById.get(id);
  if (!m || m.prompt == null) return '';
  return `$${(m.prompt * 1e6).toFixed(2)} / $${(m.completion * 1e6).toFixed(2)} per M`;
}
function renderModelRows() {
  $('#modelRows').innerHTML = (settings.models || []).map((id, i) => `
    <div class="mrow">${logoImg(id)}<span class="id">${esc(id)}</span>
      ${catalog.length && !catalogById.has(id) ? '<span class="warn">not on OpenRouter</span>' : `<span class="price">${priceStr(id)}</span>`}
      <button class="btn small" data-del="${i}">Remove</button></div>`).join('') || '<div class="muted">No models yet. Add some below.</div>';
}
$('#modelRows').addEventListener('click', (e) => {
  const i = e.target.dataset.del;
  if (i == null) return;
  settings.models.splice(+i, 1);
  saveSettings(); renderModelRows(); refreshControllers();
});
function addModel() {
  const v = $('#modelAdd').value.trim();
  if (!v) return;
  if (!settings.models.includes(v)) settings.models.push(v);
  $('#modelAdd').value = '';
  saveSettings(); renderModelRows(); refreshControllers();
}
$('#modelAddBtn').onclick = addModel;
$('#modelReset').onclick = () => { settings.models = pickDefaultModels(); saveSettings(); renderModelRows(); refreshControllers(); };
$('#modelAdd').addEventListener('keydown', (e) => { if (e.key === 'Enter') addModel(); });

$('#btnSettings').onclick = () => {
  const ks = $('#keyState');
  ks.textContent = hasKey ? 'OpenRouter key loaded from .env ✓' : 'No OpenRouter key. Put OPENROUTER_API_KEY=... in .env and restart the server.';
  ks.classList.toggle('bad', !hasKey);
  $('#setBudget').value = settings.budget;
  $('#setTime').value = settings.timeLimit;
  $('#setReasoning').value = settings.reasoning;
  $('#setMaxTok').value = settings.maxTokens;
  $('#setUnlimited').checked = settings.unlimited;
  $('#setMap').value = settings.mapStyle;
  $('#promptPreview').textContent = buildPrompt('<opponent model name>', settings.budget, describeMap(state.map));
  renderModelRows();
  $('#dlgSettings').showModal();
};
$('#settingsClose').onclick = () => {
  settings.budget = Math.max(50, +$('#setBudget').value || DEFAULT_BUDGET);
  settings.timeLimit = Math.max(30, +$('#setTime').value || 180);
  settings.reasoning = $('#setReasoning').value;
  settings.maxTokens = Math.max(40, +$('#setMaxTok').value || 400);
  settings.unlimited = $('#setUnlimited').checked;
  const style = $('#setMap').value;
  if (style !== settings.mapStyle) { settings.mapStyle = style; if (state.mode === 'setup' && !state.tourney) newMap(); }
  saveSettings();
  $('#dlgSettings').close();
  refreshUI();
};

// ================================================================ leaderboard
$('#btnBoard').onclick = async () => {
  const rows = await fetch('/api/results').then((r) => r.json()).catch(() => []);
  const st = new Map();
  const get = (id) => st.get(id) || (st.set(id, { id, w: 0, l: 0, d: 0, tok: 0, n: 0, cost: 0 }), st.get(id));
  for (const r of rows) {
    [r.red, r.blue].forEach((side, i) => {
      if (!side) return;
      const s = get(side.ctrl);
      s.n++;
      s.tok += (side.usage?.prompt_tokens || 0) + (side.usage?.completion_tokens || 0);
      s.cost += side.usage?.cost || 0;
      const me = i === 0 ? 'red' : 'blue';
      if (r.winner === 'draw') s.d++; else if (r.winner === me) s.w++; else s.l++;
    });
  }
  const list = [...st.values()].sort((a, b) => b.w / Math.max(1, b.n) - a.w / Math.max(1, a.n) || b.w - a.w);
  const recent = rows.slice(-12).reverse().map((r) => {
    const fmt = (side) => (side?.army || []).map((e) => `${e.count}${CATALOG[e.type]?.code || '?'}`).join(' ');
    return `<div>${logoImg(r.red?.ctrl)}<b>${esc(modelLabel(r.red?.ctrl || '?'))}</b> [${fmt(r.red)}] vs ${logoImg(r.blue?.ctrl)}<b>${esc(modelLabel(r.blue?.ctrl || '?'))}</b> [${fmt(r.blue)}] → <b>${r.winner}</b> (${r.reason}, ${r.duration}s)</div>`;
  }).join('');
  $('#boardBody').innerHTML = list.length
    ? `<table class="board"><tr><th>Commander</th><th>W</th><th>L</th><th>D</th><th>Win %</th><th>Avg tokens</th><th>Total cost</th></tr>
      ${list.map((s) => `<tr><td class="id">${logoImg(s.id)} ${esc(isHumanId(s.id) ? modelLabel(s.id) : s.id)}</td><td>${s.w}</td><td>${s.l}</td><td>${s.d}</td><td>${Math.round((s.w / Math.max(1, s.n)) * 100)}%</td><td>${s.n ? Math.round(s.tok / s.n) : 0}</td><td>$${s.cost.toFixed(4)}</td></tr>`).join('')}
      </table><div class="recent"><b>Recent battles</b>${recent}</div>`
    : '<p class="muted">No battles recorded yet.</p>';
  $('#dlgBoard').showModal();
};
$('#boardClose').onclick = () => $('#dlgBoard').close();

// ================================================================ tournament & live bracket scene
const FMT_TITLE = {
  de: 'Double Elimination',
  ko: 'Single Elimination',
  rr: 'Round Robin',
  rr2: 'Double Round Robin',
};
let tourneyHumans = load('tourneyHumans', []); // [{ name, checked }]
if (!Array.isArray(tourneyHumans)) tourneyHumans = [];
const saveTourneyHumans = () => store('tourneyHumans', tourneyHumans);

function renderTourneyHumans() {
  const el = $('#tHumans');
  if (!tourneyHumans.length) {
    el.innerHTML = '<span class="muted">No human players added — add yourself or friends above to play against AIs or each other.</span>';
    return;
  }
  el.innerHTML = tourneyHumans.map((h, i) => `
    <label class="hchip">
      <input type="checkbox" value="human:${esc(h.name)}" data-hi="${i}" ${h.checked ? 'checked' : ''} />
      ${logoImg('human:' + h.name)}
      <span>${esc(h.name)}</span>
      <button type="button" data-del-h="${i}" title="Remove player">×</button>
    </label>`).join('');
}

function addTourneyHuman(rawName) {
  const name = String(rawName || '').trim().slice(0, 24);
  if (!name) return;
  const existing = tourneyHumans.find((h) => h.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    existing.checked = true;
  } else {
    tourneyHumans.push({ name, checked: true });
  }
  saveTourneyHumans();
  renderTourneyHumans();
  updateEstimate();
}

$('#tHumanAdd').onclick = () => {
  addTourneyHuman($('#tHumanInput').value);
  $('#tHumanInput').value = '';
  $('#tHumanInput').focus();
};
$('#tHumanInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('#tHumanAdd').click();
  }
});
$('#tHumanQuick').onclick = () => addTourneyHuman('You');
$('#tHumans').addEventListener('click', (e) => {
  const del = e.target.dataset?.delH;
  if (del != null) {
    e.preventDefault();
    tourneyHumans.splice(+del, 1);
    saveTourneyHumans();
    renderTourneyHumans();
    updateEstimate();
  }
});
$('#tHumans').addEventListener('change', (e) => {
  const hi = e.target.dataset?.hi;
  if (hi != null && tourneyHumans[+hi]) {
    tourneyHumans[+hi].checked = e.target.checked;
    saveTourneyHumans();
    updateEstimate();
  }
});

function selectedTourneyCompetitors() {
  const humans = $$('#tHumans input:checked').map((i) => i.value);
  const models = $$('#tModels input:checked').map((i) => i.value);
  return [...humans, ...models];
}

function draftCostEstimate(id) {
  if (isHumanId(id)) return 0;
  const m = catalogById.get(id);
  if (!m || m.prompt == null) return 0;
  const out = mustReason.has(id) ? 700 : 40; // measured: thinkers ~150-1100 tokens, others ~8-50
  return m.prompt * 220 + m.completion * out;
}

function updateEstimate() {
  const comps = selectedTourneyCompetitors();
  const n = comps.length, fmt = $('#tFormat').value;
  if (n < 2) {
    $('#tEstimate').textContent = 'Select at least 2 competitors (humans and/or AIs).';
    return;
  }
  const humans = comps.filter(isHumanId).length;
  const ais = n - humans;
  let matches, matchLabel;
  if (fmt === 'de') {
    const lo = n === 2 ? 2 : 2 * n - 2;
    matches = lo + 0.5;
    matchLabel = `${lo}–${lo + 1} battles`;
  } else if (fmt === 'ko') {
    matches = n - 1;
    matchLabel = `${matches} battles`;
  } else if (fmt === 'rr2') {
    matches = n * (n - 1);
    matchLabel = `${matches} battles`;
  } else {
    matches = (n * (n - 1)) / 2;
    matchLabel = `${matches} battles`;
  }
  const perDraft = comps.reduce((s, id) => s + draftCostEstimate(id), 0) / n;
  const totalCost = perDraft * matches * 2;
  const speed = +$('#tSpeed').value;
  const mins = speed >= 40 && humans === 0 ? matches * 0.1 : (matches * (40 / Math.min(speed, humans ? 2 : speed) + 6)) / 60;
  const mix = humans && ais ? `${humans} human + ${ais} AI` : humans ? `${humans} human players` : `${ais} AIs`;
  const costText = ais === 0 ? '$0 API cost' : `about $${totalCost.toFixed(4)} API cost`;
  $('#tEstimate').textContent = `${matchLabel} · ${mix} · ${costText} · ~${Math.max(1, Math.round(mins))} min`;
}

$('#btnTourney').onclick = () => {
  renderTourneyHumans();
  $('#tModels').innerHTML = (settings.models || []).map((id) =>
    `<label title="${esc(id)}"><input type="checkbox" value="${esc(id)}" checked>${logoImg(id)}<span class="bm-nm">${esc(modelLabel(id))}</span></label>`
  ).join('') || '<p class="muted">Add models in Settings first.</p>';
  updateEstimate();
  $('#dlgTourney').showModal();
};
$('#tModels').addEventListener('change', updateEstimate);
$('#tFormat').addEventListener('change', updateEstimate);
$('#tSpeed').addEventListener('change', updateEstimate);
$('#tAll').onclick = () => { $$('#tModels input').forEach((i) => (i.checked = true)); updateEstimate(); };
$('#tNone').onclick = () => { $$('#tModels input').forEach((i) => (i.checked = false)); updateEstimate(); };
$('#tCancel').onclick = () => $('#dlgTourney').close();
$('#tStart').onclick = () => {
  const comps = selectedTourneyCompetitors();
  if (comps.length < 2) { alert('Pick at least 2 competitors (humans or AI models).'); return; }
  if (comps.some((id) => !isHumanId(id)) && !hasKey) {
    alert('No OpenRouter key: add OPENROUTER_API_KEY to .env and restart the server (or run an all-human tournament).');
    return;
  }
  $('#dlgTourney').close();
  runTournament(comps, $('#tFormat').value, +$('#tSpeed').value);
};

let tpanelOpen = false;
let lastTourney = null;

function stopTournament() {
  const T = state.tourney;
  if (!T) { hideBracketScene(); return; }
  T.stop = true;
  if (T.gateTimer) { clearInterval(T.gateTimer); T.gateTimer = null; }
  if (T.gateResolve) { const r = T.gateResolve; T.gateResolve = null; r('stop'); }
  if (T.humanReadyResolve) { const r = T.humanReadyResolve; T.humanReadyResolve = null; r('stop'); }
  if (state.onEnd) { const cb = state.onEnd; state.onEnd = null; cb(null); }
  hideBracketScene();
  renderTPanel(T);
}

function renderTPanel(T = state.tourney ?? lastTourney) {
  const el = $('#tpanel');
  if (!T) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  el.classList.toggle('min', !tpanelOpen);
  const rows = [...T.table.values()].sort((a, b) => b.pts - a.pts || b.w - a.w);
  const leader = rows[0];
  const progress = T.bracket ? bracketProgress(T.bracket) : { done: T.done, total: T.total };
  const active = !!state.tourney;
  const head = `<div class="th"><h3>${FMT_TITLE[T.format] || 'Tournament'} ${progress.done}/${progress.total}</h3>
    <span>
      <button class="btn small" data-t="bracket">${T.gateResolve ? 'Next Match' : 'Bracket'}</button>
      ${active ? `<button class="btn small" data-t="stop">${T.stop ? 'Stopping…' : 'Stop'}</button>` : '<button class="btn small" data-t="close">Close</button>'}
      <button class="btn small" data-t="toggle">${tpanelOpen ? 'Hide' : 'Standings'}</button>
    </span></div>
    <div class="now">${T.champion ? `🏆 Champion: ${logoImg(T.champion)} ${esc(modelLabel(T.champion))}` : T.now ? `Now: ${esc(T.now)}` : ''}${!tpanelOpen && leader && !T.champion ? ` · Leader: ${esc(modelLabel(leader.id))} (${leader.w}W)` : ''}</div>`;
  const body = tpanelOpen
    ? `<table><tr><th>Competitor</th><th>W</th><th>L</th><th>D</th><th>Pts</th></tr>
      ${rows.map((r) => `<tr><td>${logoImg(r.id)} ${esc(modelLabel(r.id))}${T.out?.has(r.id) ? ' ✗' : ''}</td><td class="n">${r.w}</td><td class="n">${r.l}</td><td class="n">${r.d}</td><td class="n">${r.pts}</td></tr>`).join('')}
      </table><div class="log">${T.log.slice(-6).reverse().map(esc).join('<br>')}</div>`
    : '';
  el.innerHTML = head + body;
  relayout();
}

$('#tpanel').addEventListener('click', (e) => {
  const a = e.target.dataset?.t;
  if (a === 'toggle') { tpanelOpen = !tpanelOpen; renderTPanel(); }
  if (a === 'bracket') { showBracketScene(state.tourney ?? lastTourney); }
  if (a === 'stop') { stopTournament(); }
  if (a === 'close') { lastTourney = null; hideBracketScene(); renderTPanel(null); }
});

// ---- Live Bracket Scene UI ----
function showBracketScene(T = state.tourney ?? lastTourney) {
  if (!T) return;
  $('#bracketScene').classList.remove('hidden');
  renderBracketScene(T);
}
function hideBracketScene() {
  $('#bracketScene').classList.add('hidden');
}

$('#bsHide').onclick = () => hideBracketScene();
$('#bsStop').onclick = () => {
  if (state.tourney) stopTournament();
  else hideBracketScene();
};
$('#bsAutoAi').addEventListener('change', () => {
  const T = state.tourney;
  if (!T || !T.gateResolve) return;
  if (!$('#bsAutoAi').checked && T.gateTimer) {
    clearInterval(T.gateTimer);
    T.gateTimer = null;
    renderBracketScene(T);
  }
});

function matchCardHtml(m, T) {
  const isNext = T.nextMatchId === m.id;
  const isLive = T.liveMatchId === m.id;
  const cls = ['bm-card', m.status];
  if (isNext) cls.push('next');
  if (isLive) cls.push('live');

  const rowHtml = (player, slot) => {
    const sideCls = slot === 0 ? 'r' : 'b';
    if (player === null) {
      return `<div class="bm-row tbd"><span class="bm-dot"></span><span class="bm-nm">TBD</span></div>`;
    }
    if (player === BYE) {
      return `<div class="bm-row tbd"><span class="bm-dot"></span><span class="bm-nm">BYE</span></div>`;
    }
    const isWin = m.status === 'done' && m.winner === player;
    const isLose = m.status === 'done' && m.loser === player;
    const rCls = ['bm-row', sideCls];
    if (isWin) rCls.push('win');
    if (isLose) rCls.push('lose');
    let tag = '';
    if (isWin) tag = '<span class="bm-tag win">WIN</span>';
    else if (isLose && m.nextLose) tag = '<span class="bm-tag drop">↓ LB</span>';
    else if (isLose) tag = '<span class="bm-tag out">OUT</span>';
    else if (isHumanId(player)) tag = `<span class="bm-tag hum">${humanName(player) === 'You' ? 'YOU' : 'HUMAN'}</span>`;
    return `<div class="${rCls.join(' ')}"><span class="bm-dot"></span>${logoImg(player)}<span class="bm-nm" title="${esc(modelLabel(player))}">${esc(modelLabel(player))}</span>${tag}</div>`;
  };

  let foot = '';
  if (isLive) foot = `<div class="bm-foot live"><span>⚔ LIVE BATTLE</span><span>${esc(m.roundLabel)}</span></div>`;
  else if (isNext) foot = `<div class="bm-foot live"><span>▶ NEXT UP</span><span>${esc(m.roundLabel)}</span></div>`;
  else if (m.status === 'done' && m.summary) foot = `<div class="bm-foot"><span>${esc(m.summary)}</span></div>`;
  else if (m.status === 'conditional') foot = `<div class="bm-foot"><span>If Losers Champ wins GF</span></div>`;
  else if (m.status === 'skipped') foot = `<div class="bm-foot"><span>Not needed — WB Champ won</span></div>`;
  else if (m.status === 'bye') foot = `<div class="bm-foot"><span>Bye advance</span></div>`;

  return `<div class="${cls.join(' ')}" data-match-id="${esc(m.id)}">${rowHtml(m.a, 0)}${rowHtml(m.b, 1)}${foot}</div>`;
}

function renderBracketScene(T) {
  if (!T) return;
  const progress = T.bracket ? bracketProgress(T.bracket) : { done: T.done, total: T.total };
  $('#bsTitle').textContent = FMT_TITLE[T.format] || 'Tournament';
  const humansCount = T.competitors.filter(isHumanId).length;
  const aiCount = T.competitors.length - humansCount;
  const mixLabel = humansCount && aiCount ? `${humansCount} Human + ${aiCount} AI` : humansCount ? `${humansCount} Humans` : `${aiCount} AIs`;
  $('#bsMeta').textContent = `${T.competitors.length} competitors (${mixLabel}) · Match ${progress.done} of ${progress.total}`;
  $('#bsStop').textContent = state.tourney ? (T.stop ? 'Stopping…' : 'Stop Tournament') : 'Close';

  // Spotlight bar
  const spot = $('#bsSpotlight');
  spot.classList.toggle('champ', !!T.champion);
  if (T.champion) {
    spot.innerHTML = `
      <div class="bs-champ-title">🏆 CHAMPION: ${logoImg(T.champion, 'tc-logo')} ${esc(modelLabel(T.champion))}</div>
      <div class="bs-spot-cta"><button class="btn primary bs-go" id="bsDoneClose">Close Bracket</button></div>`;
    $('#bsDoneClose').onclick = () => hideBracketScene();
  } else if (T.pendingNext) {
    const nm = T.pendingNext;
    const hasHuman = isHumanId(nm.a) || isHumanId(nm.b);
    const bothHuman = isHumanId(nm.a) && isHumanId(nm.b);
    const modeTag = bothHuman ? '<span class="bm-tag hum">🔒 Blind Pass &amp; Play</span>' : hasHuman ? '<span class="bm-tag hum">👤 Human vs AI</span>' : '';
    const autoText = !hasHuman && $('#bsAutoAi').checked && T.gateCountdown > 0 ? `START NOW (${T.gateCountdown}s)` : 'PLAY MATCH';
    spot.innerHTML = `
      <div class="bs-spot-info">
        <span class="bs-pill">${esc(nm.roundLabel || 'Next Match')}</span>
        <span class="bs-matchup">
          <span class="bs-side r"><span class="dot"></span>${logoImg(nm.a)}${esc(modelLabel(nm.a))}</span>
          <span class="bs-vs">VS</span>
          <span class="bs-side b"><span class="dot"></span>${logoImg(nm.b)}${esc(modelLabel(nm.b))}</span>
        </span>
        ${modeTag}
      </div>
      <div class="bs-spot-cta">
        <button class="btn primary bs-go" id="bsGoMatch">${esc(autoText)}</button>
      </div>`;
    $('#bsGoMatch').onclick = () => {
      if (T.gateTimer) { clearInterval(T.gateTimer); T.gateTimer = null; }
      if (T.gateResolve) { const r = T.gateResolve; T.gateResolve = null; r('go'); }
    };
  } else if (T.now) {
    spot.innerHTML = `
      <div class="bs-spot-info">
        <span class="bs-pill">${T.awaitingHuman ? 'ARMY SETUP' : 'LIVE BATTLE'}</span>
        <span class="bs-matchup">${esc(T.now)}</span>
      </div>
      <div class="bs-spot-cta"><button class="btn primary bs-go" id="bsBackArena">Back to Arena</button></div>`;
    $('#bsBackArena').onclick = () => hideBracketScene();
  } else {
    spot.innerHTML = `<div class="bs-spot-info"><span class="bs-pill">${T.stop ? 'STOPPED' : 'COMPLETE'}</span></div>`;
  }

  // Bracket Tree or Round Robin Grid
  const tree = $('#bsTree');
  const svg = $('#bsLines');
  if (T.bracket) {
    const cols = bracketColumns(T.bracket);
    const renderCols = (rounds) => `<div class="bs-cols">${rounds.map((ms) => {
      const label = ms[0]?.roundLabel || '';
      return `<div class="bs-col"><div class="bs-rhd">${esc(label)}</div><div class="bs-col-body">${ms.map((m) => matchCardHtml(m, T)).join('')}</div></div>`;
    }).join('')}</div>`;

    const wbHtml = `<div><div class="bs-track-lbl">${T.format === 'de' ? '⚔ Winners Bracket (0 losses)' : '⚔ Knockout Bracket'}</div>${renderCols(cols.wb)}</div>`;
    const lbHtml = cols.lb.length ? `<div><div class="bs-track-lbl lb">🔥 Losers Bracket (1 loss — elimination)</div>${renderCols(cols.lb)}</div>` : '';
    const gfHtml = cols.gf.length ? `
      <div class="bs-gf-col">
        <div class="bs-track-lbl gf">👑 Grand Finals</div>
        ${cols.gf.map((m) => matchCardHtml(m, T)).join('')}
      </div>` : '';

    tree.innerHTML = `<div class="bs-main-tracks">${wbHtml}${lbHtml}</div>${gfHtml}`;
    requestAnimationFrame(() => drawBracketLines(T));
  } else {
    svg.innerHTML = '';
    const rows = [...T.table.values()].sort((a, b) => b.pts - a.pts || b.w - a.w);
    const sched = (T.schedule || []).map((m, idx) => {
      const isNext = T.nextMatchId === m.id;
      const isLive = T.liveMatchId === m.id;
      const cls = isNext || isLive ? 'next' : m.status === 'done' ? 'done' : '';
      const badge = isLive ? '⚔ LIVE' : isNext ? '▶ NEXT' : m.status === 'done' ? (m.winner ? `${modelLabel(m.winner)} wins` : 'Draw') : `#${idx + 1}`;
      return `<div class="bs-srow ${cls}">
        <span>${logoImg(m.a)} ${esc(modelLabel(m.a))} <span class="muted">vs</span> ${logoImg(m.b)} ${esc(modelLabel(m.b))}</span>
        <span class="muted">${esc(badge)}</span>
      </div>`;
    }).join('');
    tree.innerHTML = `
      <div class="bs-rr-grid">
        <div class="bs-panel">
          <h3>Standings</h3>
          <table class="board"><tr><th>#</th><th>Competitor</th><th>W</th><th>L</th><th>D</th><th>Pts</th></tr>
            ${rows.map((r, i) => `<tr><td>${i + 1}</td><td>${logoImg(r.id)} ${esc(modelLabel(r.id))}</td><td>${r.w}</td><td>${r.l}</td><td>${r.d}</td><td><b>${r.pts}</b></td></tr>`).join('')}
          </table>
        </div>
        <div class="bs-panel">
          <h3>Match Schedule</h3>
          <div class="bs-sched">${sched}</div>
        </div>
      </div>`;
  }
}

function drawBracketLines(T) {
  const svg = $('#bsLines');
  const stage = $('#bsStage');
  if (!T?.bracket || !svg || !stage || $('#bracketScene').classList.contains('hidden')) return;
  const sRect = stage.getBoundingClientRect();
  const w = Math.max(stage.scrollWidth, stage.offsetWidth);
  const h = Math.max(stage.scrollHeight, stage.offsetHeight);
  // Compensate for any active CSS transform scale (e.g. .bs-shell pop animation)
  const sx = stage.offsetWidth ? sRect.width / stage.offsetWidth : 1;
  const sy = stage.offsetHeight ? sRect.height / stage.offsetHeight : 1;
  svg.setAttribute('width', w);
  svg.setAttribute('height', h);
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);

  const cardRect = (id) => {
    const el = stage.querySelector(`.bm-card[data-match-id="${id}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      left: (r.left - sRect.left) / sx,
      right: (r.right - sRect.left) / sx,
      top: (r.top - sRect.top) / sy,
      bottom: (r.bottom - sRect.top) / sy,
      width: r.width / sx,
      height: r.height / sy,
    };
  };

  const paths = [];
  for (const m of T.bracket.matches.values()) {
    if (!m.nextWin) continue;
    const r1 = cardRect(m.id);
    const r2 = cardRect(m.nextWin.id);
    if (!r1 || !r2) continue;
    const x1 = r1.right;
    const y1 = r1.top + r1.height / 2;
    const x2 = r2.left;
    const y2 = r2.top + r2.height * (m.nextWin.slot === 0 ? 0.30 : 0.70);
    const mx = (x1 + x2) / 2;
    const isDone = m.status === 'done';
    const isActive = T.nextMatchId === m.nextWin.id || T.liveMatchId === m.nextWin.id;
    const color = isDone ? '#1c1c22' : isActive ? '#d9a404' : '#c6ccd2';
    const width = isDone || isActive ? 2.6 : 2;
    const dash = m.status === 'bye' ? ' stroke-dasharray="5 5"' : '';
    paths.push(`<path d="M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round"${dash} />`);
  }

  // Vertical connector between Grand Finals (gf_0) and Finals Reset (gf_1)
  const gf0 = T.bracket.matches.get('gf_0');
  const gf1 = T.bracket.matches.get('gf_1');
  if (gf0 && gf1 && gf1.status !== 'skipped') {
    const r1 = cardRect('gf_0');
    const r2 = cardRect('gf_1');
    if (r1 && r2) {
      const cx = r1.left + r1.width / 2;
      const active = gf1.status === 'ready' || gf1.status === 'live' || gf1.status === 'done';
      const color = active ? '#d9a404' : '#c6ccd2';
      const dash = active ? '' : ' stroke-dasharray="5 5"';
      paths.push(`<path d="M ${cx} ${r1.bottom} L ${cx} ${r2.top}" fill="none" stroke="${color}" stroke-width="${active ? 2.8 : 2}" stroke-linecap="round"${dash} />`);
    }
  }

  svg.innerHTML = paths.join('');
}

async function waitOnBracket(T, nextMatch) {
  if (T.stop) return 'stop';
  T.nextMatchId = nextMatch.id;
  T.liveMatchId = null;
  T.pendingNext = nextMatch;
  T.now = `Up next (${nextMatch.roundLabel}): ${modelLabel(nextMatch.a)} vs ${modelLabel(nextMatch.b)}`;
  const hasHuman = isHumanId(nextMatch.a) || isHumanId(nextMatch.b);
  const autoAi = !hasHuman && $('#bsAutoAi').checked;
  T.gateCountdown = autoAi ? (T.speed >= 40 ? 1 : 3) : 0;

  showBracketScene(T);
  renderTPanel(T);

  const action = await new Promise((resolve) => {
    T.gateResolve = resolve;
    if (autoAi) {
      T.gateTimer = setInterval(() => {
        if (T.stop || !T.gateResolve) {
          clearInterval(T.gateTimer); T.gateTimer = null;
          return;
        }
        if (!$('#bsAutoAi').checked) {
          clearInterval(T.gateTimer); T.gateTimer = null;
          T.gateCountdown = 0;
          renderBracketScene(T);
          return;
        }
        T.gateCountdown--;
        const btn = $('#bsGoMatch');
        if (btn && T.gateCountdown > 0) btn.textContent = `START NOW (${T.gateCountdown}s)`;
        if (T.gateCountdown <= 0) {
          clearInterval(T.gateTimer); T.gateTimer = null;
          const r = T.gateResolve; T.gateResolve = null;
          r('go');
        }
      }, 1000);
    }
  });

  if (T.gateTimer) { clearInterval(T.gateTimer); T.gateTimer = null; }
  T.pendingNext = null;
  T.nextMatchId = null;
  if (action === 'go') hideBracketScene();
  return action;
}

async function playMatch(red, blue, roundLabel = '', matchId = null) {
  const T = state.tourney;
  if (T.stop) return null;
  if (state.mode !== 'setup') backToSetup(false);
  state.controllers = [red, blue];
  state.placements = [];
  state.replies = [null, null];
  state.blind = null;
  newMap();
  T.liveMatchId = matchId;
  T.now = `${roundLabel ? `${roundLabel}: ` : ''}${modelLabel(red)} vs ${modelLabel(blue)}`;

  const hasHuman = isHumanId(red) || isHumanId(blue);
  T.awaitingHuman = hasHuman;
  refreshControllers();
  renderTPanel(T);

  if (hasHuman) {
    setStatus(hint());
    refreshUI();
    const go = await new Promise((resolve) => { T.humanReadyResolve = resolve; });
    T.awaitingHuman = false;
    T.humanReadyResolve = null;
    if (go !== 'go' || T.stop) return null;
  }

  const aiTeams = [0, 1].filter(isAI);
  if (aiTeams.length) {
    state.mode = 'drafting';
    setStatus(aiTeams.length === 2 ? 'Both commanders are drafting blind…' : 'The AI is drafting blind…');
    refreshUI();
    await Promise.all(aiTeams.map(draftTeam));
    if (T.stop) return null;
  }

  const ended = new Promise((res) => { state.onEnd = res; });
  startBattle();
  const result = await ended;
  if (!result || T.stop) return null;
  const pauseMs = !hasHuman && T.speed >= 40 ? 850 : 2500;
  await sleep(pauseMs);
  hideBanner();
  return result;
}

function record(T, red, blue, result) {
  const row = (id) => T.table.get(id);
  const w = result.winner;
  if (w === 'draw') { row(red).d++; row(blue).d++; row(red).pts++; row(blue).pts++; }
  else {
    const [win, lose] = w === 'red' ? [red, blue] : [blue, red];
    row(win).w++; row(win).pts += 3; row(lose).l++;
  }
  T.done++;
  T.log.push(`${modelLabel(red)} vs ${modelLabel(blue)}: ${w === 'draw' ? 'draw' : modelLabel(w === 'red' ? red : blue) + ' wins'}`);
}

async function runTournament(competitors, format, speed) {
  const shuffled = competitors.slice().sort(() => Math.random() - 0.5);
  const T = {
    format, speed, stop: false, done: 0, total: 0, now: '', log: [], out: new Set(), champion: null,
    competitors: shuffled,
    bracket: null,
    schedule: null,
    awaitingHuman: false,
    humanReadyResolve: null,
    gateResolve: null,
    gateTimer: null,
    gateCountdown: 0,
    pendingNext: null,
    nextMatchId: null,
    liveMatchId: null,
    table: new Map(shuffled.map((id) => [id, { id, w: 0, l: 0, d: 0, pts: 0 }])),
  };
  state.tourney = T;
  lastTourney = T;
  const savedCtrl = state.controllers.slice();
  refreshUI();

  try {
    if (format === 'rr' || format === 'rr2') {
      const pairs = [];
      for (let i = 0; i < shuffled.length; i++) for (let j = i + 1; j < shuffled.length; j++) {
        pairs.push((i + j) % 2 ? [shuffled[i], shuffled[j]] : [shuffled[j], shuffled[i]]);
        if (format === 'rr2') pairs.push((i + j) % 2 ? [shuffled[j], shuffled[i]] : [shuffled[i], shuffled[j]]);
      }
      pairs.sort(() => Math.random() - 0.5);
      T.schedule = pairs.map(([a, b], idx) => ({ id: `rr_${idx}`, a, b, roundLabel: `Match ${idx + 1}/${pairs.length}`, status: 'pending', winner: null }));
      T.total = pairs.length;

      for (const m of T.schedule) {
        if (T.stop) break;
        const go = await waitOnBracket(T, m);
        if (go !== 'go' || T.stop) break;
        m.status = 'live';
        const res = await playMatch(m.a, m.b, m.roundLabel, m.id);
        if (!res || T.stop) break;
        record(T, m.a, m.b, res);
        m.status = 'done';
        m.winner = res.winner === 'red' ? m.a : res.winner === 'blue' ? m.b : null;
        T.liveMatchId = null;
        renderTPanel(T);
      }
      if (!T.stop) T.champion = [...T.table.values()].sort((a, b) => b.pts - a.pts || b.w - a.w)[0]?.id || null;
    } else {
      // Single Elimination ('ko') or Double Elimination ('de') using bracket.js
      T.bracket = createBracket(shuffled, format);
      while (!T.stop) {
        const m = nextReadyMatch(T.bracket);
        if (!m) break;
        const go = await waitOnBracket(T, m);
        if (go !== 'go' || T.stop) break;

        m.status = 'live';
        const res = await playMatch(m.a, m.b, m.roundLabel, m.id);
        if (!res || T.stop) break;

        record(T, m.a, m.b, res);
        let winner = res.winner === 'red' ? m.a : res.winner === 'blue' ? m.b : null;
        if (!winner) {
          if (res.survivors[0] !== res.survivors[1]) winner = res.survivors[0] > res.survivors[1] ? m.a : m.b;
          else winner = Math.random() < 0.5 ? m.a : m.b;
          T.log.push(`Draw tiebreak → ${modelLabel(winner)}`);
        }
        const loser = winner === m.a ? m.b : m.a;
        const winIdx = winner === m.a ? 0 : 1;
        const summary = `${Math.round(res.duration)}s · ${res.survivors[winIdx]} left`;
        recordMatchResult(T.bracket, m.id, winner, summary);

        if (!m.nextLose && m.id !== 'gf_0') T.out.add(loser);
        if (m.id === 'gf_0' && winner === m.a) T.out.add(loser);
        if (m.id === 'gf_0' && winner === m.b && T.bracket.matches.get('gf_1')?.status === 'ready') {
          T.log.push(`⚡ BRACKET RESET! ${modelLabel(winner)} forces Finals Reset!`);
        }
        if (m.id === 'gf_1') T.out.add(loser);
        T.liveMatchId = null;
        renderTPanel(T);
      }
      if (!T.stop) T.champion = T.bracket.champion;
    }
  } finally {
    T.now = '';
    T.awaitingHuman = false;
    T.liveMatchId = null;
    T.nextMatchId = null;
    T.pendingNext = null;
    if (T.gateTimer) { clearInterval(T.gateTimer); T.gateTimer = null; }
    state.tourney = null;
    state.controllers = savedCtrl;
    backToSetup(false);
    state.placements = [];
    state.replies = [null, null];
    refreshControllers();
    tpanelOpen = true;
    renderTPanel(T);
    if (T.champion) {
      play('win');
      showBracketScene(T);
    } else {
      hideBracketScene();
    }
  }
}

// ================================================================ boot
async function boot() {
  await preloadAssets();
  initIcons();
  newMap();
  buildPalette();
  syncSound();
  syncSpeed();
  try {
    const st = await fetch('/api/status').then((r) => r.json());
    hasKey = st.hasKey; mustReason = new Set(st.mustReason || []);
  } catch { hasKey = false; }
  try {
    catalog = await fetch('/api/models').then((r) => r.json());
    if (!Array.isArray(catalog)) catalog = [];
  } catch { catalog = []; }
  catalogById = new Map(catalog.map((m) => [m.id, m]));
  $('#modelList').innerHTML = catalog.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
  if (!settings.models || settings.modelsVersion !== MODELS_VERSION) {
    settings.models = pickDefaultModels(); settings.modelsVersion = MODELS_VERSION;
  }
  saveSettings();
  state.controllers = state.controllers.map((c) => (isHumanId(c) || settings.models.includes(c) ? c : HUMAN));
  store('ctrl', state.controllers);
  refreshControllers();
  setStatus(hint());
  resize(true);
  requestAnimationFrame(frame);
}
boot();
