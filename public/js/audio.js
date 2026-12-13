// Tiny synthesized sound effects (WebAudio, no files).
let ac = null, master = null, muted = false;
const last = {};

function ctx() {
  if (!ac) {
    ac = new (window.AudioContext || window.webkitAudioContext)();
    master = ac.createGain(); master.gain.value = 0.35; master.connect(ac.destination);
  }
  if (ac.state === 'suspended') ac.resume();
  return ac;
}

function noise(dur, { freq = 1200, q = 1, type = 'bandpass', gain = 0.5, decay = dur } = {}) {
  const a = ctx(), n = Math.floor(a.sampleRate * dur);
  const buf = a.createBuffer(1, n, a.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  const src = a.createBufferSource(); src.buffer = buf;
  const f = a.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = a.createGain(); g.gain.setValueAtTime(gain, a.currentTime); g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + decay);
  src.connect(f).connect(g).connect(master); src.start();
}

function tone(f0, f1, dur, { type = 'triangle', gain = 0.3 } = {}) {
  const a = ctx();
  const o = a.createOscillator(); o.type = type;
  o.frequency.setValueAtTime(f0, a.currentTime); o.frequency.exponentialRampToValueAtTime(f1, a.currentTime + dur);
  const g = a.createGain(); g.gain.setValueAtTime(gain, a.currentTime); g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + dur);
  o.connect(g).connect(master); o.start(); o.stop(a.currentTime + dur);
}

const SFX = {
  hit: () => noise(0.06, { freq: 2500 + Math.random() * 1500, q: 3, gain: 0.25 }),
  smash: () => { noise(0.25, { freq: 300, type: 'lowpass', gain: 0.8 }); tone(120, 50, 0.2, { gain: 0.4 }); },
  charge: () => { noise(0.15, { freq: 600, type: 'lowpass', gain: 0.6 }); },
  bow: () => tone(420 + Math.random() * 80, 180, 0.09, { gain: 0.12 }),
  throw: () => tone(300, 500, 0.12, { type: 'sine', gain: 0.1 }),
  boom: () => { noise(0.6, { freq: 400, type: 'lowpass', gain: 1 }); tone(90, 30, 0.4, { type: 'sine', gain: 0.6 }); },
  shot: () => { noise(0.12, { freq: 1800, q: 0.7, gain: 0.7 }); tone(900, 200, 0.06, { type: 'square', gain: 0.08 }); },
  die: () => tone(500 + Math.random() * 200, 120, 0.18, { type: 'sine', gain: 0.12 }),
  heal: () => tone(800, 1300, 0.12, { type: 'sine', gain: 0.05 }),
  place: () => tone(600 + Math.random() * 300, 900, 0.05, { type: 'sine', gain: 0.06 }),
  start: () => { tone(300, 600, 0.15, { type: 'square', gain: 0.08 }); setTimeout(() => tone(450, 900, 0.25, { type: 'square', gain: 0.08 }), 140); },
  win: () => [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => tone(f, f * 1.01, 0.25, { type: 'square', gain: 0.07 }), i * 120)),
};

const GAP = { hit: 55, thunk: 50, bow: 45, die: 50, place: 35, heal: 200, shot: 70, boom: 80, smash: 70, charge: 400, throw: 80 };

// ---- Freesound samples (public/sounds, fetched by `npm run sounds`). Synth above is the fallback. ----
const VOL = { hit: 0.35, thunk: 0.3, bow: 0.25, die: 0.3, place: 0.35, heal: 0.25, shot: 0.35, boom: 0.6, smash: 0.5, charge: 0.35, throw: 0.25, start: 0.5, win: 0.55 };
const samples = {}; // fx -> AudioBuffer[]
let manifest = null;

async function loadSamples() {
  try {
    manifest = await fetch('sounds/sounds.json').then((r) => (r.ok ? r.json() : null));
  } catch { manifest = null; }
}
loadSamples();

let decoding = false;
async function decodeAll() {
  if (decoding || !manifest) return;
  decoding = true;
  const a = ctx();
  await Promise.all(Object.entries(manifest).map(async ([fx, list]) => {
    const bufs = await Promise.all(list.map(async (m) => {
      try { return await a.decodeAudioData(await (await fetch('sounds/' + m.file)).arrayBuffer()); } catch { return null; }
    }));
    samples[fx] = bufs.filter(Boolean);
  }));
}

function playSample(name) {
  const list = samples[name];
  if (!list || !list.length) return false;
  const a = ctx();
  const src = a.createBufferSource();
  src.buffer = list[(Math.random() * list.length) | 0];
  src.playbackRate.value = name === 'start' || name === 'win' ? 1 : 0.9 + Math.random() * 0.2;
  const g = a.createGain(); g.gain.value = VOL[name] ?? 0.3;
  src.connect(g).connect(master); src.start();
  return true;
}

export function play(name) {
  if (muted || !name) return;
  const now = performance.now();
  if (now - (last[name] || 0) < (GAP[name] || 0)) return;
  last[name] = now;
  try {
    if (!decoding) decodeAll(); // needs a user gesture first, so start lazily
    if (playSample(name)) return;
    SFX[name === 'thunk' ? 'hit' : name]?.();
  } catch {}
}
export function setMuted(m) { muted = m; }
export function isMuted() { return muted; }
