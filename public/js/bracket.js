// Pure Tournament Bracket Engine: Single Elimination (ko) & Double Elimination (de).
// Handles any competitor count N >= 2 with balanced seeding, automatic bye propagation,
// Losers Bracket dropdowns, and true Grand Finals Bracket Reset. Zero DOM dependencies.

export const BYE = '__BYE__';

// Standard balanced bracket seed order of length P (power of 2) so top seeds get R1 byes
// and no two byes ever face each other when N > P/2.
function seedOrder(P) {
  let order = [0, 1];
  while (order.length < P) {
    const next = [];
    const sum = order.length * 2 - 1;
    for (const s of order) {
      next.push(s);
      next.push(sum - s);
    }
    order = next;
  }
  return order;
}

function wbRoundLabel(r, totalRounds, isDE) {
  const fromEnd = totalRounds - 1 - r;
  if (fromEnd === 0) return isDE ? 'Winners Final' : 'Final';
  if (fromEnd === 1) return isDE ? 'Winners Semis' : 'Semifinals';
  if (fromEnd === 2) return isDE ? 'Winners Quarters' : 'Quarterfinals';
  return isDE ? `Winners R${r + 1}` : `Round ${r + 1}`;
}

function lbRoundLabel(lr, totalLbRounds) {
  const fromEnd = totalLbRounds - 1 - lr;
  if (fromEnd === 0) return 'Losers Final';
  if (fromEnd === 1) return 'Losers Semis';
  return `Losers R${lr + 1}`;
}

export function createBracket(competitors, format = 'de') {
  const list = competitors.slice();
  const N = list.length;
  if (N < 2) throw new Error('Need at least 2 competitors');

  const matches = new Map();
  const add = (m) => {
    const full = {
      id: m.id,
      section: m.section, // 'wb' | 'lb' | 'gf'
      round: m.round,
      roundLabel: m.roundLabel || '',
      slot: m.slot,
      orderKey: m.orderKey ?? 0,
      a: m.a ?? null,
      b: m.b ?? null,
      winner: null,
      loser: null,
      nextWin: m.nextWin ?? null,   // { id, slot: 0 | 1 }
      nextLose: m.nextLose ?? null, // { id, slot: 0 | 1 }
      conditional: !!m.conditional, // true for Grand Finals Reset
      status: m.conditional ? 'conditional' : 'pending', // pending | ready | live | done | bye | skipped | conditional
      summary: null, // optional short result string e.g. "28s · 12 left"
    };
    matches.set(full.id, full);
    return full;
  };

  // Next power of 2 >= N
  let P = 2;
  let k = 1;
  while (P < N) { P *= 2; k++; }
  const seeds = seedOrder(P).map((idx) => (idx < N ? list[idx] : BYE));

  if (format === 'ko') {
    // Single Elimination
    for (let r = 0; r < k; r++) {
      const count = P >> (r + 1);
      for (let i = 0; i < count; i++) {
        const id = `wb_${r}_${i}`;
        const nextWin = r < k - 1 ? { id: `wb_${r + 1}_${i >> 1}`, slot: i % 2 } : null;
        add({
          id, section: 'wb', round: r, roundLabel: wbRoundLabel(r, k, false),
          slot: i, orderKey: r * 100 + i,
          a: r === 0 ? seeds[i * 2] : null,
          b: r === 0 ? seeds[i * 2 + 1] : null,
          nextWin,
        });
      }
    }
    const bracket = { format, competitors: list, matches, wbRounds: k, lbRounds: 0, champion: null, finalId: `wb_${k - 1}_0` };
    propagate(bracket);
    return bracket;
  }

  // Double Elimination ('de')
  if (N === 2) {
    // Clean 2-player Double Elimination: WB Match -> Grand Finals -> Reset (if needed)
    add({
      id: 'wb_0_0', section: 'wb', round: 0, roundLabel: 'Winners Final', slot: 0, orderKey: 0,
      a: list[0], b: list[1],
      nextWin: { id: 'gf_0', slot: 0 },
      nextLose: { id: 'gf_0', slot: 1 },
    });
    add({
      id: 'gf_0', section: 'gf', round: 0, roundLabel: 'Grand Finals', slot: 0, orderKey: 100,
    });
    add({
      id: 'gf_1', section: 'gf', round: 1, roundLabel: 'Finals Reset', slot: 0, orderKey: 200,
      conditional: true,
    });
    const bracket = { format: 'de', competitors: list, matches, wbRounds: 1, lbRounds: 0, champion: null, finalId: 'gf_0' };
    propagate(bracket);
    return bracket;
  }

  // General Double Elimination for N >= 3 (P >= 4, k >= 2)
  const lbRounds = 2 * (k - 1);

  // 1) Create Losers Bracket nodes first so WB nodes can wire nextLose cleanly
  for (let lr = 0; lr < lbRounds; lr++) {
    // Match count in LB round lr: P/4 for lr=0,1; P/8 for lr=2,3; ...; 1 for last two
    const count = P >> (Math.floor(lr / 2) + 2);
    const isDropRound = lr % 2 === 1;
    for (let i = 0; i < count; i++) {
      const id = `lb_${lr}_${i}`;
      let nextWin;
      if (lr === lbRounds - 1) {
        nextWin = { id: 'gf_0', slot: 1 };
      } else if (isDropRound) {
        // After a drop-in round, pairs halve into the next LB-internal round
        nextWin = { id: `lb_${lr + 1}_${i >> 1}`, slot: i % 2 };
      } else {
        // After an LB-internal round, winner advances to slot 0 of same-size drop-in round
        nextWin = { id: `lb_${lr + 1}_${i}`, slot: 0 };
      }
      // Interleave orderKey cleanly between WB rounds so bracket progresses evenly
      const stage = lr === 0 ? 15 : (Math.floor((lr + 1) / 2) * 100 + (isDropRound ? 35 : 65));
      add({
        id, section: 'lb', round: lr, roundLabel: lbRoundLabel(lr, lbRounds),
        slot: i, orderKey: stage + i * 0.01,
        nextWin,
      });
    }
  }

  // 2) Create Winners Bracket nodes & wire losers into Losers Bracket
  for (let r = 0; r < k; r++) {
    const count = P >> (r + 1);
    for (let i = 0; i < count; i++) {
      const id = `wb_${r}_${i}`;
      const nextWin = r < k - 1
        ? { id: `wb_${r + 1}_${i >> 1}`, slot: i % 2 }
        : { id: 'gf_0', slot: 0 };

      let nextLose;
      if (r === 0) {
        // WB Round 0 losers pair up into LB Round 0
        nextLose = { id: `lb_0_${i >> 1}`, slot: i % 2 };
      } else {
        // WB Round r (r >= 1) losers drop into slot 1 of LB round (2*r - 1)
        // Reverse order on odd WB rounds to avoid quick rematches!
        const targetIdx = r % 2 === 1 ? (count - 1 - i) : i;
        nextLose = { id: `lb_${2 * r - 1}_${targetIdx}`, slot: 1 };
      }

      add({
        id, section: 'wb', round: r, roundLabel: wbRoundLabel(r, k, true),
        slot: i, orderKey: r * 100 + i * 0.01,
        a: r === 0 ? seeds[i * 2] : null,
        b: r === 0 ? seeds[i * 2 + 1] : null,
        nextWin,
        nextLose,
      });
    }
  }

  // 3) Grand Finals + Conditional Bracket Reset
  add({
    id: 'gf_0', section: 'gf', round: 0, roundLabel: 'Grand Finals', slot: 0,
    orderKey: k * 100 + 50,
  });
  add({
    id: 'gf_1', section: 'gf', round: 1, roundLabel: 'Finals Reset', slot: 0,
    orderKey: k * 100 + 100,
    conditional: true,
  });

  const bracket = { format: 'de', competitors: list, matches, wbRounds: k, lbRounds, champion: null, finalId: 'gf_0' };
  propagate(bracket);
  return bracket;
}

function assignSlot(bracket, target, player) {
  if (!target) return;
  const m = bracket.matches.get(target.id);
  if (!m) return;
  if (target.slot === 0) m.a = player;
  else m.b = player;
}

// Automatically resolve BYE matches & promote ready matches until stable
export function propagate(bracket) {
  let changed = true;
  while (changed) {
    changed = false;
    for (const m of bracket.matches.values()) {
      if (m.status === 'done' || m.status === 'bye' || m.status === 'skipped' || m.status === 'live') continue;
      if (m.conditional && m.status === 'conditional') continue;
      if (m.a !== null && m.b !== null) {
        if (m.a === BYE || m.b === BYE) {
          m.status = 'bye';
          if (m.a === BYE && m.b === BYE) {
            m.winner = BYE;
            m.loser = BYE;
          } else {
            m.winner = m.a === BYE ? m.b : m.a;
            m.loser = BYE;
          }
          assignSlot(bracket, m.nextWin, m.winner);
          assignSlot(bracket, m.nextLose, m.loser);
          changed = true;
        } else if (m.status !== 'ready') {
          m.status = 'ready';
          changed = true;
        }
      }
    }
  }
}

export function nextReadyMatch(bracket) {
  if (bracket.champion) return null;
  let best = null;
  for (const m of bracket.matches.values()) {
    if (m.status === 'ready') {
      if (!best || m.orderKey < best.orderKey) best = m;
    }
  }
  return best;
}

export function recordMatchResult(bracket, matchId, winnerId, summary = '') {
  const m = bracket.matches.get(matchId);
  if (!m) return;
  const loserId = winnerId === m.a ? m.b : m.a;
  m.winner = winnerId;
  m.loser = loserId;
  m.status = 'done';
  m.summary = summary;

  if (bracket.format === 'de' && m.id === 'gf_0') {
    const reset = bracket.matches.get('gf_1');
    if (winnerId === m.a) {
      // Undefeated WB Champion wins immediately!
      if (reset) reset.status = 'skipped';
      bracket.champion = winnerId;
    } else {
      // LB Champion wins Match 1 -> TRIGGER TRUE BRACKET RESET!
      if (reset) {
        reset.a = m.a;
        reset.b = m.b;
        reset.status = 'ready';
        bracket.finalId = 'gf_1';
      } else {
        bracket.champion = winnerId;
      }
    }
    return;
  }

  if (bracket.format === 'de' && m.id === 'gf_1') {
    bracket.champion = winnerId;
    return;
  }

  if (bracket.format === 'ko' && !m.nextWin) {
    bracket.champion = winnerId;
    return;
  }

  assignSlot(bracket, m.nextWin, winnerId);
  assignSlot(bracket, m.nextLose, loserId);
  propagate(bracket);
}

// Count total real (non-bye) matches played + remaining (note: DE reset adds +1 if triggered)
export function bracketProgress(bracket) {
  let done = 0, playable = 0;
  for (const m of bracket.matches.values()) {
    if (m.status === 'bye' || m.status === 'skipped' || m.status === 'conditional') continue;
    playable++;
    if (m.status === 'done') done++;
  }
  return { done, total: playable };
}

// Helper: get ordered rounds for visual rendering
export function bracketColumns(bracket) {
  const wb = Array.from({ length: bracket.wbRounds }, () => []);
  const lb = Array.from({ length: bracket.lbRounds }, () => []);
  const gf = [];
  for (const m of bracket.matches.values()) {
    if (m.section === 'wb') wb[m.round].push(m);
    else if (m.section === 'lb') lb[m.round].push(m);
    else gf.push(m);
  }
  for (const col of wb) col.sort((a, b) => a.slot - b.slot);
  for (const col of lb) col.sort((a, b) => a.slot - b.slot);
  gf.sort((a, b) => a.round - b.round);
  return { wb, lb, gf };
}
