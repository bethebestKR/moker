import { describe, expect, it } from 'vitest';
import { REF_SPOTS, buildRefCharts, listCombos, spotMatchesSource } from '../src/shared/refCharts';
import { CLASSES } from '../src/shared/pushfold';
import { handFreqs, validateChart } from '../src/shared/preflop';

describe('PokerStrategy reference charts', () => {
  it('reports which source lists reproduce their stated combo counts', () => {
    const bad = REF_SPOTS.filter((s) => !spotMatchesSource(s)).map((s) => `${s.hero} ${s.scenario} ${s.villain}: ` + [s.call, ...s.raise].map((l) => `${listCombos(l.text)}/${l.n}`).join(' '));
    console.log('mismatching source spots:', bad);
    expect(REF_SPOTS.length - bad.length).toBeGreaterThanOrEqual(25);
  });
  it('builds valid charts; premium hands never fold', () => {
    const charts = buildRefCharts();
    for (const c of charts) {
      expect(validateChart(c), c.id).toBeNull();
      for (const h of ['AA', 'KK']) expect(handFreqs(c, CLASSES.indexOf(h))[0]!.f, `${c.id} ${h}`).toBe(0);
    }
    const bb = charts.find((c) => c.id === 'ref-cash-6-vsOpen-BB-BTN')!;
    const ak = handFreqs(bb, CLASSES.indexOf('A5o'));
    expect(ak.find((x) => x.key === 'call')!.f).toBe(1);
  });
});
