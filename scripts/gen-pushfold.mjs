// Generates short-stack push/fold charts (chip-EV, approximate Nash) for 2..9 players.
//
//   node scripts/gen-pushfold.mjs            -> web/public/charts/pushfold.json
//
// Step 1: Monte-Carlo equity for every pair of the 169 starting-hand classes (card removal respected).
// Step 2: per (players, stack, ante) fictitious play between first-in shovers and callers.
//   Model (standard approximation): everyone has the same effective stack; a shove is called by at most
//   one player (the first caller); callers decide as if everyone behind them folds.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { cpus } from 'node:os';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RANKS = '23456789TJQKA';
const SAMPLES = 20000;
export const STACKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
export const ANTES = [0, 0.125]; // per-player ante as a fraction of the big blind
export const PLAYERS = [2, 3, 4, 5, 6, 7, 8, 9];

// ---------------------------------------------------------------- classes (same order as startingGrid)
function classes() {
  const r = RANKS.split('').reverse();
  const out = [];
  for (let i = 0; i < 13; i++)
    for (let j = 0; j < 13; j++) out.push(i === j ? r[i] + r[j] : i < j ? r[i] + r[j] + 's' : r[j] + r[i] + 'o');
  return out;
}
const CLASSES = classes();
const card = (rank, suit) => rank * 4 + suit; // rank 0..12 (12 = A), suit 0..3
function combos(cls) {
  const a = RANKS.indexOf(cls[0]);
  const b = RANKS.indexOf(cls[1]);
  const out = [];
  if (cls.length === 2) {
    for (let s = 0; s < 4; s++) for (let t = s + 1; t < 4; t++) out.push([card(a, s), card(b, t)]);
  } else if (cls[2] === 's') {
    for (let s = 0; s < 4; s++) out.push([card(a, s), card(b, s)]);
  } else {
    for (let s = 0; s < 4; s++) for (let t = 0; t < 4; t++) if (s !== t) out.push([card(a, s), card(b, t)]);
  }
  return out;
}
const COMBOS = CLASSES.map(combos);

// ---------------------------------------------------------------- fast 7-card evaluator (comparison only)
const POW = [1, 13, 169, 2197, 28561, 371293];
function topBits(mask, n) {
  const out = [];
  for (let r = 12; r >= 0 && out.length < n; r--) if (mask & (1 << r)) out.push(r);
  return out;
}
function straightHigh(mask) {
  for (let h = 12; h >= 4; h--) if (((mask >> (h - 4)) & 31) === 31) return h;
  if ((mask & 0x100f) === 0x100f) return 3; // wheel A2345
  return -1;
}
const enc = (cat, ks) => cat * POW[5] + (ks[0] ?? 0) * POW[4] + (ks[1] ?? 0) * POW[3] + (ks[2] ?? 0) * POW[2] + (ks[3] ?? 0) * POW[1] + (ks[4] ?? 0);
export function eval7(cs) {
  const cnt = new Int8Array(13);
  const sm = [0, 0, 0, 0];
  const sc = [0, 0, 0, 0];
  let rm = 0;
  for (const c of cs) {
    const r = c >> 2;
    const s = c & 3;
    cnt[r]++;
    sm[s] |= 1 << r;
    sc[s]++;
    rm |= 1 << r;
  }
  for (let s = 0; s < 4; s++)
    if (sc[s] >= 5) {
      const sh = straightHigh(sm[s]);
      if (sh >= 0) return enc(8, [sh]);
      return enc(5, topBits(sm[s], 5));
    }
  let quad = -1, trips = [], pairs = [];
  for (let r = 12; r >= 0; r--) {
    if (cnt[r] === 4) quad = r;
    else if (cnt[r] === 3) trips.push(r);
    else if (cnt[r] === 2) pairs.push(r);
  }
  if (quad >= 0) return enc(7, [quad, topBits(rm & ~(1 << quad), 1)[0]]);
  if (trips.length && (trips.length > 1 || pairs.length)) return enc(6, [trips[0], trips.length > 1 ? Math.max(trips[1], pairs[0] ?? -1) : pairs[0]]);
  const sh = straightHigh(rm);
  if (sh >= 0) return enc(4, [sh]);
  if (trips.length) return enc(3, [trips[0], ...topBits(rm & ~(1 << trips[0]), 2)]);
  if (pairs.length >= 2) return enc(2, [pairs[0], pairs[1], topBits(rm & ~(1 << pairs[0]) & ~(1 << pairs[1]), 1)[0]]);
  if (pairs.length) return enc(1, [pairs[0], ...topBits(rm & ~(1 << pairs[0]), 3)]);
  return enc(0, topBits(rm, 5));
}

// ---------------------------------------------------------------- equity worker
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
function equityPair(i, j, n, rand) {
  // returns { eq (i vs j), w (compatible combo pairs) }
  const pairs = [];
  for (const a of COMBOS[i]) for (const b of COMBOS[j]) if (a[0] !== b[0] && a[0] !== b[1] && a[1] !== b[0] && a[1] !== b[1]) pairs.push([a, b]);
  if (!pairs.length) return { eq: 0.5, w: 0 };
  let won = 0;
  const used = new Uint8Array(52);
  const h1 = new Array(7);
  const h2 = new Array(7);
  for (let t = 0; t < n; t++) {
    const [a, b] = pairs[(rand() * pairs.length) | 0];
    used.fill(0);
    used[a[0]] = used[a[1]] = used[b[0]] = used[b[1]] = 1;
    h1[0] = a[0]; h1[1] = a[1]; h2[0] = b[0]; h2[1] = b[1];
    for (let k = 0; k < 5; ) {
      const c = (rand() * 52) | 0;
      if (used[c]) continue;
      used[c] = 1;
      h1[2 + k] = h2[2 + k] = c;
      k++;
    }
    const x = eval7(h1);
    const y = eval7(h2);
    won += x > y ? 1 : x === y ? 0.5 : 0;
  }
  return { eq: won / n, w: pairs.length };
}

// ---------------------------------------------------------------- push/fold solver
function solve(EQ, W, P, S, ante, iters = P <= 2 ? 1500 : P <= 5 ? 3000 : 5000) {
  const N = 169;
  const posts = Array.from({ length: P }, (_, i) => ante + (P === 2 ? (i === 0 ? 0.5 : 1) : i === P - 2 ? 0.5 : i === P - 1 ? 1 : 0));
  const dead = posts.reduce((a, b) => a + b, 0);
  // initial guesses
  const R = Array.from({ length: P - 1 }, () => new Float64Array(N).fill(0.3));
  const C = {}; // `${i}-${j}`
  for (let i = 0; i < P - 1; i++) for (let j = i + 1; j < P; j++) C[`${i}-${j}`] = new Float64Array(N).fill(0.2);

  const vsRange = (h, range) => {
    // equity of class h against weighted range, and probability that a random hand is in the range (given h)
    let num = 0, den = 0, tot = 0;
    for (let g = 0; g < N; g++) {
      const w = W[h * N + g];
      if (!w) continue;
      tot += w;
      const f = range[g];
      if (!f) continue;
      den += w * f;
      num += w * f * EQ[h * N + g];
    }
    return { eq: den ? num / den : 0.5, p: tot ? den / tot : 0 };
  };

  for (let t = 0; t < iters; t++) {
    // linear averaging (iteration t weighted by t): forgets the poor early iterations much faster than 1/t
    const step = 2 / (t + 2);
    // callers best-respond to shovers
    for (let i = 0; i < P - 1; i++)
      for (let j = i + 1; j < P; j++) {
        const pot = 2 * S + (dead - posts[i] - posts[j]);
        const c = C[`${i}-${j}`];
        for (let g = 0; g < N; g++) {
          const { eq } = vsRange(g, R[i]);
          const br = eq * pot > S - posts[j] ? 1 : 0;
          c[g] += (br - c[g]) * step;
        }
      }
    // shovers best-respond to callers
    for (let i = 0; i < P - 1; i++) {
      const r = R[i];
      for (let h = 0; h < N; h++) {
        let pNone = 1, ev = 0;
        for (let j = i + 1; j < P; j++) {
          const { eq, p } = vsRange(h, C[`${i}-${j}`]);
          const pot = 2 * S + (dead - posts[i] - posts[j]);
          ev += pNone * p * (eq * pot - (S - posts[i]));
          pNone *= 1 - p;
        }
        ev += pNone * dead;
        const br = ev > 0 ? 1 : 0;
        r[h] += (br - r[h]) * step;
      }
    }
  }
  // The averaged call ranges lag behind (they still remember early, much wider shove ranges).
  // In this model a caller's choice depends only on the shove range, so publish the exact best response to it:
  // the chart then always agrees with the EV the quiz grades by. Shove ranges are rounded to the published
  // 0-9 digits first, because that is what the app computes with.
  for (const r of R) for (let h = 0; h < N; h++) r[h] = Math.round(r[h] * 9) / 9;
  for (let i = 0; i < P - 1; i++)
    for (let j = i + 1; j < P; j++) {
      const pot = 2 * S + (dead - posts[i] - posts[j]);
      const c = C[`${i}-${j}`];
      for (let g = 0; g < N; g++) {
        const { eq } = vsRange(g, R[i]);
        const ev = eq * pot - (S - posts[j]);
        c[g] = Math.abs(ev) < 1e-9 ? 0.5 : ev > 0 ? 1 : 0;
      }
    }
  const code = (arr) => Array.from(arr, (f) => String(Math.round(f * 9))).join('');
  const calls = {};
  for (const k in C) calls[k] = code(C[k]);
  return { p: R.map(code), c: calls };
}

// ---------------------------------------------------------------- orchestration
if (!isMainThread) {
  const { job } = workerData;
  if (job === 'eq') {
    const { pairs, seed } = workerData;
    const rand = rng(seed);
    parentPort.postMessage(pairs.map(([i, j]) => [i, j, equityPair(i, j, SAMPLES, rand)]));
  } else {
    const { EQ, W, tasks } = workerData;
    parentPort.postMessage(tasks.map(([a, P, S]) => [a, P, S, solve(EQ, W, P, S, ANTES[a])]));
  }
} else {
  const here = dirname(fileURLToPath(import.meta.url));
  const out = join(here, '../web/public/charts/pushfold.json');
  const nThreads = Math.max(1, cpus().length - 1);
  const runPool = (jobs, data) =>
    Promise.all(
      jobs.map(
        (chunk, k) =>
          new Promise((res, rej) => {
            const w = new Worker(fileURLToPath(import.meta.url), { workerData: { ...data(chunk), seed: 12345 + k * 7919 } });
            w.once('message', res);
            w.once('error', rej);
          }),
      ),
    );
  const split = (arr, n) => Array.from({ length: n }, (_, k) => arr.filter((_, i) => i % n === k));

  // sanity check the evaluator against the app's own evaluator
  const { evaluate } = await import('../src/shared/cards.ts');
  const name = (c) => RANKS[c >> 2] + 'shdc'[c & 3];
  const r0 = rng(99);
  for (let t = 0; t < 20000; t++) {
    const deck = [...Array(52).keys()];
    for (let i = 51; i > 0; i--) { const k = (r0() * (i + 1)) | 0; [deck[i], deck[k]] = [deck[k], deck[i]]; }
    const a = deck.slice(0, 7), b = deck.slice(7, 9).concat(deck.slice(2, 7));
    const fast = Math.sign(eval7(a) - eval7(b));
    const ref = Math.sign(evaluate(a.map(name)).score - evaluate(b.map(name)).score);
    if (fast !== ref) throw new Error(`evaluator mismatch: ${a.map(name)} vs ${b.map(name)}`);
  }
  console.log('evaluator check: 20000/20000 agree');

  let t0 = Date.now();
  const pairs = [];
  for (let i = 0; i < 169; i++) for (let j = i; j < 169; j++) pairs.push([i, j]);
  const eqRes = (await runPool(split(pairs, nThreads), (chunk) => ({ job: 'eq', pairs: chunk }))).flat();
  const EQ = new Float64Array(169 * 169);
  const W = new Float64Array(169 * 169);
  for (const [i, j, { eq, w }] of eqRes) {
    EQ[i * 169 + j] = eq;
    EQ[j * 169 + i] = 1 - eq;
    if (i === j) EQ[i * 169 + i] = 0.5; // same class vs same class is exactly even by symmetry
    // solve with exactly the precision the app decodes (uint16 / 10000), so app EVs match the charts
    EQ[i * 169 + j] = Math.round(EQ[i * 169 + j] * 10000) / 10000;
    EQ[j * 169 + i] = Math.round(EQ[j * 169 + i] * 10000) / 10000;
    W[i * 169 + j] = W[j * 169 + i] = w;
  }
  const at = (a, b) => EQ[CLASSES.indexOf(a) * 169 + CLASSES.indexOf(b)].toFixed(3);
  console.log(`equity table in ${((Date.now() - t0) / 1000).toFixed(1)}s  AA-KK ${at('AA', 'KK')}  AKo-22 ${at('AKo', '22')}  72o-AA ${at('72o', 'AA')}`);

  t0 = Date.now();
  const tasks = [];
  for (let a = 0; a < ANTES.length; a++) for (const P of PLAYERS) for (const S of STACKS) tasks.push([a, P, S]);
  tasks.sort((x, y) => y[1] - x[1]); // big tables first for load balance
  const solved = (await runPool(split(tasks, nThreads), (chunk) => ({ job: 'nash', EQ, W, tasks: chunk }))).flat();
  const data = {};
  for (const [a, P, S, r] of solved) data[`${a}|${P}|${S}`] = r;
  console.log(`push/fold solved ${tasks.length} spots in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  // headline sanity: heads-up SB shove % at 10bb
  const hu = data['0|2|10'].p[0];
  const pct = (s) => {
    let num = 0, den = 0;
    for (let i = 0; i < 169; i++) { const n = COMBOS[i].length; den += n; num += n * Number(s[i]) / 9; }
    return ((100 * num) / den).toFixed(1) + '%';
  };
  console.log(`HU 10bb: SB shove ${pct(hu)}, BB call ${pct(data['0|2|10'].c['0-1'])};  6-max 10bb BTN shove ${pct(data['0|6|10'].p[3])}, UTG ${pct(data['0|6|10'].p[0])}`);

  mkdirSync(dirname(out), { recursive: true });
  // equity table for client-side EV explanations: eq as uint16 (x10000), compatible-combo weights as uint8
  const eq16 = new Uint16Array(169 * 169);
  const w8 = new Uint8Array(169 * 169);
  for (let k = 0; k < 169 * 169; k++) {
    eq16[k] = Math.round(EQ[k] * 10000);
    w8[k] = W[k];
  }
  writeFileSync(
    join(dirname(out), 'equity.json'),
    JSON.stringify({ v: 1, eq: Buffer.from(eq16.buffer).toString('base64'), w: Buffer.from(w8.buffer).toString('base64') }),
  );
  writeFileSync(out, JSON.stringify({ v: 1, classes: CLASSES, stacks: STACKS, antes: ANTES, players: PLAYERS, data }));
  console.log('wrote', out);
}
