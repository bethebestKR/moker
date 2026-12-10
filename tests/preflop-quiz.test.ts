import { describe, expect, it } from 'vitest';
import model from '../web/public/charts/preflop-model.json';
import stacks from '../web/public/charts/preflop-model-stacks.json';
import { CLASSES } from '../src/shared/pushfold';
import { generatePfQuiz, instructiveHands, type PfChart } from '../src/shared/preflop';

const charts = model as unknown as PfChart[];
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

describe('preflop quiz pool', () => {
  it('vs-3-bet problems only deal hands the hero opens', () => {
    for (let i = 0; i < 400; i++) {
      const q = generatePfQuiz(charts, rand, { scenarios: ['vs3bet'] });
      const rfi = charts.find((c) => c.scenario === 'rfi' && c.hero === q.hero && c.game === q.game && c.players === q.players && c.stack === q.stack)!;
      const h = CLASSES.indexOf(q.cls);
      expect(rfi.actions.some((a) => a.a !== 'limp' && a.f[h]! >= 25), `${q.chartId} ${q.cls}`).toBe(true);
    }
  });
  it('skips spots where the approximate model is known to be weak', () => {
    const all = [...charts, ...(stacks as unknown as PfChart[])];
    let btnCo = 0;
    for (let i = 0; i < 3000; i++) {
      const q = generatePfQuiz(all, rand, { scenarios: ['vsOpen'] });
      expect(q.game === 'mtt' && q.hero === 'BB', q.chartId).toBe(false);
      if (q.hero === 'BTN' && q.villain === 'CO') {
        btnCo++;
        expect(['55', '66', '77', '88', '99'], q.chartId).not.toContain(q.cls);
      }
    }
    expect(btnCo).toBeGreaterThan(0); // the spot itself is still asked, just not those pairs
    // only mtt BB-defence charts available: nothing left to ask
    const bbOnly = all.filter((c) => c.game === 'mtt' && c.scenario === 'vsOpen' && c.hero === 'BB');
    expect(() => generatePfQuiz(bbOnly, rand)).toThrow();
  });
  it('includes easy hands one step inside the range edge', () => {
    const utg = charts.find((c) => c.id === 'model-cash-6-rfi-UTG-100')!;
    const hs = instructiveHands(utg).map((h) => CLASSES[h]);
    expect(hs.length).toBeGreaterThan(20);
    expect(hs).not.toContain('AA'); // deep inside the range: never asked
    expect(hs).not.toContain('72o');
  });
});
