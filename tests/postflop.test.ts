import { describe, expect, it } from 'vitest';
import { evaluate, freshDeck, shuffle, type Card } from '../src/shared/cards';
import { categoryOfScore, evalFast } from '../src/shared/fasteval';
import {
  BLUFF_SHARE, COMPLETED_MIN, completingTurn, drawInfo, FOURBET_JAM_MIN, generatePostflopQuiz, heroEquity, MAX_DRAW_RATIO,
  POST_LEVEL_INFO, POST_TYPE_INFO, scaryRunout, STRONG_MIN, TYPE_STREETS,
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
const ALL_TYPES = Object.keys(TYPE_STREETS) as PostType[];
/** Range parts that are not value: missed draws, draws, overcards, weak pairs, air. */
const NON_VALUE = /^(놓친|오버카드|미들 페어|약한 페어|노페어)|드로우/;
const bluffOf = (q: PostQuiz) => q.villainRange.filter((p) => NON_VALUE.test(p.label)).reduce((a, p) => a + p.combos, 0);
const valueHands = (q: PostQuiz) => q.villainRange.filter((p) => !NON_VALUE.test(p.label)).flatMap((p) => p.hands);
const RANKS = '23456789TJQKA';
const rankOf = (c: string) => RANKS.indexOf(c[0]!);
/** Class name of a combo, e.g. ['Kh','As'] -> 'AKo'. */
const classOf = ([a, b]: [string, string]) => {
  const [x, y] = rankOf(a) >= rankOf(b) ? [a, b] : [b, a];
  return x[0] === y[0] ? x[0]! + y[0]! : x[0]! + y[0]! + (x[1] === y[1] ? 's' : 'o');
};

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
    for (const type of ALL_TYPES)
      for (const street of TYPE_STREETS[type])
        for (const level of ['easy', 'normal', 'hard'] as const)
          for (let i = 0; i < 3; i++) {
            const q = generatePostflopQuiz(rand, { streets: [street], types: [type], levels: [level] });
            checkQuiz(q);
            expect([q.type, q.street, q.level]).toEqual([type, street, level]);
          }
  }, 120_000);

  it('throws a clear Korean error for impossible filters', () => {
    expect(() => generatePostflopQuiz(Math.random, { streets: ['river'], types: ['draw'] })).toThrow(/만들 수 없습니다/);
    expect(() => generatePostflopQuiz(Math.random, { streets: ['flop'], types: ['bluffcatch'] })).toThrow(/만들 수 없습니다/);
    expect(() => generatePostflopQuiz(Math.random, { streets: ['turn', 'river'], types: ['overcards'] })).toThrow(/만들 수 없습니다/);
    expect(() => generatePostflopQuiz(Math.random, { streets: ['flop', 'turn'], types: ['riverStrong'] })).toThrow(/만들 수 없습니다/);
    expect(() => generatePostflopQuiz(Math.random, { streets: ['flop', 'river'], types: ['comboTurn'] })).toThrow(/만들 수 없습니다/);
  });

  it('every type has a label and a description', () => {
    for (const t of ALL_TYPES) {
      expect(POST_TYPE_INFO[t].label.length).toBeGreaterThan(0);
      expect(POST_TYPE_INFO[t].desc.length).toBeGreaterThan(0);
    }
  });

  it('is deterministic for a seeded rand', () => {
    const a = Array.from({ length: 5 }, ((r) => () => generatePostflopQuiz(r))(seededRand('same')));
    const b = Array.from({ length: 5 }, ((r) => () => generatePostflopQuiz(r))(seededRand('same')));
    expect(a).toEqual(b);
  });

  it('keeps call/fold roughly balanced and covers all levels and types', () => {
    const rand = seededRand('post-balance');
    const qs = Array.from({ length: 300 }, () => generatePostflopQuiz(rand));
    for (const q of qs) checkQuiz(q);
    const calls = qs.filter((q) => q.best === 'call').length / qs.length;
    expect(calls).toBeGreaterThan(0.35);
    expect(calls).toBeLessThan(0.65);
    for (const l of ['easy', 'normal', 'hard']) expect(qs.some((q) => q.level === l)).toBe(true);
    for (const t of ALL_TYPES) expect(qs.some((q) => q.type === t)).toBe(true);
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
      const bluff = bluffOf(q);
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

describe('new quiz types', () => {
  const gen = (seed: string, type: PostType, n: number) => {
    const rand = seededRand(seed);
    return Array.from({ length: n }, () => generatePostflopQuiz(rand, { types: [type] }));
  };

  it('riverStrong: two pair / set / straight / flush on a scary river, beatable but ahead of some value', () => {
    const qs = gen('river-strong', 'riverStrong', 60);
    for (const [i, q] of qs.entries()) {
      checkQuiz(q);
      expect(q.street).toBe('river');
      const hero = evaluate([...q.hole, ...q.board]);
      // two pair (2), trips/set (3), straight (4), flush (5), and the hole cards matter
      expect([2, 3, 4, 5]).toContain(hero.category);
      expect(hero.score).toBeGreaterThan(evaluate(q.board).score);
      expect(scaryRunout(q.board)).toBe(true);
      const vs = valueHands(q).map((h) => evaluate([...h, ...q.board]).score);
      expect(vs.filter((s) => s > hero.score).length).toBeGreaterThanOrEqual(STRONG_MIN.beats);
      expect(vs.filter((s) => s < hero.score).length).toBeGreaterThanOrEqual(STRONG_MIN.loses);
      // value : bluff ratio within the same bounds as bluffcatch
      const share = bluffOf(q) / allHands(q).length;
      expect(share).toBeGreaterThanOrEqual(BLUFF_SHARE.min * q.needed - 1e-12);
      expect(share).toBeLessThanOrEqual(BLUFF_SHARE.max * q.needed + 1e-12);
      if (i < 10) expect(bruteEquity(q.hole, q.board, allHands(q))).toBeCloseTo(q.equity, 12);
    }
    expect(qs.some((q) => q.best === 'call')).toBe(true);
    expect(qs.some((q) => q.best === 'fold')).toBe(true);
  }, 60_000);

  it('overcards: flop jam in a 3-bet / 4-bet pot or over a check-raise, hero holds two unpaired overcards', () => {
    const qs = gen('overcards', 'overcards', 60);
    for (const q of qs) {
      checkQuiz(q);
      expect(q.street).toBe('flop');
      const top = Math.max(...q.board.map(rankOf));
      expect(rankOf(q.hole[0]!)).not.toBe(rankOf(q.hole[1]!));
      for (const c of q.hole) expect(rankOf(c)).toBeGreaterThan(top);
      // no real flush draw or open-ender (a backdoor or a gutshot is fine)
      const d = drawInfo(q.hole, q.board);
      expect(d.fd).toBe(false);
      expect(d.sd).toBeLessThan(2);
      expect(q.story.map((l) => l.text).join(' ')).toMatch(/3벳|4벳|체크레이즈/);
      // SPR math: the jam is at most 2x pot (checked in checkQuiz) and the spot lands in a level band
      expect(Math.abs(q.equity - q.needed)).toBeGreaterThanOrEqual(0.015);
    }
    expect(bruteEquity(qs[0]!.hole, qs[0]!.board, allHands(qs[0]!))).toBeCloseTo(qs[0]!.equity, 12);
    expect(qs.some((q) => q.best === 'call')).toBe(true);
    expect(qs.some((q) => q.best === 'fold')).toBe(true);
  }, 120_000);

  it('comboTurn: pair + real draw on a turn that completed many villain draws', () => {
    const qs = gen('combo-turn', 'comboTurn', 60);
    for (const [i, q] of qs.entries()) {
      checkQuiz(q);
      expect(q.street).toBe('turn');
      expect(completingTurn(q.board)).toBe(true);
      // hero: unpaired hole cards, one of them pairs the board, plus a flush draw or an open-ender
      expect(rankOf(q.hole[0]!)).not.toBe(rankOf(q.hole[1]!));
      expect(q.hole.some((h) => q.board.some((b) => b[0] === h[0]))).toBe(true);
      const d = drawInfo(q.hole, q.board);
      expect(d.fd || d.sd >= 2).toBe(true);
      // villain: flush / straight combos that were draws on the flop
      const flop = q.board.slice(0, 3);
      const done = q.villainRange
        .filter((p) => /^(플러시|스트레이트) \(/.test(p.label))
        .flatMap((p) => p.hands)
        .filter((h) => { const x = drawInfo(h, flop); return x.fd || x.sd >= 1; }).length;
      const value = valueHands(q).length;
      expect(done).toBeGreaterThanOrEqual(Math.max(COMPLETED_MIN.n, COMPLETED_MIN.share * value));
      expect(bluffOf(q)).toBeLessThanOrEqual(MAX_DRAW_RATIO * value);
      if (i < 10) expect(bruteEquity(q.hole, q.board, allHands(q))).toBeCloseTo(q.equity, 12);
    }
    expect(qs.some((q) => q.best === 'call')).toBe(true);
    expect(qs.some((q) => q.best === 'fold')).toBe(true);
  }, 60_000);

  it('new templates appear: SB vs BB both ways, BTN vs SB 3-bet pot, 4-bet pot, BB check-raise', () => {
    const rand = seededRand('templates');
    const qs = Array.from({ length: 400 }, () => generatePostflopQuiz(rand));
    const pre = (q: PostQuiz) => q.story[0]!.text;
    expect(qs.some((q) => q.heroPos === 'SB' && q.villainPos === 'BB' && /SB에서 3BB 오픈/.test(pre(q)))).toBe(true);
    expect(qs.some((q) => q.heroPos === 'BB' && q.villainPos === 'SB' && /SB 3BB 오픈/.test(pre(q)))).toBe(true);
    expect(qs.some((q) => q.heroPos === 'BTN' && q.villainPos === 'SB' && /SB .*3벳/.test(pre(q)))).toBe(true);
    expect(qs.some((q) => q.heroPos === 'SB' && q.villainPos === 'BTN' && /SB에서 .*3벳/.test(pre(q)))).toBe(true);
    expect(qs.some((q) => /4벳/.test(pre(q)))).toBe(true);
    expect(qs.some((q) => q.street === 'flop' && /체크레이즈, \w+ 올인/.test(q.story.at(-1)!.text))).toBe(true);
  }, 60_000);

  it('4-bet pot: flop only, low SPR, villain jams most of a plausible 4-bet / 4-bet-call range', () => {
    const classes = (spec: string[]) => new Set(spec);
    const FOUR_BET = classes(['AA', 'KK', 'QQ', 'AKs', 'AKo', 'A5s', 'A4s']);
    const CALL_4BET = classes(['QQ', 'JJ', 'TT', 'AKs', 'AQs', 'AJs', 'KQs', 'AKo']);
    const combosOf = (set: Set<string>) => {
      const out: [string, string][] = [];
      const deck = freshDeck();
      for (let i = 0; i < deck.length; i++) for (let j = i + 1; j < deck.length; j++) {
        const h: [string, string] = [deck[i]!, deck[j]!];
        if (set.has(classOf(h))) out.push(h);
      }
      return out;
    };
    const rand = seededRand('four-bet');
    let n = 0;
    for (let i = 0; i < 400 && n < 25; i++) {
      const q = generatePostflopQuiz(rand, { streets: ['flop'] });
      if (!/4벳/.test(q.story[0]!.text)) continue;
      n++;
      checkQuiz(q);
      expect(q.street).toBe('flop');
      const villain4Bet = !/내가 [\d.]+BB로 4벳/.test(q.story[0]!.text);
      const range = villain4Bet ? FOUR_BET : CALL_4BET;
      const hero = villain4Bet ? CALL_4BET : FOUR_BET;
      expect(hero.has(classOf(q.hole as [string, string]))).toBe(true);
      for (const h of allHands(q)) expect(range.has(classOf(h))).toBe(true);
      // low SPR: the flop jam (= the effective stack behind) is at most 2x the pot
      expect(q.bet / q.pot).toBeLessThanOrEqual(2 + 1e-9);
      expect(q.pot).toBeGreaterThanOrEqual(41.5);
      if (villain4Bet) {
        // the 4-bettor jams at least half of the live range (not a hand-picked slice)
        const dead = new Set([...q.hole, ...q.board]);
        const live = combosOf(range).filter(([a, b]) => !dead.has(a) && !dead.has(b)).length;
        expect(allHands(q).length).toBeGreaterThanOrEqual(FOURBET_JAM_MIN * live);
      }
    }
    expect(n).toBeGreaterThanOrEqual(10);
  }, 60_000);

  it('each new type generates in under 20ms on average', () => {
    for (const type of ['riverStrong', 'overcards', 'comboTurn'] as PostType[]) {
      const rand = seededRand(`speed-${type}`);
      generatePostflopQuiz(rand, { types: [type] }); // warm-up
      const n = 40;
      const t0 = performance.now();
      for (let i = 0; i < n; i++) generatePostflopQuiz(rand, { types: [type] });
      expect((performance.now() - t0) / n).toBeLessThan(20);
    }
    const rand = seededRand('speed-all');
    const n = 100;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) generatePostflopQuiz(rand);
    expect((performance.now() - t0) / n).toBeLessThan(20);
  }, 60_000);
});
