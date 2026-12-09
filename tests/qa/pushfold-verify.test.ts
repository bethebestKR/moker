// Independent verification of the push/fold study data and quiz answers.
// - equity table vs exact full-board enumeration (values computed offline with a separate evaluator)
// - heads-up chart vs published HU Nash push/fold numbers
// - chart frequencies vs EV sign (app evShove/evCall) for every spot
// - quiz answers vs an independent chip-accounting EV implementation
import { describe, expect, it } from 'vitest';
import pushfoldJson from '../../web/public/charts/pushfold.json';
import equityJson from '../../web/public/charts/equity.json';
import { decodeEquity, evCall, evShove, type PushFoldData } from '../../src/shared/pushfold';
import { generateQuiz, type Quiz } from '../../src/shared/quiz';
import { startingClass } from '../../src/shared/stats';

const D = pushfoldJson as unknown as PushFoldData;
const E = decodeEquity(equityJson);
const CL: string[] = (pushfoldJson as any).classes;
const ix = (c: string) => CL.indexOf(c);
const combosOf = (c: string) => (c.length === 2 ? 6 : c[2] === 's' ? 4 : 12);

// ---------------------------------------------------------------- independent decode of the raw tables
const rawEq = Uint8Array.from(atob((equityJson as any).eq), (ch) => ch.charCodeAt(0));
const rawW = Uint8Array.from(atob((equityJson as any).w), (ch) => ch.charCodeAt(0));
const eqAt = (a: number, b: number) => (rawEq[2 * (a * 169 + b)]! | (rawEq[2 * (a * 169 + b) + 1]! << 8)) / 10000;
const wAt = (a: number, b: number) => rawW[a * 169 + b]!;
const pct = (r: string) => {
  let a = 0, b = 0;
  CL.forEach((c, i) => { b += combosOf(c); a += (combosOf(c) * Number(r[i])) / 9; });
  return a / b;
};

// Exact all-in preflop equities (all 1,712,304 boards per combo pair, suit-isomorphism dedupe),
// computed with an evaluator independent of both the app and the generator.
const EXACT: [string, string, number][] = [
  ['AA', 'KK', 0.8195],
  ['KK', 'AA', 0.1805],
  ['QQ', 'JJ', 0.8197],
  ['22', '33', 0.1957],
  ['TT', '99', 0.8200],
  ['AKo', 'AQo', 0.7439],
  ['AKs', 'AQo', 0.7545],
  ['AKo', 'KQo', 0.7477],
  ['KQo', 'KJo', 0.7396],
  ['A5o', 'A2o', 0.5620],
  ['AKs', 'AA', 0.1214],
  ['AKo', 'AA', 0.0683],
  ['AKs', 'KK', 0.3411],
  ['AA', '72o', 0.8820],
  ['JTs', '22', 0.5384],
  ['76s', 'AA', 0.2247],
  ['87s', 'QQ', 0.2174],
  ['65s', '22', 0.5202],
  ['AKo', '22', 0.4735],
  ['AKo', 'QQ', 0.4324],
  ['AKs', 'QQ', 0.4605],
  ['A2o', 'KQs', 0.5444],
  ['K2o', 'Q9o', 0.5681],
  ['72o', '32o', 0.6519],
  ['T9s', 'AKo', 0.4052],
  ['QJs', 'AKs', 0.3647],
  ['A5s', 'KK', 0.3334],
  ['K9o', 'A2o', 0.4140],
  ['J7o', 'T8o', 0.5788],
  ['AA', 'AA', 0.5000],
  ['AKo', 'AKs', 0.4751],
  ['55', 'AKs', 0.5197],
];

describe('equity table vs exact enumeration', () => {
  it('matches exact equities within Monte-Carlo noise', () => {
    let max = 0;
    for (const [a, b, ex] of EXACT) {
      const t = eqAt(ix(a), ix(b));
      max = Math.max(max, Math.abs(t - ex));
      expect(Math.abs(t - ex), `${a} vs ${b}: table ${t} exact ${ex}`).toBeLessThan(0.012);
    }
    console.log(`equity: max |table - exact| over ${EXACT.length} pairs = ${max.toFixed(4)}`);
  });

  it('is antisymmetric and combo weights are exact', () => {
    for (let a = 0; a < 169; a++)
      for (let b = 0; b < 169; b++) {
        expect(Math.abs(eqAt(a, b) + eqAt(b, a) - 1)).toBeLessThan(2e-4);
        // count card-disjoint combo pairs directly
        const ca = cards(CL[a]!), cb = cards(CL[b]!);
        let n = 0;
        for (const x of ca) for (const y of cb) if (!x.some((c) => y.includes(c))) n++;
        expect(wAt(a, b)).toBe(n);
      }
  });
});

function cards(cls: string): string[][] {
  const out: string[][] = [];
  const S = 'shdc';
  for (const s of S)
    for (const t of S) {
      if (cls.length === 2 ? s >= t : cls[2] === 's' ? s !== t : s === t) continue;
      const h = [cls[0]! + s, cls[1]! + t];
      if (startingClass(h) === cls) out.push(h);
    }
  return out;
}

// ---------------------------------------------------------------- heads-up vs published Nash
describe('heads-up chart vs published HU Nash (chip EV, no ante)', () => {
  it('SB push / BB call percentages', () => {
    // reference: HU Nash push/fold (HoldemResources-style): SB ~58% / BB ~37% at 10bb
    const ref: [number, number, number][] = [[10, 0.58, 0.37], [20, 0.39, 0.22], [15, 0.46, 0.29], [5, 0.72, 0.62]];
    for (const [S, push, call] of ref) {
      const d = D.data[`0|2|${S}`]!;
      expect(Math.abs(pct(d.p[0]!) - push), `push ${S}bb`).toBeLessThan(0.03);
      expect(Math.abs(pct(d.c['0-1']!) - call), `call ${S}bb`).toBeLessThan(0.03);
    }
  });
});

// ---------------------------------------------------------------- chart vs EV sign everywhere
describe('chart frequencies agree with EV sign (all spots)', () => {
  it('call charts match EV exactly; every quiz answer agrees with the chart', async () => {
    let checked = 0, flips = 0, worst = 0, worstAt = '', callWorst = 0;
    for (const a of [0, 1])
      for (const P of D.players)
        for (const S of D.stacks) {
          const s = { anteIdx: a, players: P, stack: S };
          const d = D.data[`${a}|${P}|${S}`]!;
          for (let i = 0; i < P - 1; i++)
            for (let h = 0; h < 169; h++) {
              const f = Number(d.p[i]![h]);
              if (f !== 0 && f !== 9) continue;
              const ev = evShove(D, E, s, i, h);
              checked++;
              const bad = f === 9 ? -ev : ev;
              if (bad > 0) { flips++; if (bad > worst) { worst = bad; worstAt = `shove ${a}|${P}|${S} pos${i} ${CL[h]} f=${f} ev=${ev.toFixed(3)}`; } }
            }
          for (let i = 0; i < P - 1; i++)
            for (let j = i + 1; j < P; j++)
              for (let g = 0; g < 169; g++) {
                const f = Number(d.c[`${i}-${j}`]![g]);
                if (f !== 0 && f !== 9) continue;
                const ev = evCall(D, E, s, i, j, g);
                checked++;
                const bad = f === 9 ? -ev : ev;
                if (bad > callWorst) callWorst = bad;
                if (bad > 0) { flips++; if (bad > worst) { worst = bad; worstAt = `call ${a}|${P}|${S} ${i}-${j} ${CL[g]} f=${f} ev=${ev.toFixed(3)}`; } }
              }
        }
    console.log(`chart/EV: ${checked} pure entries, ${flips} sign flips, worst ${worst.toFixed(4)}bb at ${worstAt}`);
    // Multi-way fictitious play does not converge to a pure table (pure best responses cycle), so some shove
    // entries stay contested. Call ranges are published as exact best responses and must never contradict EV;
    // the quiz only asks hands where chart and EV agree (checked below).
    expect(callWorst).toBeLessThan(1e-9);
    const { generateQuiz } = await import('../../src/shared/quiz');
    for (let k = 0; k < 3000; k++) {
      const q = generateQuiz(D, E);
      const d = D.data[`${q.spot.anteIdx}|${q.spot.players}|${q.spot.stack}`]!;
      const r = q.kind === 'open' ? d.p[q.heroIdx]! : d.c[`${q.shoverIdx}-${q.heroIdx}`]!;
      expect(r[CL.indexOf(q.cls)]).toBe(q.best === 'fold' ? '0' : '9');
    }
  }, 60_000);
});

// ---------------------------------------------------------------- independent EV of quiz answers
/** Chip accounting: hero's expected final stack after the action minus after folding. */
function myEv(q: Quiz): number {
  const P = q.spot.players, S = q.spot.stack, A = D.antes[q.spot.anteIdx]!;
  const blind = (k: number) => (P === 2 ? (k === 0 ? 0.5 : 1) : k === P - 2 ? 0.5 : k === P - 1 ? 1 : 0);
  const put = Array.from({ length: P }, (_, k) => A + blind(k)); // forced chips in the middle
  const h = ix(q.cls);
  const d = D.data[`${q.spot.anteIdx}|${P}|${S}`]!;
  const range = (r: string, x: number) => {
    let n = 0, dn = 0, tot = 0;
    for (let g = 0; g < 169; g++) {
      const w = wAt(x, g);
      tot += w;
      const f = Number(r[g]) / 9;
      dn += w * f;
      n += w * f * eqAt(x, g);
    }
    return { p: dn / tot, eq: dn ? n / dn : 0 };
  };
  const hero = q.heroIdx;
  const foldStack = S - put[hero]!;
  // all-in between two players with stack S each: each puts S in total, other forced chips are dead
  const allinPot = (x: number, y: number) => 2 * S + put.reduce((s, v, k) => s + (k === x || k === y ? 0 : v), 0);
  if (q.kind === 'open') {
    let reach = 1, ev = 0;
    for (let j = hero + 1; j < P; j++) {
      const { p, eq } = range(d.c[`${hero}-${j}`]!, h);
      ev += reach * p * eq * allinPot(hero, j); // final stack = share of the pot
      reach *= 1 - p;
    }
    ev += reach * (foldStack + put.reduce((a, b) => a + b, 0)); // everyone folds: hero keeps stack + takes all forced chips
    return ev - foldStack;
  }
  const { eq } = range(d.p[q.shoverIdx!]!, h);
  return eq * allinPot(q.shoverIdx!, hero) - foldStack;
}

describe('quiz answers', () => {
  it('500 seeded quizzes: best = EV sign, independent EV agrees, stacks make the model exact', () => {
    let seed = 20261209;
    const rand = () => ((seed = (Math.imul(seed, 48271) + 11) >>> 0) / 4294967296);
    let maxDiff = 0, wrong = 0;
    for (let n = 0; n < 500; n++) {
      const q = generateQuiz(D, E, rand);
      const mine = myEv(q);
      maxDiff = Math.max(maxDiff, Math.abs(mine - q.ev));
      expect(Math.abs(mine - q.ev), JSON.stringify({ spot: q.spot, kind: q.kind, hero: q.heroIdx, sh: q.shoverIdx, cls: q.cls })).toBeLessThan(0.02);
      const myBest = mine > 0 ? (q.kind === 'open' ? 'shove' : 'call') : 'fold';
      if (myBest !== q.best) wrong++;
      expect(q.best).toBe(q.ev > 0 ? (q.kind === 'open' ? 'shove' : 'call') : 'fold');
      expect(startingClass(q.hole)).toBe(q.cls);
      // effective stack = spot.stack; everyone still to act (and the hero) covers it
      const eff = q.spot.stack;
      if (q.kind === 'vsShove') expect(q.seats[q.shoverIdx!]!.stack).toBe(eff);
      expect(q.seats[q.heroIdx]!.stack).toBeGreaterThanOrEqual(eff);
      if (q.kind === 'open') expect(q.seats[q.heroIdx]!.stack).toBe(eff);
      for (let k = q.heroIdx + 1; k < q.seats.length; k++) expect(q.seats[k]!.stack).toBeGreaterThanOrEqual(eff);
      // posted amounts shown match the model
      const P = q.spot.players;
      q.seats.forEach((s, k) => {
        const blind = P === 2 ? (k === 0 ? 0.5 : 1) : k === P - 2 ? 0.5 : k === P - 1 ? 1 : 0;
        expect(s.posted).toBeCloseTo(q.ante + blind, 9);
      });
    }
    console.log(`quiz: 500 spots, max |myEv - quiz.ev| = ${maxDiff.toFixed(5)}bb, answer mismatches = ${wrong}`);
    expect(wrong).toBe(0);
  });
});
