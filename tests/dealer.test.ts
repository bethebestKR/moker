import { describe, expect, it } from 'vitest';
import { deal, dealerView, fold, newDealerRoom, nextStreet, result, reveal, sit, stand } from '../src/shared/dealer';

function room(n: number) {
  const s = newDealerRoom('r1', 'test', 'u0', 'p0', 6);
  for (let i = 0; i < n; i++) expect(sit(s, `u${i}`, `p${i}`, i)).toBeNull();
  return s;
}

describe('dealer mode', () => {
  it('needs two seated players', () => {
    const s = room(1);
    expect(deal(s)).toMatch(/2명/);
  });

  it('deals two unique cards each, then burns and opens 3/1/1', () => {
    const s = room(4);
    expect(deal(s)).toBeNull();
    const h = s.hand!;
    const holes = Object.values(h.holes).flat();
    expect(holes).toHaveLength(8);
    expect(nextStreet(s)).toBeNull();
    expect(h.board).toHaveLength(3);
    nextStreet(s);
    nextStreet(s);
    expect(h.board).toHaveLength(5);
    expect(nextStreet(s)).toMatch(/리버/);
    // 8 hole + 5 board + 3 burns, all distinct, deck accounts for the rest
    const used = [...holes, ...h.board];
    expect(new Set(used).size).toBe(13);
    expect(h.deck.length).toBe(52 - 13 - 3);
    for (const c of used) expect(h.deck).not.toContain(c);
  });

  it('moves the button to the next occupied seat and deals left of it first', () => {
    const s = newDealerRoom('r', 'n', 'a', 'a', 6);
    sit(s, 'a', 'a', 0);
    sit(s, 'b', 'b', 2);
    sit(s, 'c', 'c', 4);
    deal(s);
    expect(s.hand!.dealerSeat).toBe(0);
    expect(s.hand!.order).toEqual(['b', 'c', 'a']);
    deal(s);
    expect(s.hand!.dealerSeat).toBe(2);
    expect(s.hand!.order).toEqual(['c', 'a', 'b']);
    stand(s, 'c');
    deal(s);
    expect(s.hand!.dealerSeat).toBe(0);
  });

  it('players only see their own cards until they reveal', () => {
    const s = room(3);
    deal(s);
    const v = dealerView(s, 'u1', new Set(['u0', 'u1', 'u2']), 0);
    expect(v.myCards).toEqual(s.hand!.holes['u1']);
    expect(v.seats.every((x) => x === null || x.cards === null)).toBe(true);
    reveal(s, 'u2');
    const v2 = dealerView(s, 'u1', new Set(), 0);
    expect(v2.seats[2]!.cards).toEqual(s.hand!.holes['u2']);
    expect(v2.seats[0]!.cards).toBeNull();
    // a watcher (not seated) never gets hole cards
    expect(dealerView(s, 'board', new Set(), 1).myCards).toBeNull();
  });

  it('last player standing wins by fold', () => {
    const s = room(3);
    deal(s);
    fold(s, 'u0');
    expect(result(s)).toBeNull();
    fold(s, 'u1');
    expect(result(s)).toEqual({ winners: ['u2'], byFold: true, hands: {} });
    expect(reveal(s, 'u0')).toMatch(/폴드/);
  });

  it('picks the best revealed hand at the river, ties split', () => {
    const s = room(3);
    deal(s);
    const h = s.hand!;
    h.holes = { u0: ['As', 'Ad'], u1: ['Kc', 'Kd'], u2: ['2c', '7d'] };
    h.board = ['Ah', '8c', '9d', 'Ts', '3h'];
    h.street = 3;
    reveal(s, 'u1');
    expect(result(s)!.winners).toEqual(['u1']); // only revealed hands count
    reveal(s, 'u0');
    const r = result(s)!;
    expect(r.winners).toEqual(['u0']);
    expect(r.hands['u0']!.name).toBeTruthy();
    h.board = ['Ah', 'Kh', 'Qh', 'Jh', 'Th'];
    expect(result(s)!.winners.sort()).toEqual(['u0', 'u1']);
  });

  it('cannot switch seats mid-hand but standing folds', () => {
    const s = room(3);
    deal(s);
    expect(sit(s, 'u0', 'p0', 5)).toMatch(/핸드 중/);
    stand(s, 'u0');
    expect(s.hand!.folded).toContain('u0');
    expect(s.seats[0]).toBeNull();
    expect(sit(s, 'u1', 'p1', 2)).toMatch(/이미/);
  });

  it('deals are not repeated across many hands', () => {
    const s = room(6);
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      deal(s);
      seen.add(Object.values(s.hand!.holes).flat().join(''));
    }
    expect(seen.size).toBe(200);
  });
});
