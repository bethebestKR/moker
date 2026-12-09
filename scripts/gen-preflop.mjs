// Approximate preflop model ("Moker 근사 모델"): open / vs open / vs 3-bet charts with mixed frequencies.
//
//   node scripts/gen-preflop.mjs            -> web/public/charts/preflop-model.json
//   ITERS=1000 node scripts/gen-preflop.mjs  (quicker, less converged)
//   SPOTS='[{"game":"cash","players":6,"stack":150,"ante":0}]' OUT=path.json node scripts/gen-preflop.mjs
//
// THIS IS A MODEL, NOT A SOLVER. No postflop play is solved; postflop is replaced by an equity-realisation
// (EQR) rule. Treat the output as a principled, internally consistent study aid, not as GTO.
//
// ---------------------------------------------------------------- model
// Game tree, per opener seat i and defender seat j > i (heads-up between the two players involved, the same
// "first-in vs one caller" approximation as gen-pushfold.mjs; everyone else folds, their blinds and all antes
// are dead money D in the pot):
//
//   opener i:  fold | raise to o                      (SB: raise or fold, no limp)
//   defender j: fold | call (-> flop, SRP) | 3-bet to t
//   opener:    fold | call (-> flop, 3-bet pot) | 4-bet to q
//   defender:  fold | call (-> flop, 4-bet pot) | 5-bet all-in
//   opener:    fold | call (-> showdown)
//   (when the 4-bet is itself all-in, the defender only folds or calls; see modelSizes in preflopModel.ts)
//
// Leaf values (in bb, net of what the player put in; antes are sunk):
//   - fold: the other player takes the pot.
//   - all-in called: raw equity, EV = eq * pot - invested.
//   - call that ends preflop action (SRP / 3-bet pot / 4-bet pot): EV = pot * share - invested, where
//       share = eq^g*R_a / (eq^g*R_a + (1-eq)^g*R_b)
//     R is the equity-realisation factor of each hand (eqr() in preflopModel.ts). It depends on position
//     (IP 1.0; OOP 0.80 SRP / 0.90 3-bet pot / 0.96 4-bet pot) and on hand class (suited/connected up, offsuit
//     trash down; the class effect shrinks as SPR falls). The power g (1.2 SRP, 1.12 3-bet pot, 1.05 4-bet pot)
//     lets the equity favourite realise a bit more than its raw equity and the underdog less (it wins bigger
//     pots, gets folds); without it, dominated hands defend far too often. The normalisation makes the two
//     realised shares sum to 1, so in a heads-up pot every leaf after the defender continues is constant-sum
//     (opener + defender = D): a proper two-player zero-sum subgame.
//
// Players behind (the "wake-up" model):
//   - The opener: the defender seats act in order, so the opener's value of raising hand h is
//       V_P = steal (everyone folds: opener wins all blinds and antes)
//       V_j = P(j folds | h) * V_{j+1} + [value vs j's continuing range]          for j = P-1 .. i+1
//     with card removal through the combo weights W (card removal by the folded players is ignored).
//   - A cold-caller (defender j calls, players k > j still to act): each k enters with probability
//     MULTIWAY_ALPHA x (k's own continue frequency against this opener), and an entrant takes MULTIWAY_SHARE of
//     a pot that grows by its call. The two original players share the rest in their realised proportions, so
//     the SRP leaf uses an expected pot potEff (updated every iteration from the averaged strategies). This
//     leaf is no longer constant-sum (the entrant takes part of it); the exploitability check below confirms
//     the result is still an equilibrium of the model. Without it, with antes in particular, everybody
//     cold-calls everything because the heads-up dead money pays for it.
//   - 3-bets and 4-bets assume everyone else folds (no cold 4-bets, no squeezes after a 3-bet).
//
// Solving: vectorised CFR+ over the 169 hand classes, chance = pair of classes weighted by compatible combos
// W[h][g] (card removal), alternating updates (all openers, then all defenders), regret matching+, linear
// averaging (iteration t weighted by t). All openers and all (opener, defender) subgames of a table are
// iterated together, so RFI ranges and defences settle jointly. Convergence is reported as exploitability:
// how many bb per hand a player could gain by best-responding to the averaged strategies of the others
// (opener: per hand dealt in that seat; defender: per hand dealt, in the spot where that opener opens).
//
// Not modelled: rake, limps, true multiway pots, cold 4-bets / squeezes, ICM (tournament charts are chip-EV at
// 40bb with a 0.125bb ante). The class-level game has mostly pure solutions; mixes show up at range edges.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  EQR_BASE, MODEL_SPOTS, MODEL_SOURCE, MULTIWAY_ALPHA, MULTIWAY_SHARE, blindOf, eqr, modelChartId, modelSizes, openerInPosition, realisedShare,
  seatNames, toIntPercents,
} from '../src/shared/preflopModel.ts';

const N = 169;
const ITERS = Number(process.env.ITERS) || 4000;
const RANKS = '23456789TJQKA';

// ---------------------------------------------------------------- classes (same order as startingGrid / CLASSES)
function classes() {
  const r = RANKS.split('').reverse();
  const out = [];
  for (let i = 0; i < 13; i++)
    for (let j = 0; j < 13; j++) out.push(i === j ? r[i] + r[j] : i < j ? r[i] + r[j] + 's' : r[j] + r[i] + 'o');
  return out;
}
const CLASSES = classes();
const comboCount = (c) => (c.length === 2 ? 6 : c[2] === 's' ? 4 : 12);
const COMBOS = CLASSES.map(comboCount);

// ---------------------------------------------------------------- linear algebra helpers
/** out[h] = sum_g M[h,g] v[g] */
function mv(M, v, out) {
  for (let h = 0; h < N; h++) {
    let s = 0;
    const b = h * N;
    for (let g = 0; g < N; g++) s += M[b + g] * v[g];
    out[h] = s;
  }
  return out;
}
const vec = () => new Float64Array(N);
const mul = (a, b, out = vec()) => { for (let h = 0; h < N; h++) out[h] = a[h] * b[h]; return out; };

/** Regret matching (+): strategy from positive regrets, uniform when none. */
function match(reg, k, out) {
  for (let h = 0; h < N; h++) {
    let s = 0;
    for (let a = 0; a < k; a++) s += reg[a * N + h];
    for (let a = 0; a < k; a++) out[a * N + h] = s > 0 ? reg[a * N + h] / s : 1 / k;
  }
}
/** CFR+ update: regrets += v_a - node value, floored at 0. vals = array of k vectors. */
function cfrPlus(reg, strat, k, vals) {
  for (let h = 0; h < N; h++) {
    let node = 0;
    for (let a = 0; a < k; a++) node += strat[a * N + h] * vals[a][h];
    for (let a = 0; a < k; a++) {
      const r = reg[a * N + h] + vals[a][h] - node;
      reg[a * N + h] = r > 0 ? r : 0;
    }
  }
}
const row = (s, a) => s.subarray(a * N, a * N + N);
/**
 * Normalised average strategy. Hands whose accumulated reach weight is below minW (they (almost) never get
 * to this node) fall back to the given default strategy, so early-iteration noise does not show up in charts.
 */
function normAvg(avg, k, fallback, minW = 1e-12) {
  const out = new Float64Array(k * N);
  for (let h = 0; h < N; h++) {
    let s = 0;
    for (let a = 0; a < k; a++) s += avg[a * N + h];
    for (let a = 0; a < k; a++) out[a * N + h] = s > minW ? avg[a * N + h] / s : fallback ? fallback[a * N + h] : 1 / k;
  }
  return out;
}

// ---------------------------------------------------------------- one table
function solveSpot(spot, EQ, W, iters, log) {
  const P = spot.players;
  const names = seatNames(P);
  const blinds = names.map((_, i) => blindOf(P, i));
  const A = spot.ante * P;
  const totalDead = A + 1.5;
  // row-normalised combo weights: Wn[x*N+y] = P(opponent holds class y | I hold class x)
  const Wn = new Float64Array(N * N);
  for (let h = 0; h < N; h++) {
    let s = 0;
    for (let g = 0; g < N; g++) s += W[h * N + g];
    for (let g = 0; g < N; g++) Wn[h * N + g] = W[h * N + g] / s;
  }
  const potType = { srp: 'srp', tb: '3bp', fb: '4bp' };

  // ------------------------------------------------ build subgames
  const pairs = [];
  for (let i = 0; i < P - 1; i++)
    for (let j = i + 1; j < P; j++) {
      const sz = modelSizes(spot, i, j);
      const { open: o, threeBet: t, fourBet: q, allIn: S, fourBetIsAllIn: jam } = sz;
      const D = A + 1.5 - blinds[i] - blinds[j];
      const oIP = openerInPosition(P, i, j);
      const RO = {}, RD = {};
      for (const pt of Object.values(potType)) {
        RO[pt] = CLASSES.map((c) => eqr(c, pt, oIP));
        RD[pt] = CLASSES.map((c) => eqr(c, pt, !oIP));
      }
      const leaf = (kind, pot, inv) => {
        // opener-perspective M[h,g] = Wn[h,g] * U(h,g); defender-perspective Nd[g,h] = Wn[g,h] * (D - U(h,g))
        const M = new Float64Array(N * N), Nd = new Float64Array(N * N);
        for (let h = 0; h < N; h++)
          for (let g = 0; g < N; g++) {
            if (!W[h * N + g]) continue;
            const e = EQ[h * N + g];
            const share = kind === 'allin' ? e : realisedShare(e, RO[kind][h], RD[kind][g], EQR_BASE[kind].power);
            const U = share * pot - inv;
            M[h * N + g] = Wn[h * N + g] * U;
            Nd[g * N + h] = Wn[g * N + h] * (D - U);
          }
        return { M, Nd };
      };
      // SRP call leaf: stored as realised-share matrices because the effective pot changes with the
      // multiway risk (see potEff below): opener EV = Wn*share*potEff - Wn*o.
      const S1 = new Float64Array(N * N), S1d = new Float64Array(N * N);
      for (let h = 0; h < N; h++)
        for (let g = 0; g < N; g++) {
          if (!W[h * N + g]) continue;
          const sh = realisedShare(EQ[h * N + g], RO.srp[h], RD.srp[g], EQR_BASE.srp.power);
          S1[h * N + g] = Wn[h * N + g] * sh;
          S1d[g * N + h] = Wn[g * N + h] * (1 - sh);
        }
      const L1 = { S1, S1d };
      const L2 = leaf('3bp', D + 2 * t, t);
      const L3 = jam ? leaf('allin', D + 2 * S, S) : leaf('4bp', D + 2 * q, q);
      const L4 = jam ? null : leaf('allin', D + 2 * S, S);
      const k3 = jam ? 2 : 3;
      const mk = (k, init = 0) => new Float64Array(k * N).fill(init);
      pairs.push({
        i, j, D, o, t, q, S, jam, oIP, L1, potEff: D + 2 * o, pMulti: 0, L2, L3, L4, k3,
        rd1: mk(3), sd1: mk(3, 1 / 3), ad1: mk(3),
        ro2: mk(3), so2: mk(3, 1 / 3), ao2: mk(3),
        rd3: mk(k3), sd3: mk(k3, 1 / k3), ad3: mk(k3),
        ro4: mk(2), so4: mk(2, 0.5), ao4: mk(2),
        pf: vec(), cont: vec(),
      });
    }
  const byOpener = Array.from({ length: P - 1 }, (_, i) => pairs.filter((p) => p.i === i)); // j ascending
  const rootReg = Array.from({ length: P - 1 }, () => new Float64Array(2 * N)); // [fold, raise]
  const rootStrat = Array.from({ length: P - 1 }, () => new Float64Array(2 * N).fill(0.5));
  const rootAvg = Array.from({ length: P - 1 }, () => new Float64Array(2 * N));

  /**
   * Opener-side values of one subgame for strategies (d1, d3 of the defender; o2, o4 of the opener).
   * Returns per opener hand: v2 values per action, v4 values per action, P(defender folds), continuation value.
   */
  function openerValues(p, d1, d3, o2, o4, br) {
    const [pf, callv, v2f, v2c, v4bet, v4f, v4c, x, y] = [vec(), vec(), vec(), vec(), vec(), vec(), vec(), vec(), vec()];
    const f = row(d1, 0), a = row(d1, 1), b = row(d1, 2);
    mv(Wn, f, pf);
    mv(p.L1.S1, a, callv);
    mv(Wn, a, x);
    for (let h = 0; h < N; h++) callv[h] = callv[h] * p.potEff - x[h] * p.o;
    // opener 4-bets: defender folds / calls / jams
    mul(b, row(d3, 0), x);
    mv(Wn, x, v4bet);
    for (let h = 0; h < N; h++) v4bet[h] *= p.D + p.t;
    mul(b, row(d3, 1), x);
    mv(p.L3.M, x, y);
    for (let h = 0; h < N; h++) v4bet[h] += y[h];
    let v4 = null;
    if (!p.jam) {
      mul(b, row(d3, 2), x);
      mv(Wn, x, v4f);
      for (let h = 0; h < N; h++) v4f[h] *= -p.q;
      mv(p.L4.M, x, v4c);
      v4 = vec();
      for (let h = 0; h < N; h++) v4[h] = br ? Math.max(v4f[h], v4c[h]) : o4[h] * v4f[h] + o4[N + h] * v4c[h];
      for (let h = 0; h < N; h++) v4bet[h] += v4[h];
    }
    mv(Wn, b, v2f);
    for (let h = 0; h < N; h++) v2f[h] *= -p.o;
    mv(p.L2.M, b, v2c);
    const v2 = vec(), cont = vec();
    for (let h = 0; h < N; h++) {
      v2[h] = br ? Math.max(v2f[h], v2c[h], v4bet[h]) : o2[h] * v2f[h] + o2[N + h] * v2c[h] + o2[2 * N + h] * v4bet[h];
      cont[h] = callv[h] + v2[h];
    }
    return { pf, cont, v2vals: [v2f, v2c, v4bet], v4vals: [v4f, v4c] };
  }

  /** Defender-side values of one subgame given opener root raise r and o2, o4 (unnormalised by opener reach). */
  function defenderValues(p, r, o2, o4, d3, br) {
    const [vf, vc, v3f, v3c, v3j, v3b, y2q, x, y] = [vec(), vec(), vec(), vec(), vec(), vec(), vec(), vec(), vec()];
    mv(Wn, r, vf);
    for (let g = 0; g < N; g++) vf[g] *= -blinds[p.j];
    mv(p.L1.S1d, r, vc);
    mv(Wn, r, x);
    for (let g = 0; g < N; g++) vc[g] = vc[g] * p.potEff - x[g] * p.o;
    mul(r, row(o2, 2), y2q);
    mv(Wn, y2q, v3f);
    for (let g = 0; g < N; g++) v3f[g] *= -p.t;
    mv(p.L3.Nd, y2q, v3c);
    const d3vals = [v3f, v3c];
    if (!p.jam) {
      mul(y2q, row(o4, 0), x);
      mv(Wn, x, v3j);
      for (let g = 0; g < N; g++) v3j[g] *= p.D + p.q;
      mul(y2q, row(o4, 1), x);
      mv(p.L4.Nd, x, y);
      for (let g = 0; g < N; g++) v3j[g] += y[g];
      d3vals.push(v3j);
    }
    const k3 = d3vals.length;
    // 3-bet: opener folds / calls / 4-bets
    mul(r, row(o2, 0), x);
    mv(Wn, x, v3b);
    for (let g = 0; g < N; g++) v3b[g] *= p.D + p.o;
    mul(r, row(o2, 1), x);
    mv(p.L2.Nd, x, y);
    for (let g = 0; g < N; g++) {
      let d3v = br ? -Infinity : 0;
      for (let a = 0; a < k3; a++) d3v = br ? Math.max(d3v, d3vals[a][g]) : d3v + d3[a * N + g] * d3vals[a][g];
      v3b[g] += y[g] + d3v;
    }
    return { d1vals: [vf, vc, v3b], d3vals };
  }

  // value of raising for opener i, chaining over the defenders behind
  const rootValue = (i, list) => {
    const V = vec().fill(totalDead - blinds[i]);
    for (let k = list.length - 1; k >= 0; k--) {
      const { pf, cont } = list[k];
      for (let h = 0; h < N; h++) V[h] = pf[h] * V[h] + cont[h];
    }
    return V;
  };
  const foldVec = (i) => vec().fill(-blinds[i]);

  // ------------------------------------------------ exploitability of the averaged strategies
  function averaged() {
    const R = rootAvg.map((ra) => normAvg(ra, 2));
    const out = pairs.map((p) => {
      const d1 = normAvg(p.ad1, 3);
      const d3 = normAvg(p.ad3, p.k3);
      return { p, d1, d3, o2: null, o4: null };
    });
    // opener nodes reached rarely: fall back to the best response against the averaged defender
    for (const s of out) {
      const br = openerValues(s.p, s.d1, s.d3, null, null, true);
      const fb2 = new Float64Array(3 * N), fb4 = new Float64Array(2 * N);
      for (let h = 0; h < N; h++) {
        const [a, b, c] = br.v2vals.map((v) => v[h]);
        fb2[(a >= b && a >= c ? 0 : b >= c ? 1 : 2) * N + h] = 1;
        fb4[(br.v4vals[0][h] >= br.v4vals[1][h] ? 0 : 1) * N + h] = 1;
      }
      // reached in < 1% of the (linearly weighted) iterations -> best response instead of average
      s.o2 = normAvg(s.p.ao2, 3, fb2, 0.01 * weightSum);
      s.o4 = normAvg(s.p.ao4, 2, fb4, 0.01 * weightSum);
    }
    return { R, subs: out };
  }
  function exploitability() {
    const { R, subs } = averaged();
    const comboW = (v) => v.reduce((t, x, h) => t + x * COMBOS[h], 0) / 1326;
    const openerGain = [], defenderGain = [];
    for (let i = 0; i < P - 1; i++) {
      const mine = subs.filter((s) => s.p.i === i);
      const avgV = rootValue(i, mine.map((s) => openerValues(s.p, s.d1, s.d3, s.o2, s.o4, false)));
      const brV = rootValue(i, mine.map((s) => openerValues(s.p, s.d1, s.d3, null, null, true)));
      const r = row(R[i], 1);
      const gain = vec();
      for (let h = 0; h < N; h++) gain[h] = Math.max(brV[h], -blinds[i]) - (r[h] * avgV[h] + (1 - r[h]) * -blinds[i]);
      openerGain.push(comboW(gain));
    }
    for (const s of subs) {
      const r = row(R[s.p.i], 1);
      const avg = defenderValues(s.p, r, s.o2, s.o4, s.d3, false);
      const br = defenderValues(s.p, r, s.o2, s.o4, null, true);
      const gain = vec();
      for (let g = 0; g < N; g++) {
        const a = avg.d1vals.reduce((t, v, k) => t + s.d1[k * N + g] * v[g], 0);
        gain[g] = Math.max(...br.d1vals.map((v) => v[g])) - a;
      }
      defenderGain.push(comboW(gain));
    }
    return { openerGain, defenderGain, R, subs };
  }

  /**
   * Multiway risk after a cold call: each player k still to act behind the caller enters (overcall or squeeze)
   * with probability MULTIWAY_ALPHA * (how often k continues against this opener heads-up, averaged strategy).
   * If someone enters, the pot becomes three-way: the entrant adds o (minus a blind already posted) and takes
   * MULTIWAY_SHARE of the pot, the two original players keep their realised shares of the rest. The expected pot the
   * two players share is potEff; this is linear in the shares, so the leaf stays cheap.
   */
  function updateMultiway() {
    for (const p of pairs) {
      let none = 1, blind = 0;
      for (const k of pairs) {
        if (k.i !== p.i || k.j <= p.j) continue;
        let c = 0, tot = 0;
        for (let g = 0; g < N; g++) {
          const s = k.ad1[g] + k.ad1[N + g] + k.ad1[2 * N + g];
          const cont = s > 0 ? (k.ad1[N + g] + k.ad1[2 * N + g]) / s : 2 / 3;
          c += COMBOS[g] * cont;
          tot += COMBOS[g];
        }
        const w = Math.min(1, MULTIWAY_ALPHA * (c / tot));
        blind += none * w * blinds[k.j];
        none *= 1 - w;
      }
      p.pMulti = 1 - none;
      const enterBlind = p.pMulti > 0 ? blind / p.pMulti : 0;
      p.potEff = none * (p.D + 2 * p.o) + p.pMulti * (1 - MULTIWAY_SHARE) * (p.D + 3 * p.o - enterBlind);
    }
  }

  // ------------------------------------------------ CFR+ iterations
  const t0 = Date.now();
  let weightSum = 0; // sum of the linear averaging weights so far
  for (let t = 1; t <= iters; t++) {
    weightSum += t;
    if (t > 1) updateMultiway();
    // opener phase
    for (let i = 0; i < P - 1; i++) {
      const list = byOpener[i];
      const vals = list.map((p) => openerValues(p, p.sd1, p.sd3, p.so2, p.so4, false));
      const r = row(rootStrat[i], 1);
      list.forEach((p, k) => {
        const v = vals[k];
        // averages with the strategy played this iteration (own reach: root raise, then 4-bet)
        for (let a = 0; a < 3; a++) for (let h = 0; h < N; h++) p.ao2[a * N + h] += t * r[h] * p.so2[a * N + h];
        for (let a = 0; a < 2; a++) for (let h = 0; h < N; h++) p.ao4[a * N + h] += t * r[h] * p.so2[2 * N + h] * p.so4[a * N + h];
        cfrPlus(p.ro2, p.so2, 3, v.v2vals);
        if (!p.jam) cfrPlus(p.ro4, p.so4, 2, v.v4vals);
        p.pf = v.pf;
        p.cont = v.cont;
      });
      for (let a = 0; a < 2; a++) for (let h = 0; h < N; h++) rootAvg[i][a * N + h] += t * rootStrat[i][a * N + h];
      cfrPlus(rootReg[i], rootStrat[i], 2, [foldVec(i), rootValue(i, list)]);
    }
    for (let i = 0; i < P - 1; i++) {
      match(rootReg[i], 2, rootStrat[i]);
      for (const p of byOpener[i]) { match(p.ro2, 3, p.so2); match(p.ro4, 2, p.so4); }
    }
    // defender phase (against the updated opener strategies)
    for (const p of pairs) {
      const r = row(rootStrat[p.i], 1);
      const v = defenderValues(p, r, p.so2, p.so4, p.sd3, false);
      for (let a = 0; a < 3; a++) for (let g = 0; g < N; g++) p.ad1[a * N + g] += t * p.sd1[a * N + g];
      for (let a = 0; a < p.k3; a++) for (let g = 0; g < N; g++) p.ad3[a * N + g] += t * p.sd1[2 * N + g] * p.sd3[a * N + g];
      cfrPlus(p.rd1, p.sd1, 3, v.d1vals);
      cfrPlus(p.rd3, p.sd3, p.k3, v.d3vals);
    }
    for (const p of pairs) { match(p.rd1, 3, p.sd1); match(p.rd3, p.k3, p.sd3); }
    if (t === iters || (t & (t - 1)) === 0 && t >= 256) {
      const ex = exploitability();
      const mb = (xs) => (1000 * Math.max(...xs)).toFixed(1);
      log(`${spot.game} ${P}-max  iter ${t}  max exploitability: opener ${mb(ex.openerGain)} mbb, defender ${mb(ex.defenderGain)} mbb  (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
    }
  }

  // ------------------------------------------------ charts
  const ex = exploitability();
  const { R, subs } = ex;
  if (process.env.DEBUG) {
    for (let i = 0; i < P - 1; i++) {
      const mine = subs.filter((s) => s.p.i === i);
      const vals = mine.map((s) => openerValues(s.p, s.d1, s.d3, s.o2, s.o4, false));
      for (const c of (process.env.DEBUG).split(',')) {
        const h = CLASSES.indexOf(c);
        log(`${spot.game}${P} ${names[i]} ${c} raise=${R[i][N + h].toFixed(2)} V=${rootValue(i, vals)[h].toFixed(3)} ` + vals.map((v, k) => `${names[mine[k].p.j]}: pf ${v.pf[h].toFixed(2)} cont ${v.cont[h].toFixed(2)} call ${(1 - v.pf[h]).toFixed(2)}`).join(' | '));
      }
    }
  }
  const charts = [];
  const source = MODEL_SOURCE[spot.game];
  const base = { game: spot.game, players: P, stack: spot.stack, ante: spot.ante, source, solver: false };
  const percents = (strat, acts) => {
    const out = acts.map(() => []);
    for (let h = 0; h < N; h++) {
      const pc = toIntPercents(acts.map((a) => strat[a * N + h]));
      pc.forEach((x, k) => out[k].push(x));
    }
    return out;
  };
  for (let i = 0; i < P - 1; i++) {
    const sz = modelSizes(spot, i, P - 1);
    const [f] = percents(R[i], [1]);
    charts.push({ id: modelChartId(spot, 'rfi', names[i]), ...base, scenario: 'rfi', hero: names[i], actions: [{ a: 'raise', size: sz.open, f }] });
  }
  for (const s of subs) {
    const { p } = s;
    const [call, tb] = percents(s.d1, [1, 2]);
    charts.push({
      id: modelChartId(spot, 'vsOpen', names[p.j], names[p.i]), ...base, scenario: 'vsOpen', hero: names[p.j], villain: names[p.i],
      openSize: p.o, actions: [{ a: 'call', f: call }, { a: '3bet', size: p.t, f: tb }],
    });
  }
  for (const s of subs) {
    const { p } = s;
    const [call, fb] = percents(s.o2, [1, 2]);
    charts.push({
      id: modelChartId(spot, 'vs3bet', names[p.i], names[p.j]), ...base, scenario: 'vs3bet', hero: names[p.i], villain: names[p.j],
      openSize: p.o, threeBetSize: p.t,
      actions: [{ a: 'call', f: call }, p.jam ? { a: 'allin', f: fb } : { a: '4bet', size: p.q, f: fb }],
      note: '오픈 레인지 밖 핸드는 오픈했다고 가정한 최선 대응',
    });
  }
  return {
    charts,
    stats: {
      key: `${spot.game}-${P}`,
      openerGain: ex.openerGain,
      defenderGain: ex.defenderGain,
    },
  };
}

// ---------------------------------------------------------------- orchestration
const here = dirname(fileURLToPath(import.meta.url));
function loadEquity() {
  const raw = JSON.parse(readFileSync(join(here, '../web/public/charts/equity.json'), 'utf8'));
  const e = Buffer.from(raw.eq, 'base64');
  const u16 = new Uint16Array(e.buffer, e.byteOffset, e.byteLength / 2);
  const EQ = new Float64Array(N * N);
  for (let k = 0; k < N * N; k++) EQ[k] = u16[k] / 10000;
  const w = Buffer.from(raw.w, 'base64');
  const W = new Float64Array(N * N);
  for (let k = 0; k < N * N; k++) W[k] = w[k];
  return { EQ, W };
}

if (!isMainThread) {
  const { EQ, W } = loadEquity();
  const res = solveSpot(workerData.spot, EQ, W, workerData.iters, (m) => parentPort.postMessage({ log: m }));
  parentPort.postMessage({ done: res });
} else {
  const t0 = Date.now();
  // SPOTS: optional JSON list of {game, players, stack, ante}; OUT: optional output path
  const SPOTS = process.env.SPOTS ? JSON.parse(process.env.SPOTS) : MODEL_SPOTS;
  const out = process.env.OUT ? resolve(process.env.OUT) : join(here, '../web/public/charts/preflop-model.json');
  const queue = SPOTS.map((spot, k) => ({ spot, k })).sort((a, b) => b.spot.players - a.spot.players || b.spot.stack - a.spot.stack);
  const results = [];
  const runOne = ({ spot, k }) =>
    new Promise((res, rej) => {
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: { spot, iters: ITERS } });
      w.on('message', (m) => (m.log ? console.log(m.log) : res((results[k] = m.done))));
      w.once('error', rej);
    });
  // worker pool: at most (cores - 1) tables at once (each table holds ~50MB of leaf matrices)
  await Promise.all(
    Array.from({ length: Math.min(queue.length, Math.max(1, cpus().length - 1)) }, async () => {
      while (queue.length) await runOne(queue.shift());
    }),
  );
  const charts = results.flatMap((r) => r.charts);
  writeFileSync(out, JSON.stringify(charts));
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  console.log(`\nwrote ${charts.length} charts to ${out} (${(statSync(out).size / 1024).toFixed(0)} KB) in ${secs}s, ${ITERS} iterations`);

  // ------------------------------------------------ summary
  const pct = (f) => (f.reduce((t, x, h) => t + x * COMBOS[h], 0) / 1326).toFixed(1);
  const find = (game, P, sc, hero, villain) => charts.find((c) => c.game === game && c.players === P && c.stack === curStack && c.scenario === sc && c.hero === hero && c.villain === villain);
  for (const r of results) {
    const mb = (xs) => `max ${(1000 * Math.max(...xs)).toFixed(3)} / mean ${(1000 * xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(3)}`;
    console.log(`${r.stats.key}: exploitability (mbb per hand) opener ${mb(r.stats.openerGain)}, defender ${mb(r.stats.defenderGain)}`);
  }
  let curStack = 0;
  for (const s of SPOTS) {
    curStack = s.stack;
    const names = seatNames(s.players);
    const sz = (i, j) => { const z = modelSizes(s, i, j); return `${z.open}/${z.threeBet}/${z.fourBetIsAllIn ? 'jam' : z.fourBet}`; };
    const P = s.players;
    const rfi = names.slice(0, -1).map((n) => `${n} ${pct(find(s.game, s.players, 'rfi', n).actions[0].f)}%`);
    console.log(`\n${s.game} ${s.players}-max ${s.stack}bb RFI: ${rfi.join('  ')}`);
    console.log(`  sizes open/3bet/4bet: UTG vs HJ ${sz(0, 1)}, CO vs BTN ${sz(P - 4, P - 3)}, BTN vs BB ${sz(P - 3, P - 1)}, SB vs BB ${sz(P - 2, P - 1)}`);
    const bb = names.slice(0, -1).map((n) => {
      const c = find(s.game, s.players, 'vsOpen', 'BB', n);
      return `${n} ${pct(c.actions[0].f)}+${pct(c.actions[1].f)}`;
    });
    console.log(`  BB defence (call+3bet) vs: ${bb.join('  ')}`);
    const bc = find(s.game, s.players, 'vsOpen', 'BTN', 'CO');
    console.log(`  BTN vs CO: call ${pct(bc.actions[0].f)}%  3bet ${pct(bc.actions[1].f)}%`);
    const sb = find(s.game, s.players, 'vsOpen', 'SB', 'BTN');
    console.log(`  SB vs BTN: call ${pct(sb.actions[0].f)}%  3bet ${pct(sb.actions[1].f)}%`);
    // response to a 3-bet as a share of the opening range
    const open = find(s.game, s.players, 'rfi', 'BTN').actions[0].f;
    const v3 = find(s.game, s.players, 'vs3bet', 'BTN', 'BB');
    const inRange = (f) => ((100 * f.reduce((t, x, h) => t + x * open[h] * COMBOS[h], 0)) / open.reduce((t, x, h) => t + x * 100 * COMBOS[h], 0)).toFixed(1);
    console.log(`  BTN open vs BB 3bet: call ${inRange(v3.actions[0].f)}%  ${v3.actions[1].a} ${inRange(v3.actions[1].f)}% of the opening range`);
  }
}
