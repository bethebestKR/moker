import { describe, expect, it } from 'vitest';
import { CLASSES } from '../src/shared/pushfold';
import {
  REFERENCE_CHARTS, generatePfQuiz, handFreqs, instructiveHands, normPos, parseRange, pfSeats, pfVerdict, rangeText,
  toPercent, validateChart, type PfChart,
} from '../src/shared/preflop';

const at = (f: number[], c: string) => f[CLASSES.indexOf(c)];

describe('parseRange', () => {
  it('reads solver exports, combos, notation and brackets', () => {
    const a = parseRange('AA:1,AKs:0.5, AKo:25\nQQ');
    expect(at(a, 'AA')).toBe(1);
    expect(at(a, 'AKs')).toBe(0.5);
    expect(at(a, 'AKo')).toBe(0.25);
    expect(at(a, 'QQ')).toBe(1);
    expect(at(a, 'KK')).toBe(0);
    const b = parseRange('AhKh:1,AsKs:1');
    expect(at(b, 'AKs')).toBe(0.5);
    const c = parseRange('TT+, A5s-A2s:0.5, KQ');
    expect(at(c, 'JJ')).toBe(1);
    expect(at(c, 'A3s')).toBe(0.5);
    expect(at(c, 'KQo')).toBe(1);
    expect(at(c, 'KQs')).toBe(1);
    const d = parseRange('[50]AJo, KJs[/50], 99');
    expect(at(d, 'AJo')).toBe(0.5);
    expect(at(d, 'KJs')).toBe(0.5);
    expect(at(d, '99')).toBe(1);
    expect(() => parseRange('ZZ')).toThrow();
  });
  it('round-trips through rangeText', () => {
    const f = toPercent(parseRange('AA,AKs:0.5,72o:0.1'));
    expect(toPercent(parseRange(rangeText(f)))).toEqual(f);
  });
});

const chart = (over: Partial<PfChart> = {}): PfChart => ({
  id: 't1', game: 'cash', players: 6, stack: 100, ante: 0, scenario: 'vsOpen', hero: 'BTN', villain: 'CO', openSize: 2.5,
  actions: [
    { a: '3bet', size: 8, f: toPercent(parseRange('QQ+,AKs,A5s:0.5,KJo:0.2')) },
    { a: 'call', f: toPercent(parseRange('JJ-22,AQs-A2s,KQo,AJs,KTs+,QTs+,JTs,T9s,98s,A5s:0.5,KJo:0.3')) },
  ],
  source: 'test', solver: true, ...over,
});

describe('charts and quiz', () => {
  it('validates', () => {
    expect(validateChart(chart())).toBeNull();
    expect(validateChart(chart({ villain: 'SB' }))).toMatch(/앞 자리/);
    expect(validateChart(chart({ hero: 'XX' }))).toMatch(/자리/);
    const bad = chart();
    bad.actions[1]!.f[CLASSES.indexOf('QQ')] = 50; // QQ 3bet 100 + call 50
    expect(validateChart(bad)).toMatch(/QQ/);
    for (const r of REFERENCE_CHARTS) expect(validateChart(r), r.id).toBeNull();
  });
  it('normalizes positions', () => {
    expect(normPos('MP', 6)).toBe('HJ');
    expect(normPos('bu', 6)).toBe('BTN');
    expect(normPos('UTG1', 8)).toBe('UTG+1');
    expect(normPos('LJ', 6)).toBeNull();
  });
  it('frequencies add up, fold is the rest', () => {
    const fr = handFreqs(chart(), CLASSES.indexOf('A5s'));
    expect(fr.map((x) => [x.key, x.f])).toEqual([['fold', 0], ['3bet:8', 0.5], ['call', 0.5]]);
    expect(handFreqs(chart(), CLASSES.indexOf('72o'))[0]!.f).toBe(1);
  });
  it('asks only instructive hands and grades by frequency', () => {
    const c = chart();
    const ins = instructiveHands(c).map((h) => CLASSES[h]);
    expect(ins).toContain('A5s');
    expect(ins).not.toContain('72o');
    expect(ins).not.toContain('AA');
    let seed = 5;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < 300; i++) {
      const q = generatePfQuiz([c], rand);
      const sum = Object.values(q.freqs).reduce((a, b) => a + b, 0);
      expect(Math.abs(sum - 1)).toBeLessThan(0.02);
      expect(q.freqs[q.best]).toBe(Math.max(...Object.values(q.freqs)));
      expect(pfVerdict(q, q.best)).toBe('best');
      expect(q.hole).toHaveLength(2);
    }
    const q = { freqs: { fold: 0.1, call: 0.6, '3bet:8': 0.3 }, best: 'call' };
    expect(pfVerdict(q, 'call')).toBe('best');
    expect(pfVerdict(q, '3bet:8')).toBe('ok');
    expect(pfVerdict(q, 'fold')).toBe('mistake');
  });
  it('builds the table and pot', () => {
    const { seats, pot } = pfSeats(chart());
    expect(seats.map((s) => s.state)).toEqual(['folded', 'folded', 'open', 'hero', 'waiting', 'waiting']);
    expect(pot).toBe(4); // 2.5 + 0.5 + 1
    const v3 = pfSeats(chart({ scenario: 'vs3bet', hero: 'CO', villain: 'BTN', openSize: 2.5, threeBetSize: 8 }));
    expect(v3.seats.map((s) => s.state)).toEqual(['folded', 'folded', 'hero', '3bet', 'waiting', 'waiting']);
    expect(v3.pot).toBe(12);
  });
  it('reference charts produce open-or-fold questions', () => {
    const q = generatePfQuiz(REFERENCE_CHARTS);
    expect(q.options.map((o) => o.a)).toEqual(['fold', 'raise']);
    expect(q.solver).toBe(false);
  });
});
