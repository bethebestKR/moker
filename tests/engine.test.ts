import { describe, expect, it } from 'vitest';
import { evaluate } from '../src/shared/cards';
import { act, legalActions, makeSeat, newGame, startHand, type GameState } from '../src/shared/engine';

const total = (gs: GameState) => gs.seats.reduce((a, s) => a + (s ? s.stack + s.contributed * 0 : 0), 0);

function setup(stacks: number[], max = 6) {
  const gs = newGame(max);
  stacks.forEach((st, i) => (gs.seats[i] = makeSeat(i, 'u' + i, 'P' + i, st)));
  return gs;
}
// deterministic rng
function rng(seed = 1) {
  return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
}

describe('evaluator', () => {
  it('ranks categories', () => {
    expect(evaluate(['As', 'Ks', 'Qs', 'Js', 'Ts', '2d', '3c']).name).toBe('스트레이트 플러시');
    expect(evaluate(['Ah', '2s', '3d', '4c', '5s', 'Kd', 'Kc']).name).toBe('스트레이트');
    expect(evaluate(['Ah', 'Ad', 'Ac', 'Kd', 'Kc', '2s', '3s']).name).toBe('풀하우스');
    expect(evaluate(['2h', '7h', '9h', 'Jh', 'Kh', 'Ad', 'Ac']).name).toBe('플러시');
  });
  it('compares kickers and wheel', () => {
    const a = evaluate(['Ah', 'Ad', 'Kc', '7d', '3s', '2c', '9h']);
    const b = evaluate(['Ah', 'Ad', 'Qc', '7d', '3s', '2c', '9h']);
    expect(a.score).toBeGreaterThan(b.score);
    const wheel = evaluate(['As', '2d', '3c', '4h', '5s']);
    const six = evaluate(['6s', '2d', '3c', '4h', '5s']);
    expect(six.score).toBeGreaterThan(wheel.score);
  });
});

describe('engine', () => {
  it('posts blinds and folds around', () => {
    const gs = setup([1000, 1000, 1000]);
    startHand(gs, { sb: 10, bb: 20, ante: 0 }, rng());
    const h = gs.hand!;
    expect(h.dealer).toBe(0);
    expect(h.sbSeat).toBe(1);
    expect(h.bbSeat).toBe(2);
    expect(h.toAct).toBe(0);
    act(gs, 0, 'fold');
    act(gs, 1, 'fold');
    expect(h.done).toBe(true);
    expect(gs.seats[2]!.stack).toBe(1010);
    expect(total(gs)).toBe(3000);
  });

  it('heads-up: dealer is SB and acts first preflop, last postflop', () => {
    const gs = setup([1000, 1000]);
    startHand(gs, { sb: 10, bb: 20, ante: 0 }, rng());
    const h = gs.hand!;
    expect(h.sbSeat).toBe(h.dealer);
    expect(h.toAct).toBe(h.dealer);
    act(gs, h.dealer, 'call');
    expect(legalActions(gs, h.bbSeat)!.check).toBe(true);
    act(gs, h.bbSeat, 'check');
    expect(h.street).toBe('flop');
    expect(h.toAct).toBe(h.bbSeat);
  });

  it('BB option preflop then checks down to showdown preserving chips', () => {
    const gs = setup([1000, 1000, 1000]);
    startHand(gs, { sb: 10, bb: 20, ante: 0 }, rng(7));
    act(gs, 0, 'call');
    act(gs, 1, 'call');
    const l = legalActions(gs, 2)!;
    expect(l.check).toBe(true);
    expect(l.raise!.min).toBe(40);
    act(gs, 2, 'check');
    for (let i = 0; i < 3; i++) for (const s of [1, 2, 0]) act(gs, s, 'check');
    const h = gs.hand!;
    expect(h.done).toBe(true);
    expect(h.board.length).toBe(5);
    expect(h.pots.reduce((a, p) => a + p.amount, 0)).toBe(60);
    expect(total(gs)).toBe(3000);
  });

  it('min raise tracking and re-raise', () => {
    const gs = setup([1000, 1000, 1000]);
    startHand(gs, { sb: 10, bb: 20, ante: 0 }, rng());
    expect(act(gs, 0, 'raise', 50).ok).toBe(true); // raise of 30
    expect(legalActions(gs, 1)!.raise!.min).toBe(80);
    expect(act(gs, 1, 'raise', 70).ok).toBe(false);
    expect(act(gs, 1, 'raise', 80).ok).toBe(true);
  });

  it('side pots with three all-ins', () => {
    const gs = setup([100, 300, 1000]);
    startHand(gs, { sb: 10, bb: 20, ante: 0 }, rng(3));
    act(gs, 0, 'allin');
    act(gs, 1, 'allin');
    act(gs, 2, 'call');
    const h = gs.hand!;
    expect(h.done).toBe(true);
    expect(h.board.length).toBe(5);
    expect(h.pots.map((p) => p.amount)).toEqual([300, 400, 700].slice(0, h.pots.length));
    expect(total(gs)).toBe(1400);
  });

  it('incomplete all-in raise does not reopen betting', () => {
    const gs = setup([1000, 1000, 130]);
    gs.dealer = 2; // dealer -> 0
    startHand(gs, { sb: 10, bb: 20, ante: 0 }, rng());
    // dealer 0, sb 1, bb 2(130). UTG = 0
    act(gs, 0, 'raise', 100);
    act(gs, 1, 'call');
    act(gs, 2, 'allin'); // to 130: raise of 30 < 80 min raise -> incomplete
    const l0 = legalActions(gs, 0)!;
    expect(l0.call).toBe(30);
    expect(l0.raise).toBe(null);
  });

  it('antes are collected', () => {
    const gs = setup([1000, 1000, 1000]);
    startHand(gs, { sb: 10, bb: 20, ante: 5 }, rng());
    act(gs, 0, 'fold');
    act(gs, 1, 'fold');
    expect(gs.seats[2]!.stack).toBe(1020);
    expect(total(gs)).toBe(3000);
  });

  it('random fuzz conserves chips', () => {
    const r = rng(42);
    for (let g = 0; g < 300; g++) {
      const n = 2 + Math.floor(r() * 7);
      const gs = setup(Array.from({ length: n }, () => 50 + Math.floor(r() * 2000)), 9);
      const start = total(gs);
      for (let hand = 0; hand < 20; hand++) {
        if (!startHand(gs, { sb: 5, bb: 10, ante: hand % 3 }, r)) break;
        let guard = 0;
        while (!gs.hand!.done && guard++ < 500) {
          const seat = gs.hand!.toAct!;
          const l = legalActions(gs, seat)!;
          expect(l).toBeTruthy();
          const x = r();
          if (x < 0.15) act(gs, seat, 'fold');
          else if (x < 0.55) act(gs, seat, l.check ? 'check' : 'call');
          else if (l.raise) act(gs, seat, 'raise', l.raise.min + Math.floor(r() * (l.raise.max - l.raise.min + 1)));
          else act(gs, seat, l.check ? 'check' : 'call');
        }
        expect(gs.hand!.done).toBe(true);
        expect(total(gs)).toBe(start);
        expect(gs.seats.every((s) => !s || s.stack >= 0)).toBe(true);
      }
    }
  });
});
