import { describe, expect, it } from 'vitest';
import { OPEN_RANGES_6MAX, expandRange, openRangeDigits, rangeCombos } from '../src/shared/openRanges';

describe('reference open ranges', () => {
  it('parses notation', () => {
    expect([...expandRange('QQ+')].sort()).toEqual(['AA', 'KK', 'QQ']);
    expect([...expandRange('K7s+')]).toEqual(['K7s', 'K8s', 'K9s', 'KTs', 'KJs', 'KQs']);
    expect([...expandRange('A2s-A4s')]).toEqual(['A2s', 'A3s', 'A4s']);
    expect([...expandRange('J9o+')]).toEqual(['J9o', 'JTo']);
    expect(rangeCombos('AA, AKs, AKo')).toBe(6 + 4 + 12);
    expect(openRangeDigits('AA').split('').filter((x) => x === '9')).toHaveLength(1);
  });
  it('every chart matches the combo count stated by the source', () => {
    for (const r of OPEN_RANGES_6MAX) expect(rangeCombos(r.list), r.pos).toBe(r.combos);
  });
});
