// Checks for the approximate preflop model (scripts/gen-preflop.mjs -> web/public/charts/preflop-model.json).
// Ballpark ranges are well-known solver numbers with generous tolerances: the model is not a solver.
import { describe, expect, it } from 'vitest';
import modelJson from '../web/public/charts/preflop-model.json';
import stacksJson from '../web/public/charts/preflop-model-stacks.json';
import { validateChart, type PfChart } from '../src/shared/preflop';
import { CLASSES, comboCount, positionNames } from '../src/shared/pushfold';
import {
  MODEL_SPOTS, eqr, modelChartId, modelSizes, playability, realisedShare, seatNames, toIntPercents, type ModelSpot,
} from '../src/shared/preflopModel';

const charts = modelJson as unknown as PfChart[];

const idx = (c: string) => CLASSES.indexOf(c);
/** Share (0..1) of all 1326 combos taking the action. */
const pct = (f: number[]) => f.reduce((t, x, h) => t + x * comboCount(CLASSES[h]!), 0) / 1326 / 100;
const total = (c: PfChart, h: number) => c.actions.reduce((t, a) => t + a.f[h]!, 0);
const get = (s: ModelSpot, scenario: PfChart['scenario'], hero: string, villain?: string) => {
  const c = charts.find((x) => x.id === modelChartId(s, scenario, hero, villain));
  if (!c) throw new Error(`missing ${modelChartId(s, scenario, hero, villain)}`);
  return c;
};
const rfi = (s: ModelSpot, hero: string) => pct(get(s, 'rfi', hero).actions[0]!.f);
const defend = (s: ModelSpot, hero: string, villain: string) => {
  const c = get(s, 'vsOpen', hero, villain);
  return { call: pct(c.actions[0]!.f), threeBet: pct(c.actions[1]!.f) };
};
const cash6 = MODEL_SPOTS.find((s) => s.game === 'cash' && s.players === 6)!;

describe('preflop model helpers', () => {
  it('seat names match the app', () => {
    for (const p of [6, 8, 9]) expect(seatNames(p)).toEqual(positionNames(p));
  });
  it('realised shares are zero-sum and favour position / playability', () => {
    for (const e of [0.1, 0.35, 0.5, 0.8]) {
      const a = realisedShare(e, 1, 0.8, 1.2), b = realisedShare(1 - e, 0.8, 1, 1.2);
      expect(a + b).toBeCloseTo(1, 12);
    }
    expect(realisedShare(0.5, 1, 0.8)).toBeGreaterThan(0.5);
    expect(eqr('76s', 'srp', false)).toBeGreaterThan(eqr('72o', 'srp', false));
    expect(eqr('72o', 'srp', true)).toBeGreaterThan(eqr('72o', 'srp', false));
    expect(playability('JTs')).toBeGreaterThan(playability('JTo'));
  });
  it('sizes follow the documented rules', () => {
    const c = modelSizes(cash6, 3, 5); // BTN vs BB
    expect(c).toMatchObject({ open: 2.5, threeBet: 10, fourBetIsAllIn: false });
    expect(modelSizes(cash6, 2, 3).threeBet).toBe(7.5); // BTN 3-bets the CO in position
    expect(modelSizes(cash6, 4, 5).open).toBe(3); // SB
    const mtt = MODEL_SPOTS.find((s) => s.game === 'mtt' && s.players === 8)!;
    expect(modelSizes(mtt, 0, 7)).toMatchObject({ open: 2.2, fourBetIsAllIn: true });
  });
  it('percent rounding never exceeds 100', () => {
    for (const ps of [[0.333, 0.333, 0.334], [0.995], [0.01, 0.6], [0.5, 0.5]]) {
      const out = toIntPercents(ps);
      expect(out.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(100);
    }
    expect(toIntPercents([0.995])).toEqual([100]);
    expect(toIntPercents([0.01, 0.6])).toEqual([0, 60]);
  });
});

describe('preflop-model.json', () => {
  it('loads and every chart is valid', () => {
    expect(Array.isArray(charts)).toBe(true);
    for (const c of charts) {
      expect(validateChart(c), c.id).toBeNull();
      expect(c.solver).toBe(false);
      expect(c.source).toContain('근사 모델');
      if (c.game === 'mtt') expect(c.source).toContain('ICM');
      expect(c.id).toMatch(/^[\w-]{1,40}$/);
    }
    expect(new Set(charts.map((c) => c.id)).size).toBe(charts.length);
  });

  it('covers every seat and pair of every table', () => {
    let expected = 0;
    for (const s of MODEL_SPOTS) {
      const names = positionNames(s.players);
      for (let i = 0; i < names.length - 1; i++) {
        const c = get(s, 'rfi', names[i]!);
        expect(c).toMatchObject({ game: s.game, players: s.players, stack: s.stack, ante: s.ante });
        expect(c.actions[0]!.size).toBe(modelSizes(s, i, names.length - 1).open);
        expected++;
        for (let j = i + 1; j < names.length; j++) {
          const z = modelSizes(s, i, j);
          const vo = get(s, 'vsOpen', names[j]!, names[i]);
          expect(vo.openSize).toBe(z.open);
          expect(vo.actions.map((a) => a.a)).toEqual(['call', '3bet']);
          const v3 = get(s, 'vs3bet', names[i]!, names[j]);
          expect(v3).toMatchObject({ openSize: z.open, threeBetSize: z.threeBet });
          expect(v3.actions.map((a) => a.a)).toEqual(['call', z.fourBetIsAllIn ? 'allin' : '4bet']);
          expected += 2;
        }
      }
    }
    expect(charts.length).toBe(expected);
    expect(expected).toBe(276); // cash 6 + 8, mtt 6 + 8 + 9
  });

  it('frequencies are integer percents summing to at most 100', () => {
    for (const c of charts)
      for (let h = 0; h < 169; h++) {
        for (const a of c.actions) expect(Number.isInteger(a.f[h])).toBe(true);
        expect(total(c, h), `${c.id} ${CLASSES[h]}`).toBeLessThanOrEqual(100);
      }
  });

  it('has mixed strategies at range edges', () => {
    const mixed = charts.reduce((t, c) => {
      for (let h = 0; h < 169; h++) if (c.actions.some((a) => a.f[h]! > 0 && a.f[h]! < 100)) t++;
      return t;
    }, 0);
    expect(mixed).toBeGreaterThan(200);
  });

  it('never folds AA or KK', () => {
    for (const c of charts) {
      expect(total(c, idx('AA')), c.id).toBe(100);
      expect(total(c, idx('KK')), c.id).toBe(100);
    }
  });

  it('folds 72o except for late steals and the BB against the SB', () => {
    for (const c of charts) {
      const late = c.scenario === 'rfi' && (c.hero === 'BTN' || c.hero === 'SB');
      const bbVsSb = c.scenario === 'vsOpen' && c.hero === 'BB' && c.villain === 'SB';
      if (!late && !bbVsSb) expect(total(c, idx('72o')), c.id).toBe(0);
    }
  });

  it('opens wider from later seats and the BB defends wider against later openers', () => {
    for (const s of MODEL_SPOTS) {
      const names = positionNames(s.players);
      const open = names.slice(0, -2).map((n) => rfi(s, n)); // UTG .. BTN
      for (let k = 1; k < open.length; k++) expect(open[k]!, `${s.game} ${s.players} ${names[k]}`).toBeGreaterThan(open[k - 1]!);
      const bb = names.slice(0, -1).map((n) => {
        const d = defend(s, 'BB', n);
        return d.call + d.threeBet;
      });
      for (let k = 1; k < bb.length; k++) expect(bb[k]!, `${s.game} ${s.players} BB vs ${names[k]}`).toBeGreaterThan(bb[k - 1]!);
    }
  });

  it('lands near solver ballparks (cash 6-max 100bb, generous tolerances)', () => {
    expect(rfi(cash6, 'UTG')).toBeGreaterThan(0.12);
    expect(rfi(cash6, 'UTG')).toBeLessThan(0.22);
    expect(rfi(cash6, 'HJ')).toBeGreaterThan(0.16);
    expect(rfi(cash6, 'HJ')).toBeLessThan(0.26);
    expect(rfi(cash6, 'CO')).toBeGreaterThan(0.21);
    expect(rfi(cash6, 'CO')).toBeLessThan(0.34);
    expect(rfi(cash6, 'BTN')).toBeGreaterThan(0.32);
    expect(rfi(cash6, 'BTN')).toBeLessThan(0.52);
    expect(rfi(cash6, 'SB')).toBeGreaterThan(0.3);
    expect(rfi(cash6, 'SB')).toBeLessThan(0.55);

    const bb = defend(cash6, 'BB', 'BTN');
    expect(bb.call + bb.threeBet).toBeGreaterThan(0.48);
    expect(bb.call + bb.threeBet).toBeLessThan(0.7);
    expect(bb.threeBet).toBeGreaterThan(0.08);
    expect(bb.threeBet).toBeLessThan(0.17);

    const btn = defend(cash6, 'BTN', 'CO');
    expect(btn.threeBet).toBeGreaterThan(0.05);
    expect(btn.threeBet).toBeLessThan(0.15);
    expect(btn.call).toBeGreaterThan(0.06);
    expect(btn.call).toBeLessThan(0.2);
  });

  it('tournament ranges are sane (40bb with ante)', () => {
    for (const s of MODEL_SPOTS.filter((x) => x.game === 'mtt')) {
      expect(rfi(s, 'UTG')).toBeGreaterThan(0.1);
      expect(rfi(s, 'UTG')).toBeLessThan(0.3);
      expect(rfi(s, 'BTN')).toBeGreaterThan(0.38);
      expect(rfi(s, 'BTN')).toBeLessThan(0.65);
    }
  });

  it('the JSON stays small', () => {
    expect(JSON.stringify(charts).length).toBeLessThan(1.5e6);
  });
});

describe('preflop-model-stacks.json (extra stack depths)', () => {
  const stacks = stacksJson as unknown as PfChart[];
  // cash 60-200bb were dropped after generation: the model has no stack-depth effect there (same as 100bb)
  const depths = { cash: [40], mtt: [25, 30, 35, 50, 60, 80, 100] };
  it('covers 6- and 8-max at every depth with valid, unique charts', () => {
    const perTable = (p: number) => (p - 1) + p * (p - 1); // rfi + vsOpen + vs3bet
    expect(stacks.length).toBe(1 * (perTable(6) + perTable(8)) + 7 * (perTable(6) + perTable(8)));
    expect(new Set(stacks.map((c) => c.id)).size).toBe(stacks.length);
    for (const c of stacks) {
      expect(validateChart(c), c.id).toBeNull();
      expect(depths[c.game]).toContain(c.stack);
      expect(c.ante).toBe(c.game === 'mtt' ? 0.125 : 0);
      expect(c.id.endsWith(`-${c.stack}`)).toBe(true);
      expect(total(c, idx('AA')), c.id).toBe(100);
    }
    expect(JSON.stringify(stacks).length).toBeLessThan(1.5e6);
  });
  it('opens wider from later seats at every depth', () => {
    for (const game of ['cash', 'mtt'] as const)
      for (const stack of depths[game])
        for (const players of [6, 8]) {
          const s = { game, players, stack, ante: game === 'mtt' ? 0.125 : 0 };
          const names = positionNames(players).slice(0, -2);
          const open = names.map((n) => pct(stacks.find((c) => c.id === modelChartId(s, 'rfi', n))!.actions[0]!.f));
          for (let k = 1; k < open.length; k++) expect(open[k]!, `${game} ${players} ${stack} ${names[k]}`).toBeGreaterThan(open[k - 1]!);
        }
  });
});
