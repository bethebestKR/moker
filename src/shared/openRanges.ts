// Reference open-raise (RFI) ranges for 6-max NL hold'em, about 100bb deep.
// NOT solver output and not used to grade anything: shown for study only, with the source.
import { CLASSES, comboCount } from './pushfold';

export const OPEN_SOURCE = {
  name: 'PokerStrategy.com — No-Limit 6-max preflop ranges',
  url: 'https://www.pokerstrategy.com/strategy/bss/no-limit-6-max-preflop-ranges/',
  note: '6-max 캐시 기준 표준 오픈 범위(데이터베이스·경험 기반, 솔버 결과 아님). 앤티 없음, 뒤에서 모두 폴드했을 때.',
};

export interface OpenRange {
  pos: string;
  size: string; // stated open size
  combos: number; // combo count stated by the source (checked by tests)
  list: string;
}

export const OPEN_RANGES_6MAX: OpenRange[] = [
  { pos: 'UTG', size: '3BB', combos: 176, list: '55+, ATs+, KTs+, QTs+, J9s+, T8s+, 97s+, 87s, 76s, AJo+, KQo' },
  { pos: 'MP', size: '3BB', combos: 226, list: '22+, ATs+, A2s-A5s, KTs+, QTs+, 65s+, J9s, T8s, 97s, AJo+, KJo+' },
  { pos: 'CO', size: '2.5BB', combos: 426, list: '22+, A2s+, K7s+, Q8s+, J7s+, T7s+, 96s+, 85s+, 75s+, 65s, 54s, A9o+, K9o+, Q9o+, J9o+, T9o, 98o' },
  { pos: 'BTN', size: '2BB', combos: 826, list: '22+, A2s+, K2s+, Q2s+, J3s+, T3s+, 94s+, 84s+, 73s+, 63s+, 53s+, 43s, A2o+, K5o+, Q7o+, J7o+, T6o+, 96o+, 86o+, 76o, 65o' },
  { pos: 'SB', size: '3BB', combos: 410, list: '66+, A2s+, K7s+, Q7s+, J7s+, T7s+, 96s+, 85s+, 75s+, 64s+, 54s, A9o+, K9o+, Q9o+, J9o+, T9o, 98o' },
];

const R = '23456789TJQKA';
const rv = (c: string) => R.indexOf(c);

/** Expand PokerStove-style notation ("22+", "A2s+", "A2s-A5s", "KQo", "65s+") into hand classes. */
export function expandRange(list: string): Set<string> {
  const out = new Set<string>();
  const cls = (a: number, b: number, t: string) => (a === b ? R[a]! + R[b]! : R[a]! + R[b]! + t);
  for (const raw of list.split(',').map((x) => x.trim()).filter(Boolean)) {
    let m: RegExpMatchArray | null;
    if ((m = raw.match(/^([2-9TJQKA])\1-([2-9TJQKA])\2$/))) {
      // pair range "JJ-22"
      const [lo, hi] = [rv(m[1]!), rv(m[2]!)].sort((a, b) => a - b);
      for (let r = lo!; r <= hi!; r++) out.add(cls(r, r, ''));
    } else if ((m = raw.match(/^([2-9TJQKA])\1(\+)?$/))) {
      for (let r = rv(m[1]!); r <= (m[2] ? 12 : rv(m[1]!)); r++) out.add(cls(r, r, ''));
    } else if ((m = raw.match(/^([2-9TJQKA])([2-9TJQKA])([so])-([2-9TJQKA])([2-9TJQKA])\3$/)) && m[1] !== m[4]) {
      // same-gap run "JTs-98s" = JTs, T9s, 98s
      const g1 = rv(m[1]!) - rv(m[2]!), g2 = rv(m[4]!) - rv(m[5]!);
      if (g1 !== g2 || g1 <= 0) throw new Error(`bad range ${raw}`);
      const [lo, hi] = [rv(m[2]!), rv(m[5]!)].sort((a, b) => a - b);
      for (let k = lo!; k <= hi!; k++) out.add(cls(k + g1, k, m[3]!));
    } else if ((m = raw.match(/^([2-9TJQKA])([2-9TJQKA])([so])-([2-9TJQKA])([2-9TJQKA])\3$/))) {
      const [lo, hi] = [rv(m[2]!), rv(m[5]!)].sort((a, b) => a - b);
      for (let k = lo!; k <= hi!; k++) out.add(cls(rv(m[1]!), k, m[3]!));
    } else if ((m = raw.match(/^([2-9TJQKA])([2-9TJQKA])([so])(\+)?$/))) {
      const hi = rv(m[1]!), lo = rv(m[2]!);
      if (lo >= hi) throw new Error(`bad range ${raw}`);
      if (!m[4]) out.add(cls(hi, lo, m[3]!));
      else if (hi - lo === 1) {
        // connectors: "65s+" = 65s, 76s, ... up to AKs
        for (let k = 0; hi + k <= 12; k++) out.add(cls(hi + k, lo + k, m[3]!));
      } else for (let k = lo; k < hi; k++) out.add(cls(hi, k, m[3]!)); // "K7s+" = K7s..KQs
    } else throw new Error(`bad range ${raw}`);
  }
  return out;
}

/** 169-digit frequency string in CLASSES order (9 = always open, 0 = fold). */
export function openRangeDigits(list: string): string {
  const s = expandRange(list);
  return CLASSES.map((c) => (s.has(c) ? '9' : '0')).join('');
}

export const rangeCombos = (list: string) => [...expandRange(list)].reduce((a, c) => a + comboCount(c), 0);
