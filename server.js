// AI War Simulator server: static files + OpenRouter proxy + results log. Zero dependencies (Node 18+).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPrompt, parseArmy, DEFAULT_BUDGET, CATALOG, BUY_ORDER } from './public/js/units.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const RESULTS = path.join(DATA, 'results.jsonl');

// --- tiny .env loader ---
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch {}

const PORT = +process.env.PORT || 5177;
const MOCK = () => process.env.MOCK_AI === '1';
const KEY = () => process.env.OPENROUTER_API_KEY || (MOCK() ? 'mock' : '');

// Offline fake commander: random army, no API call. Run with MOCK_AI=1.
function mockReply(budget) {
  const lines = [];
  let left = budget;
  for (const k of BUY_ORDER.slice().sort(() => Math.random() - 0.5).slice(0, 3 + (Math.random() * 3) | 0)) {
    const u = CATALOG[k];
    const n = Math.min(u.max || 999, Math.floor((left * (0.25 + Math.random() * 0.4)) / u.cost));
    if (n > 0) { lines.push(`${u.code} ${n} ${'fmb'[(Math.random() * 3) | 0]} ${(Math.random() * 4) | 0}`); left -= n * u.cost; }
  }
  return { text: lines.join('\n'), usage: { prompt_tokens: 0, completion_tokens: 0, cost: 0 } };
}
const OR = 'https://openrouter.ai/api/v1';

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon' };

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 1e6) throw new Error('body too large'); }
  return s ? JSON.parse(s) : {};
}

let modelCache = null, modelCacheAt = 0;
async function listModels() {
  if (modelCache && Date.now() - modelCacheAt < 3600e3) return modelCache;
  const r = await fetch(`${OR}/models`);
  const j = await r.json();
  modelCache = (j.data || []).map((m) => ({ id: m.id, name: m.name, created: m.created, prompt: m.pricing?.prompt, completion: m.pricing?.completion }));
  modelCacheAt = Date.now();
  return modelCache;
}

async function callModel(model, prompt, { maxTokens, reasoning }) {
  if (MOCK()) { await new Promise((r) => setTimeout(r, 600)); return mockReply(+prompt.match(/\$(\d+)/)[1]); }
  const body = { model, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens, temperature: 0.8, usage: { include: true } };
  if (reasoning === 'off') body.reasoning = { enabled: false };
  else if (reasoning && reasoning !== 'default') body.reasoning = { effort: reasoning, exclude: true };
  const r = await fetch(`${OR}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY()}`, 'Content-Type': 'application/json', 'HTTP-Referer': 'http://localhost', 'X-Title': 'AI War Simulator' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw Object.assign(new Error(j.error?.message || `HTTP ${r.status}`), { status: r.status });
  const c = j.choices?.[0];
  return { text: c?.message?.content || '', finish: c?.finish_reason, usage: j.usage || null };
}

// Models whose OpenRouter endpoint refuses reasoning:off. Learned at runtime, saved so we skip the failing call next time.
const QUIRKS = path.join(DATA, 'must-reason.json');
const mustReason = new Set((() => { try { return JSON.parse(fs.readFileSync(QUIRKS, 'utf8')); } catch { return []; } })());
const REASONING_CEILING = 4000; // only billed for tokens actually used; minimal-effort thinkers need ~50-1500

async function draft({ model, opponent, budget = DEFAULT_BUDGET, maxTokens = 400, reasoning = 'off', mapDesc = 'open field' }) {
  if (!KEY()) throw new Error('OPENROUTER_API_KEY missing in .env');
  const prompt = buildPrompt(opponent || 'an unknown opponent', budget, String(mapDesc).slice(0, 300));
  const usage = { prompt_tokens: 0, completion_tokens: 0, reasoning_tokens: 0, cost: 0 };
  const add = (u) => {
    if (!u) return;
    usage.prompt_tokens += u.prompt_tokens || 0; usage.completion_tokens += u.completion_tokens || 0;
    usage.reasoning_tokens += u.completion_tokens_details?.reasoning_tokens || 0; usage.cost += u.cost || 0;
  };
  const tries = [];
  if (reasoning === 'off' && !mustReason.has(model)) tries.push({ maxTokens, reasoning: 'off' });
  tries.push({ maxTokens: Math.max(maxTokens, REASONING_CEILING), reasoning: reasoning === 'off' ? 'minimal' : reasoning });
  let res = null, lastErr = null;
  for (const opt of tries) {
    try {
      res = await callModel(model, prompt, opt);
      add(res.usage);
      const parsed = parseArmy(res.text, budget);
      if (parsed.army.length) return { ...parsed, raw: res.text.trim(), usage, reasoning: opt.reasoning, prompt };
      lastErr = new Error(res.finish === 'length' ? 'Ran out of tokens before answering' : 'Could not parse army from reply');
      break; // a real but unusable answer: don't pay for a second one
    } catch (e) {
      lastErr = e;
      if (/mandatory|cannot be disabled/i.test(e.message)) {
        mustReason.add(model);
        fs.mkdirSync(DATA, { recursive: true });
        fs.writeFileSync(QUIRKS, JSON.stringify([...mustReason], null, 1));
      }
    }
  }
  return { army: [], spent: 0, raw: (res?.text || '').trim(), usage, error: lastErr?.message || 'failed', prompt };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/status') return send(res, 200, { hasKey: !!KEY(), mustReason: [...mustReason] });
    if (url.pathname === '/api/models') return send(res, 200, await listModels());
    if (url.pathname === '/api/prompt') return send(res, 200, { prompt: buildPrompt(url.searchParams.get('opponent') || 'OPPONENT', +url.searchParams.get('budget') || DEFAULT_BUDGET, url.searchParams.get('map') || 'open field') });
    if (url.pathname === '/api/draft' && req.method === 'POST') return send(res, 200, await draft(await readBody(req)));
    if (url.pathname === '/api/results' && req.method === 'POST') {
      const rec = await readBody(req);
      if (MOCK()) return send(res, 200, { ok: true, skipped: 'mock mode' }); // keep fake battles out of the real leaderboard
      fs.mkdirSync(DATA, { recursive: true });
      fs.appendFileSync(RESULTS, JSON.stringify({ ...rec, ts: new Date().toISOString() }) + '\n');
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/results') {
      let rows = [];
      try { rows = fs.readFileSync(RESULTS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch {}
      return send(res, 200, rows);
    }
    // static
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const file = path.normalize(path.join(PUBLIC, p));
    if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'forbidden' });
    fs.readFile(file, (err, buf) => {
      if (err) return send(res, 404, { error: 'not found' });
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(buf);
    });
  } catch (e) {
    send(res, 500, { error: e.message });
  }
});

server.listen(PORT, () => console.log(`AI War Simulator running at http://localhost:${PORT}  (OpenRouter key: ${MOCK() ? 'MOCK MODE' : KEY() ? 'yes' : 'MISSING'})`));
