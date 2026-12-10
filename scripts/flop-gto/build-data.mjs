// Packs the solver results into the small files the app loads.
//
//   node scripts/flop-gto/build-data.mjs [outDir]
//     reads  <outDir>/<scenario>/<flop>.json   (written by the Rust driver; default ~/.cache/moker-flop-gto)
//     writes web/public/charts/flop-gto/<scenario>.json + index.json
//
// Can be re-run at any time while the solver is still running: it packs whatever is finished.
//
// Combo order (must match spotCombos() in src/shared/flopGto.ts): card id = 4*rank + suit
// (rank 2..A = 0..12, suit c,d,h,s = 0..3); for lo = 0..51, hi = lo+1..51, skip board cards and
// hands whose preflop weight is 0. A combo is written high card first ("AsKd").
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIOS, SETTINGS, combos as rangeCombos } from './make-jobs.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const IN = process.argv[2] ?? path.join(os.homedir(), '.cache', 'moker-flop-gto');
const OUT = path.join(root, 'web/public/charts/flop-gto');

const RANKS = '23456789TJQKA';
const SUITS = 'cdhs';
const CLASSES = [];
for (let i = 12; i >= 0; i--)
  for (let j = 12; j >= 0; j--)
    CLASSES.push(i === j ? RANKS[i] + RANKS[j] : i > j ? RANKS[i] + RANKS[j] + 's' : RANKS[j] + RANKS[i] + 'o');
const cardStr = (id) => RANKS[id >> 2] + SUITS[id & 3];
const cardId = (s) => RANKS.indexOf(s[0]) * 4 + SUITS.indexOf(s[1]);
const classOf = (hi, lo) => {
  const a = hi >> 2, b = lo >> 2;
  if (a === b) return RANKS[a] + RANKS[b];
  const [x, y] = a > b ? [a, b] : [b, a];
  return RANKS[x] + RANKS[y] + ((hi & 3) === (lo & 3) ? 's' : 'o');
};

/** Preflop weights in percent with 2 decimals; anything the solver saw as > 0 stays > 0. */
const pct = (w) => w.map((x) => (x <= 0 ? 0 : Math.max(0.01, Math.round(x * 10000) / 100)));

function spotCombos(weights169, board) {
  const dead = new Set(board.map(cardId));
  const out = [];
  for (let lo = 0; lo < 52; lo++)
    for (let hi = lo + 1; hi < 52; hi++) {
      if (dead.has(lo) || dead.has(hi)) continue;
      if (weights169[CLASSES.indexOf(classOf(hi, lo))] > 0) out.push(cardStr(hi) + cardStr(lo));
    }
  return out;
}

/** Integer percents that sum to exactly 100 (largest remainder). */
function round100(fs) {
  const s = fs.reduce((t, x) => t + x, 0) || 1;
  const raw = fs.map((x) => (x / s) * 100);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((t, x) => t + x, 0);
  const order = raw.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0; k++, left--) out[order[k % order.length][1]]++;
  return out;
}

const r2 = (x) => Math.round(x * 100) / 100;

function packNode(raw, n, combos, rawHands, bb) {
  const player = raw.player === 0 ? 'oop' : 'ip';
  const idx = new Map(rawHands.map((h, i) => [h, i]));
  const acts = raw.actions.map((a) => {
    const o = { a: a.kind };
    if (a.amount) {
      o.bb = r2(a.amount / bb);
      if (a.kind === 'bet') o.pct = Math.round((a.amount / raw.pot) * 100);
    }
    return o;
  });
  const f = [];
  const r = [];
  let partialReach = false;
  for (const c of combos) {
    const i = idx.get(c);
    if (i === undefined) throw new Error(`combo ${c} missing from solver output`);
    f.push(...round100(raw.strategy.map((s) => s[i])));
    r.push(raw.reach[i]);
  }
  const node = {
    id: raw.id, p: player, pot: r2(raw.pot / bb), call: r2(raw.to_call / bb), acts,
    agg: round100(raw.agg),
    f,
  };
  // reach differs from the preflop weight only after the player's own flop action (check -> facing a bet)
  if (raw.id.startsWith('c')) node.r = r.map((x, k) => Math.round((x / n[k]) * 100));
  return node;
}

fs.mkdirSync(OUT, { recursive: true });
const index = { v: 1, settings: describeSettings(), scenarios: [] };
for (const sc of SCENARIOS) {
  const dir = path.join(IN, sc.id);
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];
  const w = { oop: pct(sc.oopW), ip: pct(sc.ipW) };
  const spots = [];
  let bbChips = 20;
  for (const file of files) {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    bbChips = raw.bb;
    const board = raw.flop.match(/../g);
    const combos = { oop: spotCombos(w.oop, board), ip: spotCombos(w.ip, board) };
    for (const [k, p] of [['oop', 0], ['ip', 1]]) {
      if (combos[k].length !== raw.hands[p].length) throw new Error(`${sc.id}/${raw.flop}: ${k} has ${raw.hands[p].length} hands, expected ${combos[k].length}`);
    }
    // preflop weight of each combo, in the same order, to turn reach into "share of the combo that got here"
    const pw = (p) => {
      const m = new Map(raw.hands[p].map((h, i) => [h, raw.weights[p][i]]));
      return combos[p ? 'ip' : 'oop'].map((c) => m.get(c));
    };
    const nodes = raw.nodes.map((nd) => packNode(nd, pw(nd.player), combos[nd.player ? 'ip' : 'oop'], raw.hands[nd.player], raw.bb));
    spots.push({ flop: raw.flop, expl: Math.round(raw.exploitability_pct * 1000) / 1000, nodes });
  }
  // keep the flops in the representative order the jobs were made in
  const jobsFile = path.join(here, 'jobs.json');
  if (fs.existsSync(jobsFile)) {
    const order = JSON.parse(fs.readFileSync(jobsFile, 'utf8')).jobs.filter((j) => j.scenario === sc.id).map((j) => j.flop);
    spots.sort((a, b) => order.indexOf(a.flop) - order.indexOf(b.flop));
  }
  const data = {
    v: 1,
    id: sc.id,
    type: sc.type,
    oop: sc.oop,
    ip: sc.ip,
    opener: sc.opener,
    threeBettor: sc.threeBettor,
    openSize: sc.opener === 'SB' ? 3 : 2.5,
    threeBetSize: sc.type === '3bet' ? (sc.threeBettor === 'BB' || sc.threeBettor === 'SB' ? 10 : 7.5) : undefined,
    pot: sc.potBb,
    stack: sc.stackBb,
    ranges: w,
    combos: { oop: Math.round(rangeCombos(sc.oopW)), ip: Math.round(rangeCombos(sc.ipW)) },
    bbChips,
    spots,
  };
  const file = `${sc.id}.json`;
  const text = JSON.stringify(data);
  fs.writeFileSync(path.join(OUT, file), text);
  const ex = spots.map((s) => s.expl).sort((a, b) => a - b);
  index.scenarios.push({
    id: sc.id, file, type: sc.type, oop: sc.oop, ip: sc.ip, flops: spots.length, bytes: text.length,
    exploitability: ex.length ? { median: ex[Math.floor(ex.length / 2)], max: ex[ex.length - 1] } : null,
  });
  console.log(`${sc.id.padEnd(9)} ${String(spots.length).padStart(3)} flops ${(text.length / 1024).toFixed(0).padStart(5)} KB  expl median ${ex[Math.floor(ex.length / 2)] ?? '-'}% max ${ex[ex.length - 1] ?? '-'}%`);
}
fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(index, null, 1));

function describeSettings() {
  return {
    game: 'cash 6-max 100bb, no rake',
    solver: 'b-inary/postflop-solver (AGPL-3.0, run offline; only the numbers ship)',
    flop: `bet ${SETTINGS.flop_bet}, raise ${SETTINGS.flop_raise}`,
    turn: `bet ${SETTINGS.turn_bet}, raise ${SETTINGS.turn_raise}`,
    river: `bet ${SETTINGS.river_bet}, raise ${SETTINGS.river_raise}`,
    allin: `added when all-in <= ${SETTINGS.add_allin_threshold}x pot; forced when SPR after call <= ${SETTINGS.force_allin_threshold}`,
    target: `exploitability <= ${SETTINGS.target_pct}% of pot (max ${SETTINGS.max_iters} iterations)`,
  };
}
