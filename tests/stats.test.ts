import { describe, expect, it } from 'vitest';
import { computeHandStats, startingClass, startingGrid } from '../src/shared/stats';
import type { HandRecord } from '../src/shared/types';

describe('stats', () => {
  it('starting classes', () => {
    expect(startingClass(['Kh', 'As'])).toBe('AKo');
    expect(startingClass(['2c', '7c'])).toBe('72s');
    expect(startingClass(['Td', 'Th'])).toBe('TT');
    const g = startingGrid();
    expect(g.flat().length).toBe(169);
    expect(new Set(g.flat()).size).toBe(169);
    expect(g[0][0]).toBe('AA');
    expect(g[0][1]).toBe('AKs');
    expect(g[1][0]).toBe('AKo');
  });
  it('per-hand stats', () => {
    const rec: HandRecord = {
      id: 'x', tableId: 't', tableName: 'T', mode: 'cash', handNo: 1, startedAt: 0, endedAt: 1, sb: 10, bb: 20, ante: 0, dealerSeat: 0,
      players: [
        { seat: 0, userId: 'a', name: 'A', startStack: 1000, endStack: 1060, hole: ['As', 'Ad'] },
        { seat: 1, userId: 'b', name: 'B', startStack: 1000, endStack: 940, hole: ['Kc', 'Qc'] },
        { seat: 2, userId: 'c', name: 'C', startStack: 1000, endStack: 1000, hole: ['7d', '2h'] },
      ],
      board: ['Ah', 'Kh', 'Kd', '5s', '9c'],
      actions: [
        { seat: 1, userId: 'b', name: 'B', street: 'preflop', type: 'sb', amount: 10, to: 10 },
        { seat: 2, userId: 'c', name: 'C', street: 'preflop', type: 'bb', amount: 20, to: 20 },
        { seat: 0, userId: 'a', name: 'A', street: 'preflop', type: 'raise', amount: 60, to: 60 },
        { seat: 1, userId: 'b', name: 'B', street: 'preflop', type: 'call', amount: 50, to: 60 },
        { seat: 2, userId: 'c', name: 'C', street: 'preflop', type: 'fold', amount: 0, to: 20 },
        { seat: 1, userId: 'b', name: 'B', street: 'flop', type: 'check', amount: 0, to: 0 },
        { seat: 0, userId: 'a', name: 'A', street: 'flop', type: 'check', amount: 0, to: 0 },
      ],
      pots: [{ amount: 140, winners: [{ seat: 0, userId: 'a', name: 'A', amount: 140, hand: '풀하우스' }] }],
      shown: { a: ['As', 'Ad'], b: ['Kc', 'Qc'] },
    };
    const s = computeHandStats(rec);
    expect(s.hand).toMatchObject({ pot: 140, endStreet: 'showdown', players: 3, flopPaired: 1, flopSuits: 2 });
    expect(s.players.a).toMatchObject({ vpip: 1, pfr: 1, sawFlop: 1, showdown: 1, sdWin: 1, cls: 'AA', cat: 6 });
    expect(s.players.b).toMatchObject({ vpip: 1, pfr: 0, showdown: 1, sdWin: 0, cls: 'KQs', cat: 3 });
    expect(s.players.c).toMatchObject({ vpip: 0, pfr: 0, sawFlop: 0, showdown: 0, cls: '72o', cat: null });
  });
});
