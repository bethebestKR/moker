/**
 * Independent QA: targeted betting-rule scenarios for src/shared/engine.ts.
 *
 * Tests named "BUG-n" are CONFIRMED defects and are EXPECTED TO FAIL until fixed.
 * Tests named "DEVIATION-n" document behaviour that differs from standard (TDA) rules.
 * Tests named "OBSERVED" only pin current behaviour for the report (they pass).
 * Everything else is a positive verification and should pass.
 */
import { describe, expect, it } from 'vitest';
import { act, foldOutOfTurn, legalActions, makeSeat, newGame, startHand, type GameState } from '../../src/shared/engine';

const B = { sb: 10, bb: 20, ante: 0 };
function rng(seed = 1) {
  return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
}
/** stacks[i] = null -> empty seat */
function table(stacks: (number | null)[], max = stacks.length) {
  const gs = newGame(max);
  stacks.forEach((st, i) => {
    if (st !== null) gs.seats[i] = makeSeat(i, 'u' + i, 'P' + i, st);
  });
  return gs;
}
const chips = (gs: GameState) => gs.seats.reduce((a, s) => a + (s ? s.stack + (gs.hand && !gs.hand.done ? s.contributed : 0) : 0), 0);
const ok = (r: { ok: boolean }) => expect(r.ok).toBe(true);
const rejected = (gs: GameState, f: () => { ok: boolean }) => {
  const before = JSON.stringify(gs);
  const r = f();
  expect(r.ok).toBe(false);
  expect(JSON.stringify(gs)).toBe(before);
};

// =====================================================================================
describe('CONFIRMED BUGS (expected to fail until fixed)', () => {
  it('BUG-1: blinds vanish when both blinds fold out of turn and the winner put no chips in', () => {
    // 3-handed cash table, dealer 0, SB 1, BB 2, UTG(=dealer) 0 to act.
    // SB and BB leave the table (table.ts leaveSeat -> foldOutOfTurn) before seat 0 acts.
    const gs = table([1000, 1000, 1000]);
    startHand(gs, B, rng());
    const h = gs.hand!;
    expect([h.dealer, h.sbSeat, h.bbSeat, h.toAct]).toEqual([0, 1, 2, 0]);
    foldOutOfTurn(gs, 1);
    foldOutOfTurn(gs, 2);
    expect(h.done).toBe(true);
    // expected: seat 0 wins the 30 chips of blinds; actual: pots=[] and 30 chips disappear
    expect(h.pots.reduce((a, p) => a + p.amount, 0)).toBe(30);
    expect(gs.seats[0]!.stack).toBe(1030);
    expect(chips(gs)).toBe(3000);
  });

  it('BUG-2: non-numeric raise amount (e.g. "abc" sent over the websocket) is accepted and turns stacks into NaN', () => {
    // table.ts passes msg.amount ?? 0 straight into act(); JSON can carry a string.
    const gs = table([1000, 1000, 1000]);
    startHand(gs, B, rng());
    const res = act(gs, 0, 'raise', 'abc' as unknown as number);
    // expected: rejected, nothing changes
    expect(res.ok).toBe(false);
    expect(Number.isFinite(gs.seats[0]!.stack)).toBe(true);
    expect(Number.isFinite(gs.hand!.currentBet)).toBe(true);
  });

  it('BUG-2b (fixed): a NaN raise is rejected; the attacker is still to act and chips are intact', () => {
    const gs = table([1000, 1000, 1000]);
    startHand(gs, B, rng());
    expect(act(gs, 0, 'raise', NaN).ok).toBe(false);
    expect(gs.hand!.toAct).toBe(0);
    const l = legalActions(gs, 0)!;
    expect(l.call).toBe(20);
    expect(l.raise!.min).toBe(40);
    act(gs, 0, 'fold');
    act(gs, 1, 'fold');
    expect(chips(gs)).toBe(3000);
  });

  it('BUG-3: SB facing a BB who is all-in for LESS than the SB is forced to act; fold/timeout forfeits the uncalled excess', () => {
    // Heads-up: dealer/SB seat 0 has 1000, BB seat 1 has only 5 chips.
    // SB has already matched (and exceeded) the BB's all-in, so no decision is needed:
    // the 5 excess is uncalled and the hand should run out to showdown.
    const gs = table([1000, 5]);
    startHand(gs, B, rng());
    const h = gs.hand!;
    expect(h.sbSeat).toBe(0);
    // Engine: currentBet stays 20, SB is asked to "call 10" (and can fold).
    // Expected: hand is already all-in -> runs out immediately.
    expect(h.done).toBe(true);
  });

  it('BUG-3b (fixed): SB is never asked to act against a BB all-in for less, so cannot be auto-folded', () => {
    const gs = table([1000, 5]);
    startHand(gs, B, rng());
    expect(legalActions(gs, 0)).toBe(null);
    expect(gs.hand!.done).toBe(true);
    // seat 0 posted 10 against an all-in of 5: at most 5 can be at risk
    expect(gs.seats[0]!.stack).toBeGreaterThanOrEqual(995);
    expect(chips(gs)).toBe(1005);
  });

  it('BUG-4: a new player who sits down left of the button takes the button immediately; the same players then pay SB and BB twice in a row', () => {
    // seats 0,2,4 occupied (6-max). Hand 1: D=0, SB=2, BB=4.
    const gs = table([1000, null, 1000, null, 1000, null], 6);
    startHand(gs, B, rng());
    let h = gs.hand!;
    expect([h.dealer, h.sbSeat, h.bbSeat]).toEqual([0, 2, 4]);
    // fold around: seat 0 folds, seat 2 folds -> BB wins
    act(gs, h.toAct!, 'fold');
    act(gs, h.toAct!, 'fold');
    expect(h.done).toBe(true);
    // new player sits in seat 1 (between button and SB) and is dealt in right away
    gs.seats[1] = makeSeat(1, 'new', 'NEW', 1000);
    startHand(gs, B, rng(2));
    h = gs.hand!;
    const observed = { dealer: h.dealer, sb: h.sbSeat, bb: h.bbSeat };
    // Observed: { dealer: 1 (newcomer, posts nothing), sb: 2 (again), bb: 4 (again) }
    // Expected (any standard button rule): blinds move on; seat 4 must not post BB twice in a row.
    expect(observed.bb).not.toBe(4);
    expect(observed.sb).not.toBe(2);
  });
});

// =====================================================================================
describe('DEVIATIONS from TDA rules', () => {
  it('DEVIATION-1 (TDA Rule 43): multiple short all-ins that together make a full raise do not reopen betting', () => {
    // 4-handed: D=0, SB=1, BB=2, UTG=3.
    const gs = table([150, 205, 1000, 1000]);
    startHand(gs, B, rng());
    ok(act(gs, 3, 'raise', 100)); // full raise (+80), min raise now 80
    ok(act(gs, 0, 'allin')); // to 150 (+50, incomplete)
    ok(act(gs, 1, 'allin')); // to 205 (+55, incomplete)
    ok(act(gs, 2, 'call')); // BB calls 205 and can still respond to a re-raise
    // UTG now faces 105 more, which is >= the last full raise (80): TDA says UTG may re-raise.
    // (If nobody could respond, refusing the pointless raise would be correct.)
    const l = legalActions(gs, 3)!;
    expect(l.call).toBe(105);
    expect(l.raise).not.toBe(null); // engine: null
  });
});

// =====================================================================================
describe('OBSERVED button / blind behaviour (pinned, not asserted as bugs)', () => {
  it('OBSERVED: when the BB busts, the next player skips the big blind (moving button, no dead button)', () => {
    const gs = table([1000, 1000, 1000, 1000]);
    startHand(gs, B, rng());
    const h1 = gs.hand!;
    expect([h1.dealer, h1.sbSeat, h1.bbSeat]).toEqual([0, 1, 2]);
    // simulate seat 2 busting / leaving after hand 1
    act(gs, 3, 'fold');
    act(gs, 0, 'fold');
    act(gs, 1, 'fold');
    gs.seats[2] = null;
    startHand(gs, B, rng(3));
    const h2 = gs.hand!;
    // seat 3 was next in line for BB but posts only the SB; seat 0 posts BB.
    expect([h2.dealer, h2.sbSeat, h2.bbSeat]).toEqual([1, 3, 0]);
  });

  it('OBSERVED: 3-handed -> heads-up transition can make the same player post BB twice in a row', () => {
    const gs = table([1000, 1000, 1000]);
    startHand(gs, B, rng());
    expect([gs.hand!.dealer, gs.hand!.sbSeat, gs.hand!.bbSeat]).toEqual([0, 1, 2]);
    act(gs, 0, 'fold');
    act(gs, 1, 'fold');
    gs.seats[0] = null; // dealer leaves
    startHand(gs, B, rng(4));
    expect([gs.hand!.dealer, gs.hand!.sbSeat, gs.hand!.bbSeat]).toEqual([1, 1, 2]); // seat 2 BB again
  });

  it('OBSERVED: a folded player who still has chips in front may fold out of turn; dead money above all live levels goes to the remaining pot', () => {
    // UTG raises to 200, short stack calls all-in 50, blinds still to act; UTG leaves (foldOutOfTurn).
    // UTG's uncalled 150 is NOT returned (forfeited to the all-in player).
    const gs = table([50, 1000, 1000, 1000]);
    startHand(gs, B, rng());
    ok(act(gs, 3, 'raise', 200));
    ok(act(gs, 0, 'call')); // all-in 50
    foldOutOfTurn(gs, 3);
    ok(act(gs, 1, 'fold'));
    ok(act(gs, 2, 'fold'));
    expect(gs.hand!.done).toBe(true);
    expect(gs.seats[0]!.stack).toBe(200 + 50 + 10 + 20);
    expect(gs.seats[3]!.stack).toBe(800);
  });
});

// =====================================================================================
describe('Verified betting rules', () => {
  it('heads-up: dealer posts SB, acts first preflop and last on every postflop street', () => {
    const gs = table([1000, 1000]);
    startHand(gs, B, rng());
    const h = gs.hand!;
    expect(h.sbSeat).toBe(h.dealer);
    expect(h.toAct).toBe(h.dealer);
    ok(act(gs, h.dealer, 'call'));
    ok(act(gs, h.bbSeat, 'check'));
    for (const st of ['flop', 'turn', 'river']) {
      expect(h.street).toBe(st);
      expect(h.toAct).toBe(h.bbSeat);
      ok(act(gs, h.bbSeat, 'check'));
      expect(h.toAct).toBe(h.dealer);
      ok(act(gs, h.dealer, 'check'));
    }
    expect(h.done).toBe(true);
  });

  it('multiway: preflop starts left of BB, postflop starts left of dealer (skipping folded / all-in)', () => {
    const gs = table([1000, 1000, 1000, 1000, 1000]);
    startHand(gs, B, rng());
    const h = gs.hand!;
    expect([h.dealer, h.sbSeat, h.bbSeat, h.toAct]).toEqual([0, 1, 2, 3]);
    ok(act(gs, 3, 'call'));
    ok(act(gs, 4, 'call'));
    ok(act(gs, 0, 'call'));
    ok(act(gs, 1, 'fold'));
    ok(act(gs, 2, 'check')); // BB option
    expect(h.street).toBe('flop');
    expect(h.toAct).toBe(2); // SB folded -> BB first
  });

  it('BB option: limped pot gives BB check or raise; BB raise reopens action', () => {
    const gs = table([1000, 1000, 1000]);
    startHand(gs, B, rng());
    ok(act(gs, 0, 'call'));
    ok(act(gs, 1, 'call'));
    const l = legalActions(gs, 2)!;
    expect(l.check).toBe(true);
    expect(l.raise).toEqual({ min: 40, max: 1000 });
    ok(act(gs, 2, 'raise', 60));
    expect(gs.hand!.toAct).toBe(0);
    expect(legalActions(gs, 0)!.raise!.min).toBe(100);
  });

  it('min bet postflop = BB, min raise = last full raise increment, bet amounts are "to" totals', () => {
    const gs = table([1000, 1000]);
    startHand(gs, B, rng());
    ok(act(gs, 0, 'call'));
    ok(act(gs, 1, 'check'));
    const bb = gs.hand!.bbSeat;
    let l = legalActions(gs, bb)!;
    expect(l.isBet).toBe(true);
    expect(l.raise!.min).toBe(20);
    rejected(gs, () => act(gs, bb, 'bet', 19));
    ok(act(gs, bb, 'bet', 50));
    l = legalActions(gs, 0)!;
    expect(l.call).toBe(50);
    expect(l.raise!.min).toBe(100);
    rejected(gs, () => act(gs, 0, 'raise', 99));
    ok(act(gs, 0, 'raise', 175)); // +125
    expect(legalActions(gs, bb)!.raise!.min).toBe(300);
  });

  it('cannot check facing a bet; call amount capped at stack; over-stack raise clamps to all-in', () => {
    const gs = table([1000, 300, 1000]);
    startHand(gs, B, rng());
    ok(act(gs, 0, 'raise', 500));
    rejected(gs, () => act(gs, 1, 'check'));
    const l = legalActions(gs, 1)!;
    expect(l.call).toBe(290); // stack 290 after SB
    ok(act(gs, 1, 'call'));
    expect(gs.seats[1]!.allIn).toBe(true);
    ok(act(gs, 2, 'raise', 999999));
    expect(gs.seats[2]!.stack).toBe(0);
    expect(gs.seats[2]!.contributed).toBe(1000);
  });

  it('raise below min is rejected unless it is an all-in for less', () => {
    const gs = table([1000, 1000, 55]);
    startHand(gs, B, rng());
    ok(act(gs, 0, 'raise', 40));
    ok(act(gs, 1, 'call'));
    const l = legalActions(gs, 2)!; // BB has 35 behind, bet 20 -> max 55 < min 60
    expect(l.raise).toEqual({ min: 55, max: 55 });
    ok(act(gs, 2, 'raise', 55));
    expect(gs.seats[2]!.allIn).toBe(true);
  });

  it('incomplete all-in raise does not reopen for players who acted, but players yet to act may raise', () => {
    // D=0 SB=1 BB=2 UTG=3 ; seat 0 short
    const gs = table([130, 1000, 1000, 1000]);
    startHand(gs, B, rng());
    ok(act(gs, 3, 'raise', 100)); // +80
    ok(act(gs, 0, 'allin')); // 130: +30 incomplete
    // SB and BB have not acted voluntarily -> may raise; min = 130 + 80
    expect(legalActions(gs, 1)!.raise!.min).toBe(210);
    ok(act(gs, 1, 'call'));
    expect(legalActions(gs, 2)!.raise!.min).toBe(210);
    ok(act(gs, 2, 'call'));
    // UTG already acted and faced only an incomplete raise -> call/fold only
    const l = legalActions(gs, 3)!;
    expect(l.call).toBe(30);
    expect(l.raise).toBe(null);
  });

  it('all-in that IS a full raise reopens betting', () => {
    const gs = table([200, 1000, 1000, 1000]);
    startHand(gs, B, rng());
    ok(act(gs, 3, 'raise', 100)); // +80
    ok(act(gs, 0, 'allin')); // 200: +100 full
    ok(act(gs, 1, 'call'));
    ok(act(gs, 2, 'fold'));
    const l = legalActions(gs, 3)!;
    expect(l.raise).not.toBe(null);
    expect(l.raise!.min).toBe(300);
  });

  it('out-of-turn actions and actions after the hand are rejected without state change', () => {
    const gs = table([1000, 1000, 1000]);
    startHand(gs, B, rng());
    rejected(gs, () => act(gs, 1, 'call'));
    rejected(gs, () => act(gs, 2, 'fold'));
    ok(act(gs, 0, 'fold'));
    ok(act(gs, 1, 'fold'));
    expect(gs.hand!.done).toBe(true);
    rejected(gs, () => act(gs, 2, 'check'));
    rejected(gs, () => act(gs, 0, 'call'));
  });

  it('everyone all-in preflop: board runs out, hand ends with showdown, chips conserved', () => {
    const gs = table([100, 250, 400, 50]);
    startHand(gs, B, rng(11));
    let g = 0;
    while (!gs.hand!.done && g++ < 10) ok(act(gs, gs.hand!.toAct!, 'allin'));
    expect(gs.hand!.board.length).toBe(5);
    expect(gs.hand!.street).toBe('showdown');
    expect(chips(gs)).toBe(800);
  });

  it('when all but one player are all-in after a call, remaining streets are dealt without action', () => {
    const gs = table([1000, 1000, 100]);
    startHand(gs, B, rng(5));
    ok(act(gs, 0, 'raise', 300));
    ok(act(gs, 1, 'fold'));
    ok(act(gs, 2, 'allin')); // 100 total
    expect(gs.hand!.done).toBe(true);
    expect(gs.hand!.board.length).toBe(5);
    // seat 0's uncalled 200 returned
    expect(gs.hand!.pots.reduce((a, p) => a + p.amount, 0)).toBe(10 + 100 + 300);
    const p0 = gs.hand!.pots.find((p) => p.winners.length === 1 && p.winners[0].seat === 0 && p.amount === 200);
    expect(p0).toBeTruthy();
  });

  it('blind/ante posting with stacks smaller than ante and blinds', () => {
    // ante 5: seat 1 (SB) has 3 chips -> all-in on ante; seat 2 (BB) has 12 -> ante 5 + 7 of BB
    const gs = table([1000, 3, 12, 1000]);
    startHand(gs, { sb: 10, bb: 20, ante: 5 }, rng());
    const s = gs.seats;
    expect(s[1]!.contributed).toBe(3);
    expect(s[1]!.allIn).toBe(true);
    expect(s[2]!.contributed).toBe(12);
    expect(s[2]!.allIn).toBe(true);
    expect(gs.hand!.currentBet).toBe(20);
    expect(legalActions(gs, 3)!.call).toBe(20);
    ok(act(gs, 3, 'call'));
    ok(act(gs, 0, 'call'));
    // seats 0 and 3 continue to the flop
    expect(gs.hand!.street).toBe('flop');
  });

  it('odd chip in a split pot goes to the first winner left of the dealer', () => {
    // find a deal where the board plays (split) by brute force over seeds
    for (let seed = 1; seed < 20000; seed++) {
      const gs = table([1000, 1000, 1000]);
      startHand(gs, { sb: 5, bb: 10, ante: 0 }, rng(seed));
      // 0 calls 10, 1 (SB 5) calls, 2 checks; 1 folds on flop leaving 30 + ... make odd pot: SB folds preflop
      ok(act(gs, 0, 'raise', 20));
      ok(act(gs, 1, 'fold')); // dead 5
      ok(act(gs, 2, 'call'));
      // pot = 20+20+5 = 45 (odd)
      while (!gs.hand!.done) ok(act(gs, gs.hand!.toAct!, 'check'));
      const p = gs.hand!.pots[0];
      if (p.winners.length === 2) {
        expect(p.amount).toBe(45);
        // dealer 0: order left of dealer = 1,2,0 -> seat 2 first among {0,2}
        expect(p.winners[0].seat).toBe(2);
        expect(p.winners[0].amount).toBe(23);
        expect(p.winners[1].amount).toBe(22);
        return;
      }
    }
    throw new Error('no split found');
  });
});
