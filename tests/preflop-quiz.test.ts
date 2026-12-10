import { describe, expect, it } from 'vitest';
import model from '../web/public/charts/preflop-model.json';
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
  it('includes easy hands one step inside the range edge', () => {
    const utg = charts.find((c) => c.id === 'model-cash-6-rfi-UTG-100')!;
    const hs = instructiveHands(utg).map((h) => CLASSES[h]);
    expect(hs.length).toBeGreaterThan(20);
    expect(hs).not.toContain('AA'); // deep inside the range: never asked
    expect(hs).not.toContain('72o');
  });
});
