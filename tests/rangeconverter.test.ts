import { describe, expect, it } from 'vitest';
import rc from '../web/public/charts/rangeconverter-6max-100bb.json';
import { chartKind, generatePfQuiz, validateChart, type PfChart } from '../src/shared/preflop';

const charts = rc as unknown as PfChart[];

describe('RangeConverter 6-max 100bb charts', () => {
  it('are valid, unique and tagged as solver summaries', () => {
    expect(charts.length).toBe(35);
    expect(new Set(charts.map((c) => c.id)).size).toBe(35);
    for (const c of charts) {
      expect(validateChart(c), c.id).toBeNull();
      expect(chartKind(c)).toBe('summary');
      expect(c.actions.reduce((s, a) => s + a.f[0]!, 0), `${c.id} AA`).toBe(100);
    }
  });
  it('produce quizzes only when chosen', () => {
    let seed = 1;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 50; i++) {
      const q = generatePfQuiz(charts, rand, { kinds: ['summary'] });
      expect(q?.kind).toBe('summary');
    }
  });
});
