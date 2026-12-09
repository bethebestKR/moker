/**
 * Independent QA: oracle hand evaluator + oracle pot/payout calculator, cross-checked
 * against src/shared/cards.ts evaluate() and src/shared/engine.ts full-hand play.
 *
 * The oracle code below deliberately does NOT import the engine's evaluator.
 */
import { describe, expect, it } from 'vitest';
import { evaluate } from '../../src/shared/cards';
import { act, foldOutOfTurn, legalActions, makeSeat, newGame, startHand, type GameState } from '../../src/shared/engine';

// ---------------------------------------------------------------- rng
export function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- oracle evaluator
const RANK_CH = '23456789TJQKA';
const CAT_KO = ['하이카드', '원페어', '투페어', '트리플', '스트레이트', '플러시', '풀하우스', '포카드', '스트레이트 플러시'];
type Key = number[]; // [category, tiebreak...] compared lexicographically

function r(c: string) {
  return RANK_CH.indexOf(c[0]) + 2;
}

function oracle5(cards: string[]): Key {
  const rs = cards.map(r);
  const suitSet = new Set(cards.map((c) => c[1]));
  const isFlush = suitSet.size === 1;
  const cnt: Record<number, number> = {};
  for (const x of rs) cnt[x] = (cnt[x] || 0) + 1;
  const distinct = Object.keys(cnt).map(Number);
  // straight: 5 distinct ranks forming a run; ace may be low
  let sHigh = 0;
  if (distinct.length === 5) {
    const set = new Set(distinct);
    for (let hi = 14; hi >= 5; hi--) {
      let ok = true;
      for (let k = 0; k < 5; k++) {
        const need = hi - k === 1 ? 14 : hi - k;
        if (!set.has(need)) ok = false;
      }
      if (ok) {
        sHigh = hi;
        break;
      }
    }
  }
  const byGroup = distinct.sort((a, b) => cnt[b] - cnt[a] || b - a);
  const shape = byGroup.map((x) => cnt[x]).join('');
  const desc = [...rs].sort((a, b) => b - a);
  if (sHigh && isFlush) return [8, sHigh];
  if (shape === '41') return [7, ...byGroup];
  if (shape === '32') return [6, ...byGroup];
  if (isFlush) return [5, ...desc];
  if (sHigh) return [4, sHigh];
  if (shape === '311') return [3, ...byGroup];
  if (shape === '221') return [2, ...byGroup];
  if (shape === '2111') return [1, ...byGroup];
  return [0, ...desc];
}

export function cmpKey(a: Key, b: Key): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export function oracle7(cards: string[]): Key {
  let best: Key | null = null;
  const n = cards.length;
  const idx = [0, 1, 2, 3, 4];
  // enumerate by excluding 2 cards (n=7) generically
  const combos: number[][] = [];
  const rec = (start: number, acc: number[]) => {
    if (acc.length === 5) return void combos.push(acc.slice());
    for (let i = start; i < n; i++) {
      acc.push(i);
      rec(i + 1, acc);
      acc.pop();
    }
  };
  rec(0, []);
  void idx;
  for (const cmb of combos) {
    const k = oracle5(cmb.map((i) => cards[i]));
    if (!best || cmpKey(k, best) > 0) best = k;
  }
  return best!;
}

function deck() {
  const d: string[] = [];
  for (const s of 'shdc') for (const x of RANK_CH) d.push(x + s);
  return d;
}
function drawN(rand: () => number, n: number, from = deck()) {
  const d = from.slice();
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d.slice(0, n);
}

// ---------------------------------------------------------------- oracle pots
/**
 * Independent payout calculator. Input per seat: contribution, folded, hand key (null if folded).
 * Slices between contribution levels; eligible = non-folded with contribution >= level top.
 * Adjacent slices with identical eligible sets are merged (one pot). Slices with no eligible
 * player (dead money above every live level) are added to the previous pot (documented engine
 * behaviour). Odd chips go one by one starting with the first winner left of the dealer.
 */
export function oraclePayout(
  players: { seat: number; contributed: number; folded: boolean; key: Key | null }[],
  dealer: number,
  maxSeats: number,
): { payout: Map<number, number>; pots: { amount: number; eligible: number[]; winners: number[] }[]; lostChips: number } {
  const levels = [...new Set(players.map((p) => p.contributed).filter((c) => c > 0))].sort((a, b) => a - b);
  const pots: { amount: number; eligible: number[]; winners: number[] }[] = [];
  let prev = 0;
  let orphan = 0;
  for (const lv of levels) {
    let amount = 0;
    for (const p of players) amount += Math.max(0, Math.min(p.contributed, lv) - Math.min(p.contributed, prev));
    const eligible = players.filter((p) => !p.folded && p.contributed >= lv).map((p) => p.seat).sort((a, b) => a - b);
    prev = lv;
    if (eligible.length === 0) {
      if (pots.length) pots[pots.length - 1].amount += amount;
      else orphan += amount;
      continue;
    }
    const last = pots[pots.length - 1];
    if (last && last.eligible.join(',') === eligible.join(',')) last.amount += amount;
    else pots.push({ amount, eligible, winners: [] });
  }
  const payout = new Map<number, number>();
  const live = players.filter((p) => !p.folded);
  if (pots.length === 0 && orphan > 0 && live.length > 0) {
    // money exists but no live player contributed: the remaining live player must still win it
    pots.push({ amount: orphan, eligible: live.map((p) => p.seat), winners: [] });
    orphan = 0;
  }
  const keyOf = new Map(players.map((p) => [p.seat, p.key]));
  const leftOf = (s: number) => (s - dealer - 1 + maxSeats) % maxSeats;
  for (const pot of pots) {
    let winners: number[];
    if (pot.eligible.length === 1) winners = pot.eligible.slice();
    else {
      let bestK: Key | null = null;
      winners = [];
      for (const s of pot.eligible) {
        const k = keyOf.get(s)!;
        const c = bestK ? cmpKey(k, bestK) : 1;
        if (c > 0) {
          bestK = k;
          winners = [s];
        } else if (c === 0) winners.push(s);
      }
    }
    winners.sort((a, b) => leftOf(a) - leftOf(b));
    pot.winners = winners;
    const share = Math.floor(pot.amount / winners.length);
    let odd = pot.amount % winners.length;
    for (const w of winners) {
      payout.set(w, (payout.get(w) ?? 0) + share + (odd > 0 ? 1 : 0));
      if (odd > 0) odd--;
    }
  }
  return { payout, pots, lostChips: orphan };
}

// ---------------------------------------------------------------- 1) evaluator cross-check
describe('QA evaluator cross-validation', () => {
  it('oracle sanity on hand-picked hands', () => {
    const k = (s: string) => oracle7(s.split(' '));
    expect(cmpKey(k('As 2d 3c 4h 5s Kd Qc'), k('6s 2d 3c 4h 5s Kd Qc'))).toBeLessThan(0); // wheel < 6-high
    expect(k('As 2d 3c 4h 5s Kd Qc')[0]).toBe(4);
    expect(k('As Ks Qs Js Ts 2d 3c')[0]).toBe(8);
    expect(k('Ah 2h 3h 4h 5h Kd Qc')).toEqual([8, 5]);
    expect(cmpKey(k('Ah Ad Kc 7d 3s 2c 9h'), k('Ah Ad Qc 7d 3s 2c 9h'))).toBeGreaterThan(0);
    // two pair: best two pairs from three pairs, kicker can be the third pair's rank
    expect(k('Ah Ad Kc Kd Qs Qc 2h')).toEqual([2, 14, 13, 12]);
    // flush beats straight, full house beats flush
    expect(cmpKey(k('2h 7h 9h Jh Kh Td Qc'), k('9c Td Jd Qs Kc 2h 3h'))).toBeGreaterThan(0);
  });

  it('evaluate() agrees with oracle on >=200k random 7-card hands (pairwise order + category)', () => {
    const rand = mulberry(20261209);
    const PAIRS = 110_000; // 220k evaluations
    let catMismatch = 0;
    let orderMismatch = 0;
    let ties = 0;
    const examples: string[] = [];
    for (let i = 0; i < PAIRS; i++) {
      // half of the pairs share a board (realistic showdowns), half independent
      let a: string[], b: string[];
      if (i % 2 === 0) {
        const cs = drawN(rand, 9);
        a = [cs[0], cs[1], ...cs.slice(4)];
        b = [cs[2], cs[3], ...cs.slice(4)];
      } else {
        a = drawN(rand, 7);
        b = drawN(rand, 7);
      }
      const ea = evaluate(a), eb = evaluate(b);
      const oa = oracle7(a), ob = oracle7(b);
      if (ea.name !== CAT_KO[oa[0]] || eb.name !== CAT_KO[ob[0]] || ea.category !== oa[0]) {
        catMismatch++;
        if (examples.length < 5) examples.push(`cat ${a.join(' ')} engine=${ea.name} oracle=${CAT_KO[oa[0]]}`);
      }
      const se = Math.sign(ea.score - eb.score), so = Math.sign(cmpKey(oa, ob));
      if (so === 0) ties++;
      if (se !== so) {
        orderMismatch++;
        if (examples.length < 5) examples.push(`order ${a.join(' ')} vs ${b.join(' ')} engine=${se} oracle=${so}`);
      }
    }
    console.log(`[QA eval] pairs=${PAIRS} evals=${PAIRS * 2} catMismatch=${catMismatch} orderMismatch=${orderMismatch} ties=${ties}`);
    expect(examples).toEqual([]);
    expect(catMismatch + orderMismatch).toBe(0);
  }, 120_000);

  it('evaluate() agrees with oracle on targeted rare categories (SF, quads, boats, wheel, flush kickers)', () => {
    const rand = mulberry(7);
    let n = 0;
    let bad = 0;
    // build biased hands: draw from a reduced deck (2 suits, few ranks) to force rare categories
    const subdecks = [
      deck().filter((c) => 'A2345'.includes(c[0])),
      deck().filter((c) => 'hs'.includes(c[1])),
      deck().filter((c) => 'AKQJT9'.includes(c[0])),
      deck().filter((c) => c[1] === 'h' || c[0] === 'A'),
    ];
    for (let i = 0; i < 40_000; i++) {
      const sd = subdecks[i % subdecks.length];
      const cs = drawN(rand, 9, sd);
      const a = [cs[0], cs[1], ...cs.slice(4)], b = [cs[2], cs[3], ...cs.slice(4)];
      const se = Math.sign(evaluate(a).score - evaluate(b).score);
      const so = Math.sign(cmpKey(oracle7(a), oracle7(b)));
      n += 2;
      if (se !== so || evaluate(a).category !== oracle7(a)[0]) bad++;
    }
    console.log(`[QA eval-rare] evals=${n} mismatches=${bad}`);
    expect(bad).toBe(0);
  }, 120_000);
});

// ---------------------------------------------------------------- 2) full-hand fuzz
interface Fail {
  kind: string;
  detail: string;
}

const snap = (gs: GameState) => JSON.stringify(gs);

function liveSeats(gs: GameState) {
  return gs.seats.filter((s) => s && s.inHand && !s.folded);
}

/** Play one hand with random (legal + illegal) actions, verifying invariants. */
function fuzzHand(gs: GameState, blinds: { sb: number; bb: number; ante: number }, rand: () => number, fails: Fail[], stats: Record<string, number>, ootP: number) {
  const before = new Map<number, number>();
  for (const s of gs.seats) if (s) before.set(s.seat, s.stack);
  const totalBefore = [...before.values()].reduce((a, b) => a + b, 0);
  const prevDealer = gs.dealer;
  if (!startHand(gs, blinds, rand)) return false;
  const h = gs.hand!;
  stats.hands++;
  // BUG-1 marker: the only remaining live player never put a chip in (blinds folded out of turn)
  let bug1 = false;
  const add = (kind0: string, detail: string) => {
    const kind = bug1 ? 'BUG1:' + kind0 : kind0;
    if (fails.filter((f) => f.kind === kind).length < 3) fails.push({ kind, detail });
    stats['fail:' + kind] = (stats['fail:' + kind] ?? 0) + 1;
  };
  void prevDealer;

  // independent betting tracker (per street): current bet & last full raise size
  let street = h.street;
  let curBet = 0;
  let lastFull = h.bb;
  {
    // blinds
    for (const s of gs.seats) if (s && s.inHand) curBet = Math.max(curBet, s.bet);
    curBet = h.bb; // engine/convention: preflop bet to call is the full BB
  }
  // first to act preflop: first seat left of BB that can act
  const canAct = (i: number) => {
    const s = gs.seats[i];
    return !!s && s.inHand && !s.folded && !s.allIn;
  };
  const nextFrom = (from: number, pred: (i: number) => boolean) => {
    for (let k = 1; k <= gs.maxSeats; k++) {
      const i = (from + k) % gs.maxSeats;
      if (pred(i)) return i;
    }
    return -1;
  };
  if (!h.done && h.toAct !== null) {
    const exp = nextFrom(h.bbSeat, canAct);
    if (exp !== h.toAct) add('preflop-first-actor', `expected ${exp} got ${h.toAct} dealer=${h.dealer} bb=${h.bbSeat}`);
  }

  let guard = 0;
  while (!h.done && guard++ < 400) {
    if (h.street !== street) {
      street = h.street;
      curBet = 0;
      lastFull = h.bb;
      const exp = nextFrom(h.dealer, canAct);
      if (h.toAct !== exp) add('postflop-first-actor', `street=${street} expected ${exp} got ${h.toAct}`);
    }
    const seat = h.toAct;
    if (seat === null) {
      add('stuck-null-toact', `street=${h.street}`);
      break;
    }
    const s = gs.seats[seat]!;
    let l = legalActions(gs, seat);
    if (!l) {
      add('no-legal', `seat ${seat}`);
      break;
    }
    // ---- legal-action invariants vs. tracker
    const toCall = Math.max(0, curBet - s.bet);
    if (l.check !== (toCall === 0)) add('check-flag', `toCall=${toCall} check=${l.check}`);
    if (toCall > 0 && l.call !== Math.min(toCall, s.stack)) add('call-amount', `toCall=${toCall} stack=${s.stack} call=${l.call}`);
    if (l.raise) {
      const maxTo = s.bet + s.stack;
      const wantMin = curBet === 0 ? Math.min(h.bb, maxTo) : Math.min(curBet + lastFull, maxTo);
      if (l.raise.min !== wantMin || l.raise.max !== maxTo) add('raise-bounds', `min ${l.raise.min} want ${wantMin}, max ${l.raise.max} want ${maxTo}`);
    }

    // ---- occasionally try illegal things; they must be rejected with no state change
    const x0 = rand();
    if (x0 < 0.05) {
      const other = nextFrom(seat, (i) => !!gs.seats[i] && i !== seat);
      if (other >= 0) {
        const sn = snap(gs);
        const res = act(gs, other, 'call');
        if (res.ok || snap(gs) !== sn) add('out-of-turn-accepted', `seat ${other} acted while toAct=${seat}`);
      }
    } else if (x0 < 0.08 && !l.check) {
      const sn = snap(gs);
      const res = act(gs, seat, 'check');
      if (res.ok || snap(gs) !== sn) add('check-facing-bet-accepted', '');
    } else if (x0 < 0.12 && l.raise && l.raise.min < l.raise.max && l.raise.min - 1 > curBet) {
      const sn = snap(gs);
      const res = act(gs, seat, 'raise', l.raise.min - 1);
      if (res.ok || snap(gs) !== sn) add('under-min-raise-accepted', `to ${l.raise.min - 1} min ${l.raise.min}`);
    } else if (x0 < 0.14 && !l.raise) {
      const sn = snap(gs);
      const res = act(gs, seat, 'raise', curBet * 3 + 100);
      if (res.ok || snap(gs) !== sn) add('raise-when-not-allowed-accepted', '');
    }

    // ---- out-of-turn fold of a random other live player (simulates leave / kick)
    if (rand() < ootP) {
      const cand = gs.seats.filter((o) => o && o.inHand && !o.folded && o.seat !== seat);
      if (cand.length) {
        const o = cand[Math.floor(rand() * cand.length)]!;
        foldOutOfTurn(gs, o.seat);
        stats.outOfTurnFolds++;
        if (h.done) break;
        if (h.street !== street) continue;
        if (h.toAct !== seat) continue; // re-evaluate
        l = legalActions(gs, seat)!;
      }
    }

    // ---- choose a legal action
    const x = rand();
    let type: 'fold' | 'check' | 'call' | 'raise' | 'allin';
    let amount = 0;
    if (x < 0.12 && !l.check) type = 'fold';
    else if (x < 0.14) type = 'fold'; // fold even when check is possible
    else if (x < 0.55 || !l.raise) type = l.check ? 'check' : 'call';
    else {
      type = 'raise';
      const y = rand();
      if (y < 0.3) amount = l.raise.min;
      else if (y < 0.45) amount = l.raise.max;
      else if (y < 0.5) amount = l.raise.max + 1 + Math.floor(rand() * 1000); // above stack -> clamp
      else if (y < 0.55) {
        type = 'allin';
      } else amount = l.raise.min + Math.floor(rand() * (l.raise.max - l.raise.min + 1));
    }
    const preBet = s.bet, preContrib = s.contributed, preStreet = h.street;
    const res = act(gs, seat, type, amount);
    if (!res.ok) {
      add('legal-action-rejected', `${type} ${amount} legal=${JSON.stringify(l)} err=${res.error}`);
      break;
    }
    // update tracker based on what happened
    const put = s.contributed - preContrib;
    const newBet = preBet + put;
    void preStreet;
    if (put < 0) add('negative-put', '');
    if ((type === 'raise' || (type === 'allin' && l.raise)) && newBet > curBet) {
      const inc = newBet - curBet;
      if (inc >= lastFull) lastFull = inc;
      curBet = newBet;
    } else if (newBet > curBet) {
      add('call-exceeded-bet', `newBet ${newBet} curBet ${curBet}`);
    }
    if (type === 'raise' && amount > (l.raise?.max ?? 0) && newBet !== l.raise!.max) add('over-stack-not-clamped', '');
  }
  if (!h.done) {
    add('hand-not-finished', `street=${h.street} toAct=${h.toAct}`);
    return true;
  }

  // ---- post-hand verification
  {
    const lv = liveSeats(gs);
    bug1 = lv.length === 1 && lv[0]!.contributed === 0;
  }
  const totalAfter = gs.seats.reduce((a, s) => a + (s ? s.stack : 0), 0);
  if (totalAfter !== totalBefore) add('chip-conservation', `before ${totalBefore} after ${totalAfter} pots=${JSON.stringify(h.pots)}`);
  if (gs.seats.some((s) => s && (s.stack < 0 || !Number.isInteger(s.stack)))) add('bad-stack', '');
  const dealt = gs.seats.filter((s) => s && s.inHand)!;
  const live = liveSeats(gs);
  const showdown = h.street === 'showdown';
  if (showdown && h.board.length !== 5) add('board-incomplete', `${h.board.length}`);
  // all dealt cards distinct
  const allCards = [...h.board, ...dealt.flatMap((s) => s!.hole)];
  if (new Set(allCards).size !== allCards.length) add('duplicate-cards', allCards.join(' '));
  const players = dealt.map((s) => ({
    seat: s!.seat,
    contributed: s!.contributed,
    folded: s!.folded,
    key: s!.folded ? null : live.length > 1 ? oracle7([...s!.hole, ...h.board]) : [0],
  }));
  const orc = oraclePayout(players, h.dealer, gs.maxSeats);
  for (const s of dealt) {
    const exp = before.get(s!.seat)! - s!.contributed + (orc.payout.get(s!.seat) ?? 0);
    if (exp !== s!.stack) {
      add('payout-mismatch', `seat ${s!.seat} expected ${exp} got ${s!.stack}; contribs=${JSON.stringify(players.map((p) => [p.seat, p.contributed, p.folded]))} orcPots=${JSON.stringify(orc.pots)} enginePots=${JSON.stringify(h.pots.map((p) => [p.amount, p.winners.map((w) => [w.seat, w.amount])]))}`);
      break;
    }
  }
  // winners listed by engine must match oracle per pot
  if (h.pots.length !== orc.pots.length) add('pot-count', `engine ${h.pots.length} oracle ${orc.pots.length}`);
  else
    h.pots.forEach((p, i) => {
      const ew = p.winners.map((w) => w.seat).join(',');
      const ow = orc.pots[i].winners.join(',');
      if (p.amount !== orc.pots[i].amount || ew !== ow) add('pot-winners', `pot ${i}: engine ${p.amount}->[${ew}] oracle ${orc.pots[i].amount}->[${ow}]`);
    });
  if (live.length === 1 && showdown) add('showdown-with-one-live', '');
  stats.pots += h.pots.length;
  if (h.pots.length > 1) stats.sidePotHands++;
  if (h.pots.some((p) => p.winners.length > 1)) stats.splitPotHands++;
  if (showdown) stats.showdowns++;
  return true;
}

describe('QA full-hand fuzz vs oracle', () => {
  it.each([
    [424242, 0.0, 4000],
    [777, 0.02, 4000],
    [99, 0.08, 4000],
  ])('random hands seed=%i outOfTurnFoldP=%f sessions=%i (2–9 players, tiny stacks, antes)', (seed, ootP, SESSIONS) => {
    const rand = mulberry(seed);
    const fails: Fail[] = [];
    const stats: Record<string, number> = { hands: 0, pots: 0, sidePotHands: 0, splitPotHands: 0, showdowns: 0, outOfTurnFolds: 0, sessions: 0 };
    for (let g = 0; g < SESSIONS; g++) {
      stats.sessions++;
      const maxSeats = 2 + Math.floor(rand() * 8);
      const gs = newGame(maxSeats);
      const sb = 1 + Math.floor(rand() * 5);
      const bb = sb + Math.floor(rand() * (sb + 1));
      const ante = rand() < 0.4 ? Math.floor(rand() * 4) : 0;
      const mkStack = () => {
        const y = rand();
        if (y < 0.25) return 1 + Math.floor(rand() * (bb + ante + 1)); // tiny: smaller than blind/ante
        if (y < 0.6) return 1 + Math.floor(rand() * 40 * bb);
        return 1 + Math.floor(rand() * 300 * bb);
      };
      for (let i = 0; i < maxSeats; i++) if (rand() < 0.85) gs.seats[i] = makeSeat(i, 'u' + i, 'P' + i, mkStack());
      for (let hand = 0; hand < 12; hand++) {
        // random seat churn between hands: leave / new player / rebuy
        for (let i = 0; i < maxSeats; i++) {
          const y = rand();
          if (!gs.seats[i] && y < 0.1) gs.seats[i] = makeSeat(i, 'n' + i + hand, 'N' + i, mkStack());
          else if (gs.seats[i] && y < 0.04) gs.seats[i] = null;
          else if (gs.seats[i] && gs.seats[i]!.stack === 0 && y < 0.3) gs.seats[i]!.stack = mkStack();
          if (gs.seats[i]) gs.seats[i]!.dealIn = rand() > 0.05; // sitting out
        }
        if (!fuzzHand(gs, { sb, bb, ante }, rand, fails, stats, ootP)) continue;
      }
    }
    console.log('[QA fuzz] stats', JSON.stringify(stats));
    console.log('[QA fuzz] failures', JSON.stringify(fails, null, 1));
    // Known/expected failures are reported in confirmed-bugs.test.ts; here we only list everything.
    expect(stats.hands).toBeGreaterThan(5000);
    expect(fails.filter((f) => !KNOWN.has(f.kind))).toEqual([]);
  }, 300_000);
});

/** Failure kinds that are explained by confirmed bugs (see confirmed-bugs.test.ts). Filled after analysis. */
const KNOWN = { has: (k: string) => k.startsWith('BUG1:') };
