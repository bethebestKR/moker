// Reference 6-max cash charts for facing an open and facing a 3-bet, copied verbatim from
// PokerStrategy.com's 6-max preflop lessons (UTG/MP/CO/BU/SB/BB). Not solver output.
// Every list carries the combo count the source states; a chart is only used when all its lists
// reproduce those counts exactly (this filters out typos on the source pages).
import { CLASSES, comboCount } from './pushfold';
import type { PfChart } from './preflop';
import { parseRange, toPercent } from './preflop';

export const REF_SOURCE = 'PokerStrategy.com 6-max 프리플랍 레슨 (참고, 솔버 아님)';
const AA5 = 'AdAh, AdAs, AhAs, AdAc, AhAc';
const KK3 = 'KhKs, KhKc, KsKc';
const AA1KK3 = 'AsAc, KdKh, KdKs, KdKc';

interface RefList { text: string; n: number }
interface RefSpot {
  hero: string; // PokerStrategy names: UTG MP CO BU SB BB
  villain: string;
  scenario: 'vsOpen' | 'vs3bet';
  call: RefList;
  raise: RefList[]; // 3-bet (vsOpen) or 4-bet (vs3bet) lists, merged
}

export const REF_SPOTS: RefSpot[] = [
  // ---- facing an open: defender = hero, opener = villain
  { hero: 'MP', villain: 'UTG', scenario: 'vsOpen', call: { text: `${AA1KK3}, QQ-88, AQs+, KQs, AKo`, n: 58 }, raise: [{ text: 'AJs, T9s, 98s, 87s, AQo', n: 28 }, { text: `${AA5}, ${KK3}`, n: 8 }] },
  { hero: 'CO', villain: 'UTG', scenario: 'vsOpen', call: { text: `${AA1KK3}, QQ-66, AQs+, KQs, QJs, JTs, T9s, 98s, AKo`, n: 86 }, raise: [{ text: 'AQo, AJs', n: 16 }, { text: `${AA5}, ${KK3}`, n: 8 }] },
  { hero: 'CO', villain: 'MP', scenario: 'vsOpen', call: { text: `${AA1KK3}, JJ-66, ATs+, KTs+, QTs+, JTs, T9s, 98s, AQo`, n: 100 }, raise: [{ text: '87s, 76s, 65s, AJo, KJo+', n: 48 }, { text: `${AA5}, ${KK3}, QQ, AKo`, n: 26 }] },
  { hero: 'BU', villain: 'UTG', scenario: 'vsOpen', call: { text: 'JJ-55, AsAc, KdKh, KdKs, KdKc, QdQh, QdQs, QdQc, AJs+, KQs, JTs-98s, AdKh, AdKs, AdKc, AhKs, AhKc, AsKc', n: 83 }, raise: [{ text: '87s, 76s, 65s, AQo, KQo', n: 36 }, { text: `${AA5}, ${KK3}, QhQs, QhQc, QsQc, AhKd, AsKd, AsKh, AcKd, AcKh, AcKs`, n: 17 }] },
  { hero: 'BU', villain: 'MP', scenario: 'vsOpen', call: { text: `JJ-55, ${AA1KK3}, AJs+, KQ, QJs, JTs, T9s, 98s, AQo`, n: 102 }, raise: [{ text: 'ATs, KJs, J9s, T8s, 97s, 87s, 76s, AJo, KJo', n: 52 }, { text: `${AA5}, ${KK3}, QQ, AKo`, n: 26 }] },
  { hero: 'BU', villain: 'CO', scenario: 'vsOpen', call: { text: `99-55, ${AA1KK3}, AQs-A9s, K9s+, Q9s+, J9s+, T8s+, 97s+, 87s, AJo, KJo+, QJo`, n: 154 }, raise: [{ text: 'A5s-A2s, K8s, Q8s, J8s, T7s, 96s, 86s, 76s, 65s, 54s, ATo', n: 64 }, { text: `QQ-TT, ${AA5}, ${KK3}, AKs, AQo+`, n: 54 }] },
  { hero: 'SB', villain: 'UTG', scenario: 'vsOpen', call: { text: 'QQ-88, AQs+, AKo', n: 50 }, raise: [{ text: 'AQo, KQs', n: 16 }, { text: 'KK+', n: 12 }] },
  { hero: 'SB', villain: 'MP', scenario: 'vsOpen', call: { text: 'QQ-77, AQs+, KQs, JTs, T9s, AKo', n: 68 }, raise: [{ text: 'AQo, KQo', n: 24 }, { text: 'KK+', n: 12 }] },
  { hero: 'SB', villain: 'CO', scenario: 'vsOpen', call: { text: `99-66, ${AA1KK3}, AQs-AJs, KJs+, QJs, JTs, T9s, 98s, AJo, KQo`, n: 84 }, raise: [{ text: 'ATs, A5s-A2s, KTs, QTs, J9s, T8s, 97s, 86s+, 76s, KJo', n: 64 }, { text: `QQ-TT, ${AA5}, ${KK3}, AKs, AQo+`, n: 54 }] },
  { hero: 'SB', villain: 'BU', scenario: 'vsOpen', call: { text: `99-66, ${AA1KK3}, AQs-ATs, KTs+, QTs+, JTs, T9s, 98s, 87s, 76s, AJo-ATo, KJo+, QJo`, n: 140 }, raise: [{ text: 'A9s, A5s-A2s, K9s, Q9s, J9s, T8s, 97s, 86s, 75s, 65s, KTo, QTo', n: 76 }, { text: `QQ-TT, ${AA5}, ${KK3}, AKs, AQo+`, n: 54 }] },
  { hero: 'BB', villain: 'UTG', scenario: 'vsOpen', call: { text: 'QQ-77, AQs+, KQs, JTs, T9s, AQo+', n: 80 }, raise: [{ text: 'AJs, KQo', n: 16 }, { text: 'KK+', n: 12 }] },
  { hero: 'BB', villain: 'MP', scenario: 'vsOpen', call: { text: 'QQ-66, AJs+, KQs, JTs, T9s, AQo+, KQo', n: 102 }, raise: [{ text: 'KJs, AJo', n: 16 }, { text: 'KK+', n: 12 }] },
  { hero: 'BB', villain: 'CO', scenario: 'vsOpen', call: { text: `${AA1KK3}, 99-55, AQs-A2s, K8s+, Q9s+, J9s+, T8s+, 97s+, 87s, AJo-ATo, KTo+, QJo`, n: 210 }, raise: [{ text: 'K7s-K6s, Q8s, J8s, T7s, 86s, 76s, 65s, A9o, QTo, JTo, AQo', n: 80 }, { text: `QQ-TT, ${AA5}, ${KK3}, AK`, n: 42 }] },
  { hero: 'BB', villain: 'BU', scenario: 'vsOpen', call: { text: `${AA1KK3}, 99-22, AJs-A2s, K2s+, Q2s+, J6s+, T6s+, 96s+, 85s+, 75s+, 64s+, 54s, AJo-A2o, K7o+, Q7o+, J7o+, T8o+, 98o`, n: 592 }, raise: [{ text: 'J5s-J4s, T5s-T4s, 95s-94s, 84s, 74s, 63s, 53s, 43s, K6o, Q6o, T7o, 97o, 87o, 76o', n: 116 }, { text: `${AA5}, ${KK3}, QQ-TT, AQ+`, n: 58 }] },
  { hero: 'BB', villain: 'SB', scenario: 'vsOpen', call: { text: `${AA1KK3}, 99-22, AQs-A2s, K7s+, Q7s+, J7s+, T7s+, 97s+, 86s+, 75s+, 64s+, 54s, AQo-A7o, K8o+, Q8o+, J8o+, T8o+, 98o`, n: 456 }, raise: [{ text: 'K6s-K2s, Q6s-Q2s, A6o-A2o, K7o-K6o, Q7o-Q6o', n: 148 }, { text: `${AA5}, ${KK3}, AK, QQ-TT`, n: 42 }] },
  // ---- facing a 3-bet: opener = hero, 3-bettor = villain
  { hero: 'UTG', villain: 'MP', scenario: 'vs3bet', call: { text: `${AA1KK3}, QQ-JJ, AQs+, KQs`, n: 34 }, raise: [{ text: 'AQo, KQo', n: 24 }, { text: `${AA5}, ${KK3}`, n: 14 }] },
  { hero: 'UTG', villain: 'CO', scenario: 'vs3bet', call: { text: `${AA1KK3}, AdKh, AdKs, AdKc, AhKs, AhKc, AsKc, QQ-TT, AQs+, KQs`, n: 40 }, raise: [{ text: 'AJs, AQo, KQo', n: 28 }, { text: `${AA5}, ${KK3}, AhKd, AsKd, AsKh, AcKd, AcKh, AcKs`, n: 14 }] },
  { hero: 'UTG', villain: 'BU', scenario: 'vs3bet', call: { text: `QQ-TT, ${AA1KK3}, AQs+, KQs, AdKh, AdKs, AdKc, AhKs, AhKc, AsKc`, n: 40 }, raise: [{ text: 'AJs, AQo, KQo', n: 28 }, { text: `${AA5}, ${KK3}, AhKd, AsKd, AsKh, AcKd, AcKh, AcKs`, n: 14 }] },
  { hero: 'UTG', villain: 'SB', scenario: 'vs3bet', call: { text: `${AA1KK3}, QQ-JJ, AQs+, AKo`, n: 36 }, raise: [{ text: 'AQo', n: 12 }, { text: `${AA5}, ${KK3}`, n: 8 }] },
  { hero: 'MP', villain: 'CO', scenario: 'vs3bet', call: { text: `${AA1KK3}, QQ-TT, AQs, KQs`, n: 30 }, raise: [{ text: 'AJs, AQo-AJo, KQo', n: 40 }, { text: `${AA5}, ${KK3}, AK`, n: 24 }] },
  { hero: 'MP', villain: 'BU', scenario: 'vs3bet', call: { text: `${AA1KK3}, QQ-TT, AQs, KQs`, n: 30 }, raise: [{ text: 'AJs, AQo-AJo, KQo', n: 40 }, { text: `${AA5}, ${KK3}, AK`, n: 24 }] },
  { hero: 'MP', villain: 'SB', scenario: 'vs3bet', call: { text: `${AA1KK3}, AhKd, AsKd, AsKh, AcKd, AcKh, AcKs, QQ-TT, AQs+, KQs`, n: 40 }, raise: [{ text: 'AQo, KQo', n: 24 }, { text: `${AA5}, ${KK3}, AdKh, AdKs, AdKc, AhKs, AhKc, AsKc`, n: 14 }] },
  { hero: 'MP', villain: 'BB', scenario: 'vs3bet', call: { text: 'TT+, AQs+, JTs, AKo', n: 54 }, raise: [{ text: 'KQs', n: 4 }] },
  { hero: 'CO', villain: 'BU', scenario: 'vs3bet', call: { text: `${AA1KK3}, QQ, AJs+, KJs+, QJs, JTs, AQo`, n: 50 }, raise: [{ text: 'ATs, KTs, AJo, KJo+', n: 44 }, { text: `${AA5}, ${KK3}, AKo, JJ-TT`, n: 32 }] },
  { hero: 'CO', villain: 'SB', scenario: 'vs3bet', call: { text: `${AA1KK3}, TT-88, ATs+, KTs+, QTs+, JTs, T9s, 98s, AQo-AJo, KQo`, n: 106 }, raise: [{ text: 'A9s, K9s, ATo, KJo, QJo', n: 44 }, { text: `${AA5}, ${KK3}, AKo, QQ-JJ`, n: 32 }] },
  { hero: 'CO', villain: 'BB', scenario: 'vs3bet', call: { text: `QQ, TT-77, ${AA1KK3}, ATs+, KTs+, QTs+, JTs-87s, AQo-AJo, KQo`, n: 122 }, raise: [{ text: 'ATo, KJo, QJo', n: 36 }, { text: `JJ, ${AA5}, ${KK3}, AKo`, n: 26 }] },
  { hero: 'BU', villain: 'SB', scenario: 'vs3bet', call: { text: `TT-77, ${AA5}, ${KK3}, AQs-ATs, A5s-A2s, KTs+, QTs+, J9s+, T8s+, 97s+, 87s, 76s, AQo-AJo, KQo`, n: 148 }, raise: [{ text: 'ATo, KJo-KTo, QJo', n: 48 }, { text: `QQ-JJ, ${AA1KK3}, AKs, AKo`, n: 32 }] },
  { hero: 'BU', villain: 'BB', scenario: 'vs3bet', call: { text: `TT-77, ${AA5}, ${KK3}, AQs-ATs, A5s-A2s, KTs+, QTs+, J9s+, T8s+, 97s+, 87s, 76s, AQo-AJo, KQo`, n: 148 }, raise: [{ text: 'ATo, KJo-KTo, QJo', n: 48 }, { text: `QQ-JJ, ${AA1KK3}, AKs, AKo`, n: 32 }] },
  { hero: 'SB', villain: 'BB', scenario: 'vs3bet', call: { text: `${AA1KK3}, QdQh, QdQs, QdQc, AQs-AJs, KJs+, QJs, JTs, T9s, 98s, AQo, KQo`, n: 63 }, raise: [{ text: 'ATs-A9s, KTs, QTs, AJo, KJo, QJo', n: 52 }, { text: `JJ-TT, ${AA5}, ${KK3}, QhQs, QhQc, QsQc, AKs, AKo`, n: 39 }] },
];

const POS: Record<string, string> = { UTG: 'UTG', MP: 'HJ', CO: 'CO', BU: 'BTN', SB: 'SB', BB: 'BB' };
const OPEN: Record<string, number> = { UTG: 3, MP: 3, CO: 2.5, BU: 2, SB: 3 }; // open sizes from the same lessons
const threeBet = (defender: string, open: number) =>
  defender === 'SB' || defender === 'BB' ? ({ 2: 7.5, 2.5: 9, 3: 11 } as Record<number, number>)[open]! : ({ 2: 6, 2.5: 7, 3: 8 } as Record<number, number>)[open]!;
const fourBet = (opener: string, tb: number) =>
  opener === 'UTG' || opener === 'MP' ? (tb < 9.5 ? 22 : 24) : opener === 'CO' ? (tb < 7.75 ? 17 : 19) : Math.round(tb * 2.3);

export const listCombos = (text: string) => parseRange(text).reduce((t, f, i) => t + f * comboCount(CLASSES[i]!), 0);

/** Whether every list of a spot reproduces the combo count printed by the source. */
export const spotMatchesSource = (s: RefSpot) => [s.call, ...s.raise].every((l) => Math.abs(listCombos(l.text) - l.n) < 1e-6);

export function buildRefCharts(): PfChart[] {
  return REF_SPOTS.filter(spotMatchesSource).map((s) => {
    const openerPS = s.scenario === 'vsOpen' ? s.villain : s.hero;
    const defenderPS = s.scenario === 'vsOpen' ? s.hero : s.villain;
    const openSize = OPEN[openerPS]!;
    const tb = threeBet(defenderPS, openSize);
    const raise = new Array<number>(169).fill(0);
    for (const l of s.raise) parseRange(l.text).forEach((f, i) => (raise[i] = Math.min(1, raise[i]! + f)));
    return {
      id: `ref-cash-6-${s.scenario}-${POS[s.hero]}-${POS[s.villain]}`,
      game: 'cash',
      players: 6, stack: 100, ante: 0, scenario: s.scenario,
      hero: POS[s.hero]!, villain: POS[s.villain]!,
      openSize, ...(s.scenario === 'vs3bet' ? { threeBetSize: tb } : {}),
      actions: [
        { a: s.scenario === 'vsOpen' ? '3bet' : '4bet', size: s.scenario === 'vsOpen' ? tb : fourBet(s.hero, tb), f: toPercent(raise) },
        { a: 'call', f: toPercent(parseRange(s.call.text)) },
      ],
      source: REF_SOURCE, solver: false,
    } satisfies PfChart;
  });
}
