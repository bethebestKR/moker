export type Card = string; // e.g. "As", "Td", "2c"

export const RANKS = '23456789TJQKA';
export const SUITS = 'shdc';

export function rankOf(c: Card): number {
  return RANKS.indexOf(c[0]) + 2; // 2..14
}
export function suitOf(c: Card): string {
  return c[1];
}

export function freshDeck(): Card[] {
  const d: Card[] = [];
  for (const s of SUITS) for (const r of RANKS) d.push(r + s);
  return d;
}

/** Fisher–Yates shuffle using a [0,1) random source. */
export function shuffle(deck: Card[], rand: () => number): Card[] {
  const a = deck.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Cryptographically secure random in [0,1). Works in Workers, browsers and Node 19+. */
export function secureRandom(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] / 0x100000000;
}

export const CATEGORY_NAMES = [
  '하이카드',
  '원페어',
  '투페어',
  '트리플',
  '스트레이트',
  '플러시',
  '풀하우스',
  '포카드',
  '스트레이트 플러시',
];

export interface HandValue {
  score: number;
  category: number;
  name: string;
  best: Card[];
}

const B = 15;

function score5(cards: Card[]): number {
  const ranks = cards.map(rankOf).sort((a, b) => b - a);
  const flush = cards.every((c) => suitOf(c) === suitOf(cards[0]));
  const uniq = [...new Set(ranks)];
  let straightHigh = 0;
  if (uniq.length === 5) {
    if (ranks[0] - ranks[4] === 4) straightHigh = ranks[0];
    else if (ranks[0] === 14 && ranks[1] === 5) straightHigh = 5; // wheel
  }
  const counts = new Map<number, number>();
  for (const r of ranks) counts.set(r, (counts.get(r) ?? 0) + 1);
  // groups sorted by count desc, then rank desc
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const enc = (cat: number, ks: number[]) => {
    let s = cat;
    for (let i = 0; i < 5; i++) s = s * B + (ks[i] ?? 0);
    return s;
  };
  if (straightHigh && flush) return enc(8, [straightHigh]);
  if (groups[0][1] === 4) return enc(7, [groups[0][0], groups[1][0]]);
  if (groups[0][1] === 3 && groups[1][1] === 2) return enc(6, [groups[0][0], groups[1][0]]);
  if (flush) return enc(5, ranks);
  if (straightHigh) return enc(4, [straightHigh]);
  if (groups[0][1] === 3) return enc(3, groups.map((g) => g[0]));
  if (groups[0][1] === 2 && groups[1][1] === 2) return enc(2, groups.map((g) => g[0]));
  if (groups[0][1] === 2) return enc(1, groups.map((g) => g[0]));
  return enc(0, ranks);
}

export function categoryOf(score: number): number {
  return Math.floor(score / B ** 5);
}

/** Evaluate the best 5-card hand from 5..7 cards. */
export function evaluate(cards: Card[]): HandValue {
  const n = cards.length;
  let best = -1;
  let bestCards: Card[] = [];
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++)
      for (let c = b + 1; c < n; c++)
        for (let d = c + 1; d < n; d++)
          for (let e = d + 1; e < n; e++) {
            const five = [cards[a], cards[b], cards[c], cards[d], cards[e]];
            const s = score5(five);
            if (s > best) {
              best = s;
              bestCards = five;
            }
          }
  const category = categoryOf(best);
  return { score: best, category, name: CATEGORY_NAMES[category], best: bestCards };
}
