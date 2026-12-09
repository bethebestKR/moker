// Fast integer hand evaluator (5..7 cards) for exact equity enumeration.
// Cards are ints: rank * 4 + suit (rank 0..12 = 2..A, suit 0..3 = s h d c).
// A hand is held as four 13-bit suit masks; scores compare like evaluate().score (higher wins, equal = tie).
// Validated against evaluate() in tests/postflop.test.ts.
import type { Card } from './cards';

const RANKS = '23456789TJQKA';
const SUITS = 'shdc';

export const P1 = 13, P2 = 169, P3 = 2197, P4 = 28561, P5 = 371293;

export const cardIndex = (c: Card): number => RANKS.indexOf(c[0]!) * 4 + SUITS.indexOf(c[1]!);
export const cardName = (i: number): Card => RANKS[i >> 2]! + SUITS[i & 3]!;

/** Highest straight rank in a rank mask (3 = wheel A-5), or -1. */
export const STR = new Int8Array(8192);
/** Highest set bit, or -1. */
export const HI = new Int8Array(8192);
export const PC = new Uint8Array(8192);
const TOP5 = new Int32Array(8192);
const TOP3 = new Int32Array(8192);
const TOP2 = new Int32Array(8192);

for (let m = 0; m < 8192; m++) {
  let sh = -1;
  for (let h = 12; h >= 4; h--) if (((m >> (h - 4)) & 31) === 31) { sh = h; break; }
  if (sh < 0 && (m & 0x100f) === 0x100f) sh = 3;
  STR[m] = sh;
  let hi = -1, pc = 0;
  const ds: number[] = [];
  for (let r = 12; r >= 0; r--) if (m & (1 << r)) { if (hi < 0) hi = r; pc++; ds.push(r); }
  HI[m] = hi;
  PC[m] = pc;
  const d = (i: number) => ds[i] ?? 0;
  TOP5[m] = d(0) * P4 + d(1) * P3 + d(2) * P2 + d(3) * P1 + d(4);
  TOP3[m] = d(0) * P2 + d(1) * P1 + d(2);
  TOP2[m] = d(0) * P1 + d(1);
}

const kick = (m: number) => (m ? HI[m]! : 0);

/** Score of the best 5-card hand contained in the four suit masks (5..7 cards in total). */
export function evalMasks(s0: number, s1: number, s2: number, s3: number): number {
  // flush (with at most 7 cards, a flush excludes quads and full houses)
  let f = 0;
  if (PC[s0]! >= 5) f = s0;
  else if (PC[s1]! >= 5) f = s1;
  else if (PC[s2]! >= 5) f = s2;
  else if (PC[s3]! >= 5) f = s3;
  if (f) {
    const sh = STR[f]!;
    return sh >= 0 ? 8 * P5 + sh * P4 : 5 * P5 + TOP5[f]!;
  }
  const rm = s0 | s1 | s2 | s3;
  const q = s0 & s1 & s2 & s3;
  if (q) {
    const qr = HI[q]!;
    return 7 * P5 + qr * P4 + kick(rm & ~(1 << qr)) * P3;
  }
  const ge3 = (s0 & s1 & s2) | (s0 & s1 & s3) | (s0 & s2 & s3) | (s1 & s2 & s3);
  const ge2 = (s0 & s1) | (s0 & s2) | (s0 & s3) | (s1 & s2) | (s1 & s3) | (s2 & s3);
  const p = ge2 & ~ge3;
  if (ge3) {
    const tr = HI[ge3]!;
    const pp = p | (ge3 & ~(1 << tr));
    if (pp) return 6 * P5 + tr * P4 + HI[pp]! * P3;
  }
  const sh = STR[rm]!;
  if (sh >= 0) return 4 * P5 + sh * P4;
  if (ge3) {
    const tr = HI[ge3]!;
    return 3 * P5 + tr * P4 + TOP2[rm & ~(1 << tr)]! * P2;
  }
  if (p) {
    const p1 = HI[p]!;
    const rest = p & ~(1 << p1);
    if (rest) {
      const p2 = HI[rest]!;
      return 2 * P5 + p1 * P4 + p2 * P3 + kick(rm & ~(1 << p1) & ~(1 << p2)) * P2;
    }
    return 1 * P5 + p1 * P4 + TOP3[rm & ~(1 << p1)]! * P1;
  }
  return TOP5[rm]!;
}

/** Suit masks of a set of int cards. */
export function masksOf(cards: number[]): [number, number, number, number] {
  const m: [number, number, number, number] = [0, 0, 0, 0];
  for (const c of cards) m[c & 3] |= 1 << (c >> 2);
  return m;
}

export function evalInts(cards: number[]): number {
  const m = masksOf(cards);
  return evalMasks(m[0], m[1], m[2], m[3]);
}

export const evalFast = (cards: Card[]): number => evalInts(cards.map(cardIndex));

/** Hand category 0..8 (same numbering as cards.ts CATEGORY_NAMES). */
export const categoryOfScore = (score: number) => Math.floor(score / P5);
