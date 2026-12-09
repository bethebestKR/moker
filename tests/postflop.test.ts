import { describe, expect, it } from 'vitest';
import { evaluate, freshDeck, shuffle, type Card } from '../src/shared/cards';
import { categoryOfScore, evalFast } from '../src/shared/fasteval';
import {
  BLUFF_SHARE, drawInfo, generatePostflopQuiz, heroEquity, MAX_DRAW_RATIO, POST_LEVEL_INFO, TYPE_STREETS,
  type PostQuiz, type PostType, type Street,
} from '../src/shared/postflop';
import { seededRand } from '../src/shared/quiz';

/** Independent exact equity using the slow reference evaluator from cards.ts. */
function bruteEquity(hole: Card[], board: Card[], range: [Card, Card][]): number {
  const dead = new Set([...hole, ...board]);
  const combos = range.filter(([a, b]) => a !== b && !dead.has(a) && !dead.has(b));
  const deck = freshDeck().filter((c) => !dead.has(c));
  const runouts: Card[][] = [];
  const need = 5 - board.length;
  if (need === 0) runouts.push([]);
  else if (need === 1) for (const x of deck) runouts.push([x]);
  else for (let i = 0; i < deck.length; i++) for (let j = i + 1; j < deck.length; j++) runouts.push([deck[i]!, deck[j]!]);
  let win = 0, tot = 0;
  for (const r of runouts) {
    const full = [...board, ...r];
    const hs = evaluate([...hole, ...full]).score;
    for (const [a, b] of combos) {
      if (r.includes(a) || r.includes(b)) continue;
      const vs = evaluate([a, b, ...full]).score;
      win += hs > vs ? 1 : hs === vs ? 0.5 : 0;
      tot++;
    }
  }
  return win / tot;
}

const allHands = (q: PostQuiz) => q.villainRange.flatMap((p) => p.hands);

function checkQuiz(q: PostQuiz) {
  expect(q.category).toBe('post');
  expect(q.board.length).toBe({ flop: 3, turn: 4, river: 5 }[q.street]);
  expect(TYPE_STREETS[q.type]).toContain(q.street);
  // no duplicate cards between hole and board
  expect(new Set([...q.hole, ...q.board]).size).toBe(q.hole.length + q.board.length);
  // pot odds / EV arithmetic
  expect(q.needed).toBeCloseTo(q.bet / (q.pot + 2 * q.bet), 10);
  expect(q.ev).toBeCloseTo(q.equity * (q.pot + 2 * q.bet) - q.bet, 10);
  expect(q.best).toBe(q.ev > 0 ? 'call' : 'fold');
  expect(q.options).toEqual(['fold', 'call']);
  // stack/shove sizes from the story
  expect(q.bet).toBeGreaterThanOrEqual(0.5 * q.pot);
  expect(q.bet).toBeLessThanOrEqual(2 * q.pot);
  expect(q.stack).toBeGreaterThanOrEqual(35);
  expect(q.stack).toBeLessThanOrEqual(100);
  expect(q.story[0]!.street).toBe('preflop');
  expect(q.story[q.story.length - 1]!.street).toBe(q.street);
  expect(q.story[q.story.length - 1]!.text).toContain(`올인 ${q.bet}`);
  expect(q.story[q.story.length - 1]!.text).toContain(`팟 ${q.pot}`);
  // level matches the gap
  const gap = Math.abs(q.equity - q.needed);
  expect(gap).toBeGreaterThanOrEqual(0.015);
  expect(gap).toBeGreaterThanOrEqual(POST_LEVEL_INFO[q.level].min);
  expect(gap).toBeLessThan(POST_LEVEL_INFO[q.level].max);
  // range: >= 12 combos, counts match, no card overlap with board/hole, no duplicate combos
  const hands = allHands(q);
  expect(hands.length).toBeGreaterThanOrEqual(12);
  for (const p of q.villainRange) {
    expect(p.combos).toBe(p.hands.length);
    expect(p.combos).toBeGreaterThan(0);
    expect(p.label.length).toBeGreaterThan(0);
  }
  const seen = new Set([...q.hole, ...q.board]);
  const keys = new Set<string>();
  for (const [a, b] of hands) {
    expect(a).not.toBe(b);
    expect(seen.has(a)).toBe(false);
    expect(seen.has(b)).toBe(false);
    const k = [a, b].sort().join('');
    expect(keys.has(k)).toBe(false);
    keys.add(k);
  }
  // equity agrees with the exported function
  expect(heroEquity(q.hole, q.board, hands)).toBeCloseTo(q.equity, 12);
}

describe('fast evaluator', () => {
  it('matches evaluate() on 20k random 5..7-card hands (category and ordering)', () => {
    const rand = seededRand('fasteval');
    let prev: [number, number] | null = null;
    for (let i = 0; i < 20000; i++) {
      const cards = shuffle(freshDeck(), rand).slice(0, 7 - (i % 3));
      const ref = evaluate(cards);
      const fast = evalFast(cards);
      expect(categoryOfScore(fast)).toBe(ref.category);
      if (prev) expect(Math.sign(fast - prev[1])).toBe(Math.sign(ref.score - prev[0]));
      prev = [ref.score, fast];
    }
  });

  it('orders hands sharing a board exactly like evaluate() (many ties and kicker fights)', () => {
    const rand = seededRand('fasteval-board');
    for (let i = 0; i < 3000; i++) {
      const d = shuffle(freshDeck(), rand);
      const board = d.slice(0, 5);
      const a = [...d.slice(5, 7), ...board], b = [...d.slice(7, 9), ...board];
      expect(Math.sign(evalFast(a) - evalFast(b))).toBe(Math.sign(evaluate(a).score - evaluate(b).score));
    }
  });
});

describe('heroEquity', () => {
  it('river nuts vs anything = 1', () => {
    const board = ['Qs', 'Js', 'Ts', '2c', '3d'];
    const range: [Card, Card][] = [['Ah', 'Kh'], ['9s', '8s'], ['Qh', 'Qd'], ['2h', '2d']];
    expect(heroEquity(['As', 'Ks'], board, range)).toBe(1);
  });

  it('river: direct comparison with ties counting half', () => {
    const board = ['Ah', '9d', '7c', '7s', '2h'];
    // AQ vs AJ (kicker win), AQ vs AQ (tie), AQ vs 73 (trips, loss)
    expect(heroEquity(['Ac', 'Qc'], board, [['As', 'Jd']])).toBe(1);
    expect(heroEquity(['Ac', 'Qc'], board, [['Ad', 'Qd']])).toBe(0.5);
    expect(heroEquity(['Ac', 'Qc'], board, [['7h', '3d']])).toBe(0);
    expect(heroEquity(['Ac', 'Qc'], board, [['As', 'Jd'], ['Ad', 'Qd'], ['7h', '3d']])).toBeCloseTo(0.5, 12);
  });

  it('flop all-in AhKh vs QsQd on 2h7h9c matches brute force with evaluate()', () => {
    const e = heroEquity(['Ah', 'Kh'], ['2h', '7h', '9c'], [['Qs', 'Qd']]);
    const ref = bruteEquity(['Ah', 'Kh'], ['2h', '7h', '9c'], [['Qs', 'Qd']]);
    expect(e).toBeCloseTo(ref, 12);
    expect(e).toBeGreaterThan(0.5); // nut flush draw + two overs vs QQ
    expect(e).toBeLessThan(0.6);
  });

  it('turn equity with a multi-combo range matches brute force', () => {
    const hole = ['Jd', 'Td'], board = ['9d', '8c', '2d', 'Ks'];
    const range: [Card, Card][] = [['Ks', 'Kh'], ['Kh', 'Kd'], ['9h', '9c'], ['Ac', 'Kc'], ['Qh', 'Jh'], ['8d', '8h']];
    expect(heroEquity(hole, board, range)).toBeCloseTo(bruteEquity(hole, board, range), 12);
  });

  it('respects card removal (combos using board or hole cards are dropped)', () => {
    const hole = ['Ah', 'Kh'], board = ['2h', '7h', '9c'];
    const clean: [Card, Card][] = [['Qs', 'Qd'], ['9s', '9d'], ['Td', 'Jd']];
    const dirty: [Card, Card][] = [...clean, ['Ah', 'Ad'], ['Kh', 'Kc'], ['9c', '9h'], ['2h', '2s'], ['7h', '7c']];
    expect(heroEquity(hole, board, dirty)).toBe(heroEquity(hole, board, clean));
    expect(() => heroEquity(hole, board, [['Ah', 'Ad']])).toThrow();
  });
});

describe('generatePostflopQuiz', () => {
  it('every quiz is consistent; river/turn equity re-verified with evaluate()', () => {
    const rand = seededRand('post-verify');
    for (const street of ['river', 'turn'] as Street[])
      for (let i = 0; i < 10; i++) {
        const q = generatePostflopQuiz(rand, { streets: [street] });
        checkQuiz(q);
        expect(q.street).toBe(street);
        expect(bruteEquity(q.hole, q.board, allHands(q))).toBeCloseTo(q.equity, 12);
      }
  }, 60_000);

  it('flop equity re-verified with evaluate() (full turn+river enumeration)', () => {
    const rand = seededRand('post-verify-flop');
    for (let i = 0; i < 2; i++) {
      const q = generatePostflopQuiz(rand, { streets: ['flop'] });
      checkQuiz(q);
      expect(bruteEquity(q.hole, q.board, allHands(q))).toBeCloseTo(q.equity, 12);
    }
  }, 120_000);

  it('honours street / type / level filters', () => {
    const rand = seededRand('post-filters');
    const types: PostType[] = ['bluffcatch', 'draw', 'made'];
    for (const type of types)
      for (const street of TYPE_STREETS[type])
        for (const level of ['easy', 'normal', 'hard'] as const)
          for (let i = 0; i < 3; i++) {
            const q = generatePostflopQuiz(rand, { streets: [street], types: [type], levels: [level] });
            checkQuiz(q);
            expect([q.type, q.street, q.level]).toEqual([type, street, level]);
          }
  }, 60_000);

  it('throws a clear Korean error for impossible filters', () => {
    expect(() => generatePostflopQuiz(Math.random, { streets: ['river'], types: ['draw'] })).toThrow(/만들 수 없습니다/);
    expect(() => generatePostflopQuiz(Math.random, { streets: ['flop'], types: ['bluffcatch'] })).toThrow(/만들 수 없습니다/);
  });

  it('is deterministic for a seeded rand', () => {
    const a = Array.from({ length: 5 }, ((r) => () => generatePostflopQuiz(r))(seededRand('same')));
    const b = Array.from({ length: 5 }, ((r) => () => generatePostflopQuiz(r))(seededRand('same')));
    expect(a).toEqual(b);
  });

  it('keeps call/fold roughly balanced and covers all levels and types', () => {
    const rand = seededRand('post-balance');
    const qs = Array.from({ length: 200 }, () => generatePostflopQuiz(rand));
    for (const q of qs) checkQuiz(q);
    const calls = qs.filter((q) => q.best === 'call').length / qs.length;
    expect(calls).toBeGreaterThan(0.35);
    expect(calls).toBeLessThan(0.65);
    for (const l of ['easy', 'normal', 'hard']) expect(qs.some((q) => q.level === l)).toBe(true);
    for (const t of ['bluffcatch', 'draw', 'made']) expect(qs.some((q) => q.type === t)).toBe(true);
    for (const s of ['flop', 'turn', 'river']) expect(qs.some((q) => q.street === s)).toBe(true);
  }, 60_000);

  it('generates flop spots fast (< 150ms average)', () => {
    const rand = seededRand('post-speed');
    generatePostflopQuiz(rand, { streets: ['flop'] }); // warm-up (range tables, JIT)
    const n = 30;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) generatePostflopQuiz(rand, { streets: ['flop'] });
    const avg = (performance.now() - t0) / n;
    expect(avg).toBeLessThan(150);
  });

  it('flush draws are real: on a 3-flush board only the A or K of the suit counts', () => {
    expect(drawInfo(['Qh', '5c'], ['2h', '7h', '9h']).fd).toBe(false);
    expect(drawInfo(['Th', 'Tc'], ['2h', '7h', '9h']).fd).toBe(false);
    expect(drawInfo(['Ah', '5c'], ['2h', '7h', '9h']).fd).toBe(true);
    expect(drawInfo(['Kh', 'Qc'], ['2h', '7h', '9h']).fd).toBe(true);
    expect(drawInfo(['6h', '5h'], ['2h', '7h', '9c']).fd).toBe(true); // two-card draw on a two-tone board
    expect(drawInfo(['Jd', '5c'], ['2h', '7d', '9d', 'Kd']).fd).toBe(false); // turn brought the third diamond
    expect(drawInfo(['Ad', '5c'], ['2h', '7d', '9d', 'Kd']).fd).toBe(true);

    // every flush-draw / missed-flush-draw combo in generated ranges follows the same rule
    const suitCount = (cards: Card[], s: string) => cards.filter((c) => c[1] === s).length;
    for (let seed = 0; seed < 150; seed++) {
      const q = generatePostflopQuiz(seededRand(`mono-${seed}`));
      const before = q.street === 'river' ? q.board.slice(0, 4) : q.board;
      for (const p of q.villainRange) {
        if (!/^(놓친 )?플러시 드로우|^콤보 드로우/.test(p.label)) continue;
        for (const h of p.hands) {
          expect(drawInfo(h, before).fd).toBe(true);
          const s = 'shdc'.split('').find((x) => suitCount([...h, ...before], x) === 4)!;
          if (suitCount(h, s) === 1) expect('AK').toContain(h.find((c) => c[1] === s)![0]);
        }
      }
    }
  }, 60_000);

  it('river bluff share stays within 0.5x..1.6x of the balanced share; flop/turn draws <= 1.5x value', () => {
    let rivers = 0;
    for (let seed = 0; seed < 300; seed++) {
      const q = generatePostflopQuiz(seededRand(`share-${seed}`));
      const bluff = q.villainRange.filter((p) => /^놓친|드로우/.test(p.label)).reduce((a, p) => a + p.combos, 0);
      const total = q.villainRange.reduce((a, p) => a + p.combos, 0);
      if (q.street === 'river') {
        rivers++;
        const share = bluff / total;
        expect(share).toBeGreaterThanOrEqual(BLUFF_SHARE.min * q.needed - 1e-12);
        expect(share).toBeLessThanOrEqual(BLUFF_SHARE.max * q.needed + 1e-12);
      } else {
        expect(bluff).toBeLessThanOrEqual(MAX_DRAW_RATIO * (total - bluff));
      }
      expect(bluff).toBeGreaterThanOrEqual(3);
      expect(total - bluff).toBeGreaterThanOrEqual(3);
    }
    expect(rivers).toBeGreaterThan(50);
  }, 60_000);
});
