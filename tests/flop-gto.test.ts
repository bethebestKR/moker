import { describe, expect, it } from 'vitest';
import { evalFast } from '../src/shared/fasteval';
import {
  FLOP_GTO_SCENARIOS, actKey, boardCards, describeLine, flopGtoVerdict, generateFlopGtoQuiz, instructiveHands,
  nodeHands, nodeKind, spotCombos, type FlopGtoData, type FlopGtoIndex, type FlopNodeKind,
} from '../src/shared/flopGto';
import type { QuizLevel } from '../src/shared/quiz';
import indexJson from '../web/public/charts/flop-gto/index.json';
import btnBb from '../web/public/charts/flop-gto/btn-bb.json';
import coBb from '../web/public/charts/flop-gto/co-bb.json';
import utgBb from '../web/public/charts/flop-gto/utg-bb.json';
import sbBb from '../web/public/charts/flop-gto/sb-bb.json';
import btn3bCo from '../web/public/charts/flop-gto/btn3b-co.json';
import bb3bBtn from '../web/public/charts/flop-gto/bb3b-btn.json';

const index = indexJson as unknown as FlopGtoIndex;
const all = [btnBb, coBb, utgBb, sbBb, btn3bCo, bb3bBtn] as unknown as FlopGtoData[];
const byId = (id: string) => all.find((d) => d.id === id)!;
const spotOf = (id: string, flop: string) => byId(id).spots.find((s) => s.flop === flop);

let seed = 11;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

describe('flop GTO data files', () => {
  it('lists every scenario and each has solved flops', () => {
    expect(index.scenarios.map((s) => s.id).sort()).toEqual([...FLOP_GTO_SCENARIOS].sort());
    expect(all.map((d) => d.id)).toEqual([...FLOP_GTO_SCENARIOS]);
    for (const s of index.scenarios) expect(s.flops, s.id).toBe(all.find((d) => d.id === s.id)!.spots.length);
    for (const d of all) expect(d.spots.length, d.id).toBeGreaterThan(0);
  });

  it('is well formed: combos line up and every combo sums to 100', () => {
    for (const d of all) {
      expect(d.ranges.oop).toHaveLength(169);
      expect(d.ranges.ip).toHaveLength(169);
      for (const spot of d.spots) {
        expect(spot.expl, `${d.id} ${spot.flop}`).toBeLessThanOrEqual(0.5);
        const ids = spot.nodes.map((n) => n.id);
        expect(ids).toContain('a');
        expect(ids).toContain('b');
        expect(ids.some((x) => x.startsWith('c'))).toBe(true);
        for (const node of spot.nodes) {
          const tag = `${d.id} ${spot.flop} ${node.id}`;
          const combos = spotCombos(d, spot, node.p);
          const n = node.acts.length;
          expect(node.f.length, tag).toBe(combos.length * n);
          expect(node.agg.reduce((t, x) => t + x, 0), tag).toBe(100);
          if (node.r) expect(node.r.length, tag).toBe(combos.length);
          for (let i = 0; i < combos.length; i++) {
            const fr = node.f.slice(i * n, i * n + n);
            expect(fr.every((x) => Number.isInteger(x) && x >= 0 && x <= 100), tag).toBe(true);
            expect(fr.reduce((t, x) => t + x, 0), `${tag} ${combos[i]}`).toBe(100);
          }
          const board = new Set(boardCards(spot.flop));
          expect(combos.every((c) => !board.has(c.slice(0, 2)) && !board.has(c.slice(2)))).toBe(true);
        }
      }
    }
  });
});

describe('flop GTO quiz', () => {
  const kinds: FlopNodeKind[] = ['first', 'vsCheck', 'vsCbet', 'vsLead'];
  const levels: QuizLevel[] = ['easy', 'normal', 'hard'];

  it('works for every scenario, node type and level, and grades by the stored frequencies', () => {
    for (const d of all) {
      for (const kind of kinds) {
        if (!d.spots.some((s) => s.nodes.some((n) => nodeKind(n.id) === kind))) continue;
        for (const level of levels) {
          const exists = d.spots.some((s) => s.nodes.some((n) => nodeKind(n.id) === kind && instructiveHands(d, s, n).some((h) => {
            const t = Math.max(...h.fr);
            return level === 'easy' ? t >= 0.9 : level === 'normal' ? t >= 0.65 && t < 0.9 : t < 0.65;
          })));
          if (!exists) continue;
          for (let k = 0; k < 15; k++) {
            const q = generateFlopGtoQuiz(all, rand, { scenarios: [d.id], kinds: [kind], levels: [level] });
            const tag = `${q.scenario} ${q.flop} ${q.nodeId} ${q.combo}`;
            expect(q.scenario).toBe(d.id);
            expect(q.kind).toBe(kind);
            expect(q.level).toBe(level);
            // the hole cards are the stored combo and do not touch the board
            expect(q.hole.join('')).toBe(q.combo);
            expect(q.board.some((c) => q.hole.includes(c))).toBe(false);
            // freqs are exactly the stored row, best is the most frequent action
            const spot = d.spots.find((s) => s.flop === q.flop)!;
            const node = spot.nodes.find((n) => n.id === q.nodeId)!;
            const h = nodeHands(d, spot, node).find((x) => x.combo === q.combo)!;
            node.acts.forEach((a, i) => expect(q.freqs[actKey(a)], tag).toBe(h.fr[i]));
            const max = Math.max(...Object.values(q.freqs));
            expect(q.freqs[q.best], tag).toBe(max);
            expect(flopGtoVerdict(q, q.best)).toBe('best');
            for (const o of q.options) {
              const f = q.freqs[o.key]!;
              const v = flopGtoVerdict(q, o.key);
              if (o.key !== q.best && f < 0.15) expect(v).toBe('mistake');
              if (f >= 0.5) expect(v).toBe('best');
            }
            expect(q.line).toContain('플랍');
          }
        }
      }
    }
  });

  it('describes the line in Korean', () => {
    const d = byId('btn-bb');
    const spot = d.spots[0]!;
    const b = spot.nodes.find((n) => n.id === 'b')!;
    expect(describeLine(d, spot, b)).toMatch(/^BTN 2\.5BB 오픈, BB 콜 → 플랍 .+, BB 체크$/);
    const c = spot.nodes.find((n) => n.id.startsWith('c'))!;
    expect(describeLine(d, spot, c)).toMatch(/BB 체크, BTN [\d.]+BB 베팅 \(\d+%\)$/);
    const d3 = byId('bb3b-btn');
    expect(describeLine(d3, d3.spots[0]!, d3.spots[0]!.nodes[0]!)).toMatch(/^BTN 2\.5BB 오픈, BB 10BB 3벳, BTN 콜 → 플랍/);
  });
});

describe('solver output sanity', () => {
  it('BTN c-bets A72 rainbow a lot after BB checks', () => {
    const spot = spotOf('btn-bb', 'As7h2d')!;
    const b = spot.nodes.find((n) => n.id === 'b')!;
    const check = b.agg[b.acts.findIndex((a) => a.a === 'check')]!;
    expect(100 - check).toBeGreaterThanOrEqual(70);
  });

  it('the opener c-bets a dry ace-high board more often than a low connected board', () => {
    for (const id of ['btn-bb', 'co-bb', 'utg-bb']) {
      const bet = (flop: string) => {
        const b = spotOf(id, flop)?.nodes.find((n) => n.id === 'b');
        return b ? 100 - b.agg[0]! : undefined;
      };
      const dry = bet('As7h2d'), wet = bet('7s6s5h');
      if (dry !== undefined && wet !== undefined) expect(dry, id).toBeGreaterThan(wet);
    }
  });

  it('the nuts never folds', () => {
    let checked = 0;
    for (const d of all)
      for (const spot of d.spots)
        for (const node of spot.nodes) {
          const fold = node.acts.findIndex((a) => a.a === 'fold');
          if (fold < 0) continue;
          // the strongest hand in the acting player's whole range, wherever it still reaches this node
          const all = nodeHands(d, spot, node);
          const score = (c: string) => evalFast([...boardCards(spot.flop), c.slice(0, 2), c.slice(2)]);
          const best = Math.max(...all.map((h) => score(h.combo)));
          const hands = all.filter((h) => h.reach >= 0.05);
          for (const h of hands.filter((x) => score(x.combo) === best)) {
            expect(h.fr[fold], `${d.id} ${spot.flop} ${node.id} ${h.combo}`).toBe(0);
            checked++;
          }
        }
    expect(checked).toBeGreaterThan(0);
  });
});
