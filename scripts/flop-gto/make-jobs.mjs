// Builds the solver job list for the "플랍 GTO" dataset.
//
//   node scripts/flop-gto/make-jobs.mjs [srpFlops=40] [threeBetFlops=80] [outDir]
//     -> scripts/flop-gto/jobs.json (git-ignored)
//
// Ranges come from our preflop model (web/public/charts/preflop-model.json, cash 6-max 100bb):
//   SRP:      opener = rfi raise frequency,   caller = vsOpen call frequency
//   3-bet pot: 3-bettor = vsOpen 3bet frequency, opener = rfi raise x vs3bet call frequency
// Flops: one fixed representative subset shared by every scenario (see flopSubset()).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
// SRP trees are 5-10x more expensive than 3-bet pot trees (deeper stacks, wider ranges), so 3-bet pots
// get more flops for the same time budget. The SRP flops are a prefix of the 3-bet pot list.
const N_SRP = Number(process.argv[2] ?? 40);
const N_3BET = Number(process.argv[3] ?? 80);
const OUT_DIR = process.argv[4] ?? path.join(os.homedir(), '.cache', 'moker-flop-gto');
const BB = 20; // chips per big blind inside the solver

const RANKS = '23456789TJQKA';
// CLASSES order of src/shared/pushfold.ts (13x13 grid, row = first rank desc; above diagonal suited)
const CLASSES = [];
for (let i = 12; i >= 0; i--)
  for (let j = 12; j >= 0; j--)
    CLASSES.push(i === j ? RANKS[i] + RANKS[j] : i > j ? RANKS[i] + RANKS[j] + 's' : RANKS[j] + RANKS[i] + 'o');

const model = JSON.parse(fs.readFileSync(path.join(root, 'web/public/charts/preflop-model.json'), 'utf8'));
const chart = (id) => {
  const c = model.find((x) => x.id === id);
  if (!c) throw new Error(`missing chart ${id}`);
  return c;
};
const freq = (id, a) => {
  const act = chart(id).actions.find((x) => x.a === a);
  if (!act) throw new Error(`${id} has no ${a}`);
  return act.f.map((x) => x / 100);
};
const mul = (x, y) => x.map((v, i) => v * y[i]);
const id = (s) => `model-cash-6-${s}-100`;

export const SCENARIOS = [
  { id: 'btn-bb', type: 'srp', opener: 'BTN', oop: 'BB', ip: 'BTN', potBb: 5.5, stackBb: 97.5,
    oopW: freq(id('vsOpen-BB-BTN'), 'call'), ipW: freq(id('rfi-BTN'), 'raise') },
  { id: 'co-bb', type: 'srp', opener: 'CO', oop: 'BB', ip: 'CO', potBb: 5.5, stackBb: 97.5,
    oopW: freq(id('vsOpen-BB-CO'), 'call'), ipW: freq(id('rfi-CO'), 'raise') },
  { id: 'utg-bb', type: 'srp', opener: 'UTG', oop: 'BB', ip: 'UTG', potBb: 5.5, stackBb: 97.5,
    oopW: freq(id('vsOpen-BB-UTG'), 'call'), ipW: freq(id('rfi-UTG'), 'raise') },
  { id: 'sb-bb', type: 'srp', opener: 'SB', oop: 'SB', ip: 'BB', potBb: 6, stackBb: 97,
    oopW: freq(id('rfi-SB'), 'raise'), ipW: freq(id('vsOpen-BB-SB'), 'call') },
  { id: 'btn3b-co', type: '3bet', opener: 'CO', threeBettor: 'BTN', oop: 'CO', ip: 'BTN', potBb: 16.5, stackBb: 92.5,
    oopW: mul(freq(id('rfi-CO'), 'raise'), freq(id('vs3bet-CO-BTN'), 'call')), ipW: freq(id('vsOpen-BTN-CO'), '3bet') },
  { id: 'bb3b-btn', type: '3bet', opener: 'BTN', threeBettor: 'BB', oop: 'BB', ip: 'BTN', potBb: 20.5, stackBb: 90,
    oopW: freq(id('vsOpen-BB-BTN'), '3bet'), ipW: mul(freq(id('rfi-BTN'), 'raise'), freq(id('vs3bet-BTN-BB'), 'call')) },
];

const comboCount = (c) => (c.length === 2 ? 6 : c[2] === 's' ? 4 : 12);
export const combos = (w) => w.reduce((t, x, i) => t + x * comboCount(CLASSES[i]), 0);
const rangeStr = (w) =>
  CLASSES.map((c, i) => (w[i] > 0 ? `${c}:${Math.min(1, w[i]).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}` : ''))
    .filter(Boolean)
    .join(',');

// ---------------------------------------------------------------- flop subset
// All 22100 flops grouped by suit isomorphism (1755 classes, weight = number of raw flops). Sorted by
// texture (rainbow / two-tone / monotone, then paired, then ranks high -> low) and sampled systematically
// by weight, so the subset keeps the real proportions of every texture and high card.
function flopClasses() {
  const map = new Map();
  for (let a = 0; a < 52; a++)
    for (let b = a + 1; b < 52; b++)
      for (let c = b + 1; c < 52; c++) {
        const cards = [a, b, c].map((x) => ({ r: x >> 2, s: x & 3 })).sort((x, y) => y.r - x.r || x.s - y.s);
        // canonical: relabel suits in order of first appearance (after sorting by rank, then by suit-count pattern)
        const ranks = cards.map((x) => x.r);
        const suitPattern = (() => {
          // try every suit relabelling, keep the lexicographically smallest
          let best = null;
          for (const perm of PERMS) {
            const s = cards.map((x) => perm[x.s]);
            // order cards with equal ranks by suit for a stable key
            const pairs = ranks.map((r, i) => [r, s[i]]).sort((x, y) => y[0] - x[0] || x[1] - y[1]);
            const key = pairs.map((p) => p.join('.')).join('|');
            if (best === null || key < best) best = key;
          }
          return best;
        })();
        const e = map.get(suitPattern);
        if (e) e.w++;
        else map.set(suitPattern, { key: suitPattern, w: 1 });
      }
  return [...map.values()].map((e) => {
    const cards = e.key.split('|').map((p) => p.split('.').map(Number));
    const suits = new Set(cards.map((c) => c[1])).size;
    const rs = cards.map((c) => c[0]);
    const paired = new Set(rs).size < 3;
    const SUIT_CH = 'shdc';
    const str = cards.map(([r, s]) => RANKS[r] + SUIT_CH[s]).join('');
    return { str, w: e.w, ranks: rs, texture: suits === 3 ? 0 : suits === 2 ? 1 : 2, paired };
  });
}
const PERMS = (() => {
  const out = [];
  const rec = (p, rest) => (rest.length ? rest.forEach((x, i) => rec([...p, x], rest.filter((_, k) => k !== i))) : out.push(p));
  rec([], [0, 1, 2, 3]);
  return out;
})();

export function flopSubset(n, pinned) {
  const all = flopClasses().sort(
    (x, y) => x.texture - y.texture || Number(x.paired) - Number(y.paired) || y.ranks[0] - x.ranks[0] || y.ranks[1] - x.ranks[1] || y.ranks[2] - x.ranks[2] || (x.str < y.str ? -1 : 1),
  );
  const total = all.reduce((t, f) => t + f.w, 0); // 22100
  const iso = (s) => all.find((f) => f.str === canon(s))?.str;
  const pins = pinned.map((p) => {
    const s = iso(p);
    if (!s) throw new Error(`bad pinned flop ${p}`);
    return s;
  });
  const picked = [];
  const stride = total / n;
  let cum = 0, k = 0;
  for (const f of all) {
    cum += f.w;
    while (k < n && (k + 0.5) * stride < cum) {
      if (!picked.includes(f.str)) picked.push(f.str);
      k++;
    }
  }
  // spread order: bit-reversed index, so any prefix (a first batch) is itself spread over all textures
  const bits = Math.ceil(Math.log2(picked.length));
  const rev = (i) => parseInt(i.toString(2).padStart(bits, '0').split('').reverse().join(''), 2);
  const order = picked.map((s, i) => ({ s, r: rev(i) })).sort((a, b) => a.r - b.r).map((x) => x.s);
  // the pinned flops replace the sampled flop closest to them (same texture group), so the count stays n
  const out = [...pins];
  for (const s of order) if (!out.includes(s) && out.length < n) out.push(s);
  return { flops: out, all, total };
}
function canon(s) {
  const cards = s.match(/../g).map((c) => ({ r: RANKS.indexOf(c[0].toUpperCase()), s: 'shdc'.indexOf(c[1].toLowerCase()) }));
  let best = null;
  for (const perm of PERMS) {
    const pairs = cards.map((x) => [x.r, perm[x.s]]).sort((x, y) => y[0] - x[0] || x[1] - y[1]);
    const key = pairs.map((p) => RANKS[p[0]] + 'shdc'[p[1]]).join('');
    // compare in the same encoding as flopClasses (numeric key)
    const nk = pairs.map((p) => p.join('.')).join('|');
    if (best === null || nk < best.nk) best = { nk, key };
  }
  return best.key;
}

export const PINNED = ['As7h2d', 'Ks7h2d', '7s6s5h', 'Ts9s8h'];

export const SETTINGS = {
  flop_bet: '33%, 75%',
  flop_raise: '3x',
  turn_bet: '66%',
  turn_raise: '3x',
  river_bet: '66%',
  river_raise: '3x',
  add_allin_threshold: 1.5,
  force_allin_threshold: 0.15,
  merging_threshold: 0.1,
  target_pct: 0.5,
  max_iters: 1000,
  max_mem_mb: 3000,
  max_mem_compressed_mb: 6000,
  lead_min: 0.05,
};

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { flops } = flopSubset(Math.max(N_SRP, N_3BET), PINNED);
  const jobs = [];
  // round-robin over scenarios: a stopped run leaves every scenario with about the same number of flops
  for (const [k, f] of flops.entries())
    for (const s of SCENARIOS)
      if (k < (s.type === 'srp' ? N_SRP : N_3BET)) jobs.push({ scenario: s.id, flop: f, oop_range: rangeStr(s.oopW), ip_range: rangeStr(s.ipW), pot: Math.round(s.potBb * BB), stack: Math.round(s.stackBb * BB), bb: BB });
  const file = { out_dir: OUT_DIR, settings: SETTINGS, jobs };
  fs.writeFileSync(path.join(here, 'jobs.json'), JSON.stringify(file, null, 1));
  for (const s of SCENARIOS) console.log(`${s.id.padEnd(9)} OOP ${s.oop} ${combos(s.oopW).toFixed(0)} combos, IP ${s.ip} ${combos(s.ipW).toFixed(0)} combos`);
  const tex = (f) => (new Set(f.match(/../g).map((c) => c[1])).size === 3 ? 'r' : new Set(f.match(/../g).map((c) => c[1])).size === 2 ? 't' : 'm');
  const cnt = flops.reduce((m, f) => ((m[tex(f)] = (m[tex(f)] ?? 0) + 1), m), {});
  console.log(`${flops.length} flops (SRP ${N_SRP}, 3-bet ${N_3BET}) = ${jobs.length} jobs -> ${OUT_DIR}`);
  console.log('textures', cnt, 'paired', flops.filter((f) => new Set(f.match(/../g).map((c) => c[0])).size < 3).length);
  console.log(flops.join(' '));
}
