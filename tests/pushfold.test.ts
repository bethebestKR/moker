import { describe, expect, it } from 'vitest';
import pushfoldJson from '../web/public/charts/pushfold.json';
import equityJson from '../web/public/charts/equity.json';
import {
  actingOrder, classIndex, decodeEquity, evCall, evShove, freqOf, positionNames, rangePct, reviewHand,
  type PreflopHand, type PushFoldData,
} from '../src/shared/pushfold';

const D = pushfoldJson as unknown as PushFoldData;
const E = decodeEquity(equityJson);
const ci = classIndex;

describe('push/fold data', () => {
  it('heads-up 10bb matches the published Nash solution (SB ~58%, BB ~37%)', () => {
    const d = D.data['0|2|10']!;
    expect(rangePct(d.p[0]!)).toBeGreaterThan(0.55);
    expect(rangePct(d.p[0]!)).toBeLessThan(0.61);
    expect(rangePct(d.c['0-1']!)).toBeGreaterThan(0.34);
    expect(rangePct(d.c['0-1']!)).toBeLessThan(0.40);
  });

  it('equity table is sane', () => {
    expect(E.eq[ci('AA') * 169 + ci('KK')]).toBeCloseTo(0.82, 1);
    expect(E.eq[ci('KK') * 169 + ci('AA')]).toBeCloseTo(0.18, 1);
    expect(E.w[ci('AA') * 169 + ci('AA')]).toBe(6); // each AA combo has exactly one card-disjoint AA combo
  });

  it('ranges widen as stacks get shorter and positions get later', () => {
    const at = (P: number, S: number, i: number) => rangePct(D.data[`0|${P}|${S}`]!.p[i]!);
    expect(at(6, 5, 0)).toBeGreaterThan(at(6, 15, 0));
    expect(at(6, 10, 3)).toBeGreaterThan(at(6, 10, 0)); // BTN wider than UTG
  });

  it('EV agrees with the chart for clear hands', () => {
    const s = { anteIdx: 0, players: 6, stack: 10 };
    const d = D.data['0|6|10']!;
    for (const [cls, pos] of [['AA', 0], ['72o', 0], ['KQs', 3], ['32o', 0]] as const) {
      const ev = evShove(D, E, s, pos, ci(cls));
      const f = freqOf(d.p[pos]!, ci(cls));
      if (f === 1) expect(ev).toBeGreaterThan(0);
      if (f === 0) expect(ev).toBeLessThan(0);
    }
    expect(evCall(D, E, s, 3, 5, ci('AA'))).toBeGreaterThan(0);
    expect(evCall(D, E, s, 0, 5, ci('72o'))).toBeLessThan(0);
  });

  it('every spot has a shove range per position and a call range per pair', () => {
    for (const P of D.players)
      for (const S of D.stacks) {
        const d = D.data[`0|${P}|${S}`]!;
        expect(d.p).toHaveLength(P - 1);
        expect(Object.keys(d.c)).toHaveLength((P * (P - 1)) / 2);
        for (const r of [...d.p, ...Object.values(d.c)]) expect(r).toMatch(/^[0-9]{169}$/);
      }
  });

  it('position names', () => {
    expect(positionNames(2)).toEqual(['SB', 'BB']);
    expect(positionNames(6)).toEqual(['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB']);
    expect(positionNames(8)).toEqual(['UTG', 'UTG+1', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB']);
    expect(positionNames(4)).toEqual(['CO', 'BTN', 'SB', 'BB']);
    expect(positionNames(9)).toEqual(['UTG', 'UTG+1', 'UTG+2', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB']);
  });
});

// ------------------------------------------------------------------ real hand review
function hand(actions: [number, string, number, number][], stacks: number[], hole = ['Ah', 'Ad']): PreflopHand {
  const players = stacks.map((s, seat) => ({ seat, userId: `u${seat}`, name: `p${seat}`, startStack: s }));
  return {
    id: 'h', endedAt: 0, mode: 'tournament', tableName: 't', bb: 100, sb: 50, ante: 0, hole,
    players,
    actions: actions.map(([seat, type, amount, to]) => ({ seat, userId: `u${seat}`, name: `p${seat}`, street: 'preflop', type: type as any, amount, to })),
  };
}

describe('review of real hands', () => {
  // 4 players, dealer seat 0 -> SB seat 1, BB seat 2, UTG seat 3, BTN seat 0
  const blinds: [number, string, number, number][] = [[1, 'sb', 50, 50], [2, 'bb', 100, 100]];

  it('orders players UTG..BTN, SB, BB', () => {
    const h = hand(blinds, [1000, 1000, 1000, 1000]);
    expect(actingOrder(h)!.map((p) => p.seat)).toEqual([3, 0, 1, 2]);
  });

  it('grades a first-in shove', () => {
    const h = hand([...blinds, [3, 'allin', 1000, 1000]], [1000, 1000, 1000, 1000]);
    const r = reviewHand(D, E, h, 'u3');
    expect(r.ok && r.kind === 'open' && r.pos === 'CO' && r.action === 'shove' && r.verdict === 'correct' && r.spot.stack === 10).toBe(true);
  });

  it('flags folding aces first in as wrong', () => {
    const h = hand([...blinds, [3, 'fold', 0, 0]], [1000, 1000, 1000, 1000]);
    const r = reviewHand(D, E, h, 'u3');
    expect(r.ok && r.verdict === 'wrong' && r.best === 'shove').toBe(true);
  });

  it('grades calling a shove with trash as wrong', () => {
    const h = hand([...blinds, [3, 'allin', 1000, 1000], [0, 'fold', 0, 0], [1, 'fold', 0, 0], [2, 'call', 900, 1000]], [1000, 1000, 1000, 1000], ['7h', '2d']);
    const r = reviewHand(D, E, h, 'u2');
    expect(r.ok && r.kind === 'vsShove' && r.pos === 'BB' && r.shoverPos === 'CO' && r.verdict === 'wrong').toBe(true);
  });

  it('skips deep stacks and multi-way pots', () => {
    expect(reviewHand(D, E, hand([...blinds, [3, 'raise', 300, 300]], [5000, 5000, 5000, 5000]), 'u3')).toMatchObject({ ok: false });
    const multi = hand([...blinds, [3, 'call', 100, 100], [0, 'allin', 1000, 1000]], [1000, 1000, 1000, 1000]);
    expect(reviewHand(D, E, multi, 'u0')).toMatchObject({ ok: false });
  });
});

describe('quiz generator', () => {
  it('produces instructive spots near the boundary with consistent answers', async () => {
    const { generateQuiz, maxEvGap } = await import('../src/shared/quiz');
    let seed = 7;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const seen = new Set<string>();
    let plays = 0;
    for (let i = 0; i < 400; i++) {
      const q = generateQuiz(D, E, rand);
      expect(q.spot.stack).toBeGreaterThanOrEqual(4);
      expect(q.spot.stack).toBeLessThanOrEqual(20);
      expect(Math.abs(q.ev)).toBeGreaterThanOrEqual(0.05); // never an ambiguous coin-flip answer
      expect(q.best).toBe(q.ev > 0 ? (q.kind === 'open' ? 'shove' : 'call') : 'fold');
      expect(q.rangePct).toBeGreaterThan(0.02);
      expect(q.rangePct).toBeLessThan(0.98);
      // the hero is covered by everyone who can still act, so the solved model applies exactly
      const hero = q.seats[q.heroIdx]!;
      const eff = q.kind === 'open' ? hero.stack : q.seats[q.shoverIdx!]!.stack;
      for (let k = q.heroIdx + 1; k < q.seats.length; k++) expect(q.seats[k]!.stack).toBeGreaterThanOrEqual(eff);
      if (q.kind === 'vsShove') expect(hero.stack).toBeGreaterThanOrEqual(eff);
      expect(Math.abs(q.ev)).toBeLessThanOrEqual(maxEvGap(q.spot.stack)); // no obvious answers
      expect(q.cls === 'AA' || q.cls === 'KK').toBe(false);
      if (q.best !== 'fold') plays++;
      seen.add(`${q.spot.players}|${q.spot.stack}|${q.kind}|${q.heroIdx}|${q.cls}`);
    }
    expect(seen.size).toBeGreaterThan(350); // practically never repeats
    expect(plays / 400).toBeGreaterThan(0.35); // answers are balanced
    expect(plays / 400).toBeLessThan(0.65);
  });

  it('honours size / type / level / stack filters', async () => {
    const { generateQuiz, levelOf } = await import('../src/shared/quiz');
    let seed = 11;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const types = ['hu', 'openUTG', 'openMid', 'openLate', 'openSB', 'callBvB', 'callBB', 'callOther'] as const;
    for (const type of types)
      for (const level of ['easy', 'normal', 'hard'] as const)
        for (let i = 0; i < 10; i++) {
          const sizes = type === 'hu' ? (['hu'] as const) : i % 2 ? (['six'] as const) : (['eight'] as const);
          const q = generateQuiz(D, E, rand, { sizes: [...sizes], types: [type], levels: [level], stacks: ['short'] });
          expect(q.type).toBe(type);
          expect(q.level).toBe(level);
          expect(levelOf(q.ev)).toBe(level);
          expect(q.spot.stack).toBeLessThanOrEqual(8);
          expect(q.spot.players).toBe(type === 'hu' ? 2 : i % 2 ? 6 : 8);
          const pos = q.seats[q.heroIdx]!.pos;
          const sh = q.shoverIdx !== undefined ? q.seats[q.shoverIdx]!.pos : null;
          if (type === 'openUTG') expect(pos).toBe('UTG');
          if (type === 'openMid') expect(['UTG+1', 'UTG+2', 'LJ', 'HJ']).toContain(pos);
          if (type === 'openLate') expect(['CO', 'BTN']).toContain(pos);
          if (type === 'openSB') expect(pos).toBe('SB');
          if (type === 'callBvB') expect([pos, sh]).toEqual(['BB', 'SB']);
          if (type === 'callBB') expect(pos === 'BB' && sh !== 'SB').toBe(true);
          if (type === 'callOther') expect(pos).not.toBe('BB');
          if (type.startsWith('open')) expect(q.kind).toBe('open');
          if (type.startsWith('call')) expect(q.kind).toBe('vsShove');
        }
  });

  it('daily challenge is deterministic, 10 varied questions, different every day', async () => {
    const { dailyQuizzes, kstDay } = await import('../src/shared/quiz');
    const a = dailyQuizzes(D, E, '2026-12-09');
    const b = dailyQuizzes(D, E, '2026-12-09');
    const c = dailyQuizzes(D, E, '2026-12-10');
    expect(a).toHaveLength(10);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(c));
    expect(new Set(a.map((q) => q.type)).size).toBeGreaterThanOrEqual(7);
    expect(a.filter((q) => q.best !== 'fold').length).toBeGreaterThanOrEqual(2);
    expect(kstDay(Date.UTC(2026, 11, 9, 16, 0))).toBe('2026-12-10'); // 01:00 KST next day
  });
});
