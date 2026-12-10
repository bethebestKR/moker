// Postflop "facing an all-in: call or fold?" quiz.
// Every answer is exact for the stated villain range: hero's all-in equity is computed by enumerating every
// remaining board card (card removal respected) and the decision is graded by EV against pot odds.
// This is NOT a GTO claim; it is the exact EV of calling versus the range shown to the player.
import type { Card } from './cards';
import type { QuizLevel } from './quiz';
import { cardIndex, cardName, evalMasks, HI, P5, STR } from './fasteval';

export type Street = 'flop' | 'turn' | 'river';
/** river bluff-catcher / drawing hand vs shove / made hand vs shove (flop/turn) /
 *  strong-but-beatable river hand on a scary runout / unpaired overcards vs a flop jam /
 *  pair + draw on a turn that completed many of the villain's draws */
export type PostType = 'bluffcatch' | 'draw' | 'made' | 'riverStrong' | 'overcards' | 'comboTurn';

export const POST_TYPE_INFO: Record<PostType, { label: string; desc: string }> = {
  bluffcatch: { label: '리버 블러프 캐치', desc: '리버 올인을 원페어급 핸드로 받을지 결정' },
  draw: { label: '드로우 vs 올인', desc: '플랍·턴에서 드로우로 상대 올인을 받을지 결정' },
  made: { label: '메이드 핸드 vs 올인', desc: '플랍·턴에서 강하지만 넛은 아닌 핸드로 올인을 받을지 결정' },
  riverStrong: { label: '리버 강한 핸드', desc: '무서운 런아웃의 리버에서 투페어·셋·스트레이트·넛 아닌 플러시로 올인을 받을지 결정' },
  overcards: { label: '오버카드 vs 올인', desc: '3벳·4벳 팟이나 체크레이즈 후 플랍 올인을 페어 없는 오버카드로 받을지 결정 (SPR 계산)' },
  comboTurn: { label: '턴 페어+드로우', desc: '상대 드로우가 많이 완성된 턴에서 페어+드로우로 올인을 받을지 결정' },
};

export const STREET_LABEL: Record<Street, string> = { flop: '플랍', turn: '턴', river: '리버' };

/** |equity - needed| bands. Below `hard.min` a spot is too close to matter; above easy.max it is trivial. */
export const POST_LEVEL_INFO: Record<QuizLevel, { label: string; min: number; max: number }> = {
  easy: { label: '쉬움', min: 0.12, max: 0.3 },
  normal: { label: '보통', min: 0.05, max: 0.12 },
  hard: { label: '어려움', min: 0.015, max: 0.05 },
};
export const postLevelOf = (gap: number): QuizLevel | null => {
  const a = Math.abs(gap);
  for (const l of ['hard', 'normal', 'easy'] as QuizLevel[])
    if (a >= POST_LEVEL_INFO[l].min && a < POST_LEVEL_INFO[l].max) return l;
  return null;
};

export interface RangePart {
  label: string; // e.g. '셋 (33, 77)'
  combos: number;
  /** the exact combos of this part (after card removal) */
  hands: [Card, Card][];
}

export interface PostQuiz {
  id: string;
  category: 'post';
  type: PostType;
  level: QuizLevel;
  street: Street;
  heroPos: string;
  villainPos: string;
  hole: Card[];
  board: Card[];
  story: { street: 'preflop' | 'flop' | 'turn' | 'river'; text: string }[];
  /** effective stack at the start of the hand (BB) */
  stack: number;
  /** pot before villain's all-in (BB) */
  pot: number;
  /** villain's all-in amount (BB) = what hero must call */
  bet: number;
  villainRange: RangePart[];
  options: ('fold' | 'call')[];
  equity: number;
  /** bet / (pot + 2*bet) */
  needed: number;
  /** EV(call) - EV(fold) in BB = equity*(pot+2*bet) - bet */
  ev: number;
  best: 'fold' | 'call';
}

export interface PostFilter {
  streets?: Street[];
  types?: PostType[];
  levels?: QuizLevel[];
}

// ------------------------------------------------------------------ preflop ranges

const R = '23456789TJQKA';
/** The 169 starting-hand classes in grid order (same order as pushfold CLASSES). */
const CLASSES: string[] = (() => {
  const r = R.split('').reverse();
  return r.flatMap((hi, i) => r.map((lo, j) => (i === j ? hi + lo : i < j ? hi + lo + 's' : lo + hi + 'o')));
})();
/** Expand '22+, A2s+, KTo-KQo, T9s' into class names. */
function parseRange(spec: string): string[] {
  const out = new Set<string>();
  for (const raw of spec.split(',')) {
    const t = raw.trim();
    if (!t) continue;
    const [a, b] = t.split('-');
    const plus = a!.endsWith('+');
    const s = plus ? a!.slice(0, -1) : a!;
    const hi = R.indexOf(s[0]!), lo = R.indexOf(s[1]!), suf = s.slice(2);
    if (hi === lo) {
      const top = b ? R.indexOf(b[0]!) : plus ? 12 : hi;
      for (let r = hi; r <= top; r++) out.add(R[r]! + R[r]!);
    } else {
      const top = b ? R.indexOf(b[1]!) : plus ? hi - 1 : lo;
      for (let r = lo; r <= top; r++) out.add(R[hi]! + R[r]! + suf);
    }
  }
  for (const c of out) if (!CLASSES.includes(c)) throw new Error(`bad class ${c}`);
  return CLASSES.filter((c) => out.has(c));
}

const RANGES = {
  openHJ: '22+, A2s+, K9s+, Q9s+, J9s+, T9s, 98s, 87s, ATo+, KJo+',
  openCO: '22+, A2s+, K7s+, Q8s+, J8s+, T8s+, 97s+, 86s+, 76s, 65s, A9o+, KTo+, QTo+, JTo',
  openBTN: '22+, A2s+, K2s+, Q5s+, J7s+, T7s+, 96s+, 85s+, 74s+, 64s+, 53s+, A2o+, K8o+, Q9o+, J9o+, T9o, 98o',
  bbDefend: '22-JJ, A2s-AQs, K2s-KQs, Q5s+, J7s+, T7s+, 96s+, 85s+, 74s+, 63s+, 53s+, 43s, A7o-AQo, K9o-KQo, Q9o+, J9o+, T9o, 98o',
  threeBet: '99+, A9s+, KTs+, QTs+, JTs, T9s, 98s, 87s, A5s-A2s, AJo+, KQo',
  call3Bet: '22-QQ, A9s-AQs, KTs+, QTs+, JTs, T9s, 98s, 87s, 76s, AJo-AQo, KQo',
  // blind vs blind: SB raise-or-fold to 3BB (~50%), BB flat vs that (3-bets JJ+, AQs+, AQo+)
  openSB: '22+, A2s+, K2s+, Q2s+, J5s+, T6s+, 96s+, 85s+, 74s+, 63s+, 53s+, 43s, A2o+, K5o+, Q8o+, J8o+, T8o+, 98o, 87o',
  bbVsSB: '22-TT, A2s-AJs, K2s-KQs, Q2s+, J5s+, T6s+, 96s+, 85s+, 74s+, 63s+, 53s+, 43s, A2o-AJo, K7o-KQo, Q8o+, J8o+, T8o+, 98o, 87o',
  // SB 3-bet vs a BTN open (~14%) and BTN's flat (4-bets KK+, AK)
  sb3Bet: '77+, A8s+, A5s-A3s, K9s+, QTs+, JTs, T9s, 98s, 87s, ATo+, KJo+',
  btnCall3Bet: '22-QQ, A2s-AQs, K9s+, Q9s+, J9s+, T8s+, 97s+, 86s+, 75s+, 65s, 54s, ATo-AQo, KJo+, QJo',
  // 4-bet (value + A5s/A4s blockers) and the 3-bettor's flat of a 4-bet (QQ-TT, AK, AQs, AJs, KQs)
  fourBet: 'QQ+, AKs, AKo, A5s-A4s',
  call4Bet: 'TT-QQ, AQs+, AJs, KQs, AKo',
};
type RangeKey = keyof typeof RANGES;

/** Card-int combos of a class. */
function classCombos(cls: string): [number, number][] {
  const a = R.indexOf(cls[0]!), b = R.indexOf(cls[1]!);
  const out: [number, number][] = [];
  if (cls.length === 2) {
    for (let s = 0; s < 4; s++) for (let t = s + 1; t < 4; t++) out.push([a * 4 + s, b * 4 + t]);
  } else if (cls[2] === 's') {
    for (let s = 0; s < 4; s++) out.push([a * 4 + s, b * 4 + s]);
  } else {
    for (let s = 0; s < 4; s++) for (let t = 0; t < 4; t++) if (s !== t) out.push([a * 4 + s, b * 4 + t]);
  }
  return out;
}
const rangeCache = new Map<RangeKey, { cls: string; c: [number, number] }[]>();
function rangeCombos(k: RangeKey) {
  let v = rangeCache.get(k);
  if (!v) {
    v = parseRange(RANGES[k]).flatMap((cls) => classCombos(cls).map((c) => ({ cls, c })));
    rangeCache.set(k, v);
  }
  return v;
}

// ------------------------------------------------------------------ board-aware hand classes

type Made =
  | 'boat' | 'flush' | 'straight' | 'set' | 'trips' | 'twopair' | 'overpair' | 'tptk' | 'tpwk' | 'second' | 'weak' | 'none';
type Cat = Made | 'combo' | 'pairdraw' | 'fd' | 'oesd' | 'missfd' | 'missst' | 'overs';

const CAT_LABEL: Record<Cat, string> = {
  boat: '풀하우스 이상', flush: '플러시', straight: '스트레이트', set: '셋', trips: '트립스', twopair: '투페어',
  overpair: '오버페어', tptk: '탑페어 (좋은 키커)', tpwk: '탑페어 (약한 키커)', second: '미들 페어', weak: '약한 페어',
  none: '노페어', combo: '콤보 드로우 (플러시+스트레이트)', pairdraw: '페어 + 드로우', fd: '플러시 드로우', oesd: '양방 스트레이트 드로우',
  missfd: '놓친 플러시 드로우', missst: '놓친 스트레이트 드로우', overs: '오버카드 두 장 (노페어)',
};
const CAT_ORDER: Cat[] = [
  'boat', 'flush', 'straight', 'set', 'trips', 'twopair', 'overpair', 'tptk', 'tpwk',
  'combo', 'pairdraw', 'fd', 'oesd', 'missfd', 'missst', 'second', 'overs', 'weak', 'none',
];
const VALUE = new Set<Cat>(['boat', 'flush', 'straight', 'set', 'trips', 'twopair', 'overpair', 'tptk', 'tpwk']);

// sd: straight-draw out ranks (2 = open-ended / double gutter); ov: both hole cards above the top board card
interface Info { made: Made; fd: boolean; sd: number; ov: boolean }

function masks(cards: number[]) {
  const m = [0, 0, 0, 0];
  for (const c of cards) m[c & 3]! |= 1 << (c >> 2);
  return m;
}
const score = (m: number[]) => evalMasks(m[0]!, m[1]!, m[2]!, m[3]!);

/** Per-board facts that classify() needs for every combo (cached per board array). */
interface BoardCtx { bm: number[]; bs: number; bcat: number; brm: number; u: number[]; rc: Int8Array; sc: number[] }
const boardCtxCache = new WeakMap<number[], BoardCtx>();
function boardCtx(board: number[]): BoardCtx {
  let x = boardCtxCache.get(board);
  if (!x) {
    const bm = masks(board), bs = score(bm);
    const brm = bm[0]! | bm[1]! | bm[2]! | bm[3]!;
    const u: number[] = []; // distinct board ranks, high to low
    for (let r = 12; r >= 0; r--) if (brm & (1 << r)) u.push(r);
    const rc = new Int8Array(13), sc = [0, 0, 0, 0];
    for (const c of board) { rc[c >> 2]!++; sc[c & 3]!++; }
    x = { bm, bs, bcat: Math.floor(bs / P5), brm, u, rc, sc };
    boardCtxCache.set(board, x);
  }
  return x;
}

function classify(h: [number, number], board: number[]): Info {
  const { bm, bs, bcat, brm, u, rc, sc } = boardCtx(board);
  const all = bm.slice();
  all[h[0] & 3]! |= 1 << (h[0] >> 2);
  all[h[1] & 3]! |= 1 << (h[1] >> 2);
  const s = score(all);
  const cat = Math.floor(s / P5);
  const rm = all[0]! | all[1]! | all[2]! | all[3]!;
  const cnt = (r: number) => rc[r]!;
  const h1 = Math.max(h[0] >> 2, h[1] >> 2), h2 = Math.min(h[0] >> 2, h[1] >> 2);
  let made: Made | null = null;
  const improves = s > bs; // the hole cards matter (not just playing the board)
  if (cat >= 6 && improves) made = 'boat';
  else if (cat === 5 && improves) made = 'flush';
  else if (cat === 4 && improves) made = 'straight';
  else if (cat === 3 && bcat < 3) made = h1 === h2 ? 'set' : 'trips';
  if (!made) {
    if (h1 === h2) {
      made = h1 > u[0]! ? 'overpair' : u.length > 1 && h1 > u[1]! ? 'second' : 'weak';
    } else {
      const m1 = cnt(h1) > 0, m2 = cnt(h2) > 0;
      if (m1 && m2) made = 'twopair';
      else if (m1 || m2) {
        const r = m1 ? h1 : h2, k = m1 ? h2 : h1;
        made = r === u[0] ? (k >= 9 ? 'tptk' : 'tpwk') : r === u[1] ? 'second' : 'weak';
      } else made = 'none';
    }
  }
  let fd = false, sd = 0;
  if (board.length < 5) {
    // a real flush draw: two suited hole cards with two on board, or (3-flush board) only the A or K of the suit
    for (const c of h) {
      const st = c & 3;
      const nh = ((h[0] & 3) === st ? 1 : 0) + ((h[1] & 3) === st ? 1 : 0);
      const nb = sc[st]!;
      if (nh + nb !== 4 || cat >= 5) continue;
      if (nh === 2 || (c >> 2) >= 11) fd = true;
    }
    if (cat < 4)
      for (let r = 0; r < 13; r++) {
        if (rm & (1 << r)) continue;
        if (STR[rm | (1 << r)]! >= 0 && STR[brm | (1 << r)]! < 0) sd++;
      }
  }
  return { made, fd, sd, ov: made === 'none' && h2 > 31 - Math.clz32(brm) };
}

const MISSED = new Set<Made>(['weak', 'none']);
function primary(i: Info, river: boolean, prev?: Info): Cat {
  if (VALUE.has(i.made)) return i.made;
  if (!river) {
    if (i.fd && i.sd >= 1) return 'combo';
    if ((i.fd || i.sd >= 2) && (i.made === 'second' || i.made === 'weak')) return 'pairdraw';
    if (i.fd) return 'fd';
    if (i.sd >= 2) return 'oesd';
    if (i.ov) return 'overs';
  } else if (prev && MISSED.has(i.made)) {
    if (prev.fd) return 'missfd';
    if (prev.sd >= 2) return 'missst';
  }
  return i.made;
}

/** Draw flags of a hand on a 3- or 4-card board (exported for tests). */
export function drawInfo(hole: Card[], board: Card[]): { fd: boolean; sd: number } {
  const i = classify([cardIndex(hole[0]!), cardIndex(hole[1]!)], board.map(cardIndex));
  return { fd: i.fd, sd: i.sd };
}

/** Worth putting chips in with: any pair above the weakest, or a draw (gutshot included). */
const hadSomething = (i: Info) => (i.made !== 'weak' && i.made !== 'none') || i.fd || i.sd >= 1;

// ------------------------------------------------------------------ exact equity

/** Exact all-in equity of `hole` against each combo of `range` (equal weight per combo), ties count half.
 *  Combos that conflict with the hole cards or the board are removed (card removal). */
export function heroEquity(hole: Card[], board: Card[], range: [Card, Card][]): number {
  return equityInts(hole.map(cardIndex) as [number, number], board.map(cardIndex), range.map((c) => [cardIndex(c[0]), cardIndex(c[1])]));
}

function equityInts(hole: [number, number], board: number[], range: [number, number][]): number {
  const dead = new Uint8Array(52);
  for (const c of [...hole, ...board]) dead[c] = 1;
  const vs = range.filter(([a, b]) => a !== b && !dead[a] && !dead[b]);
  if (!vs.length) throw new Error('상대 레인지에 가능한 조합이 없습니다');
  const n = vs.length;
  const va = new Int32Array(n), vb = new Int32Array(n), vm = new Int32Array(n * 4);
  const bm = masks(board);
  for (let i = 0; i < n; i++) {
    const [a, b] = vs[i]!;
    va[i] = a; vb[i] = b;
    for (let s = 0; s < 4; s++) vm[i * 4 + s] = bm[s]!;
    vm[i * 4 + (a & 3)]! |= 1 << (a >> 2);
    vm[i * 4 + (b & 3)]! |= 1 << (b >> 2);
  }
  const hm = masks([...hole, ...board]);
  const deck: number[] = [];
  for (let c = 0; c < 52; c++) if (!dead[c]) deck.push(c);
  let win = 0, tot = 0;
  const add = (m: Int32Array | number[], off: number, x: number, y: number) => {
    // score of masks m[off..off+3] plus cards x, y (-1 = none)
    let s0 = m[off]!, s1 = m[off + 1]!, s2 = m[off + 2]!, s3 = m[off + 3]!;
    if (x >= 0) { const bit = 1 << (x >> 2); switch (x & 3) { case 0: s0 |= bit; break; case 1: s1 |= bit; break; case 2: s2 |= bit; break; default: s3 |= bit; } }
    if (y >= 0) { const bit = 1 << (y >> 2); switch (y & 3) { case 0: s0 |= bit; break; case 1: s1 |= bit; break; case 2: s2 |= bit; break; default: s3 |= bit; } }
    return evalMasks(s0, s1, s2, s3);
  };
  const runout = (x: number, y: number) => {
    const hs = add(hm, 0, x, y);
    for (let i = 0; i < n; i++) {
      const a = va[i]!, b = vb[i]!;
      if (a === x || a === y || b === x || b === y) continue;
      const v = add(vm, i * 4, x, y);
      win += hs > v ? 2 : hs === v ? 1 : 0;
      tot += 2;
    }
  };
  const need = 5 - board.length;
  if (need === 0) runout(-1, -1);
  else if (need === 1) for (const x of deck) runout(x, -1);
  else if (need === 2) for (let i = 0; i < deck.length; i++) for (let j = i + 1; j < deck.length; j++) runout(deck[i]!, deck[j]!);
  else throw new Error('board must have 3..5 cards');
  return win / tot;
}

// ------------------------------------------------------------------ spot templates

const pick = <T,>(arr: readonly T[], rand: () => number): T => arr[Math.floor(rand() * arr.length)]!;
const half = (x: number) => Math.max(1, Math.round(x * 2) / 2);
const fmt = (x: number) => `${Number.isInteger(x) ? x : x.toFixed(1)}BB`;
type Line = PostQuiz['story'][number];

interface Built {
  heroPos: string;
  villainPos: string;
  heroRange: RangeKey;
  villainRange: RangeKey;
  pre: string; // preflop text (stack prefix added later)
  lines: Line[]; // postflop lines before the shove street
  shovePrefix: string; // e.g. '내가 체크, BTN' or 'BB'
  prePot: number;
  checked: Street[]; // earlier streets that were checked through
  pot: number;
  inv: number; // chips each player has put in before the shove street
  /** villain's jam rule when it differs from the street default (4-bet pots) */
  jam?: JamRule;
  /** extra note for the pot in the jam line (jam over a raise: pot includes villain's call of the raise) */
  potNote?: string;
}

const OPEN_OF: Record<string, RangeKey> = { HJ: 'openHJ', CO: 'openCO', BTN: 'openBTN' };
const STREETS: Street[] = ['flop', 'turn', 'river'];

/** Villain bets each street before `street`, hero calls (hero OOP checks first unless `heroIP`); [0, 0] = checked through. */
function barrels(st: Built, upto: Street, villain: string, heroIP: boolean, sizes: [number, number][], rand: () => number) {
  const n = STREETS.indexOf(upto);
  for (let k = 0; k < n; k++) {
    const [lo, hi] = sizes[k] ?? [0.5, 0.75];
    if (lo === 0) {
      st.lines.push({ street: STREETS[k]!, text: heroIP ? `${villain} 체크, 나도 체크` : `내가 체크, ${villain} 체크` });
      st.checked.push(STREETS[k]!);
      continue;
    }
    const b = half(st.pot * (lo + rand() * (hi - lo)));
    st.lines.push({
      street: STREETS[k]!,
      text: heroIP ? `${villain} ${fmt(b)} 벳, 내가 콜 (팟 ${fmt(st.pot + 2 * b)})` : `내가 체크, ${villain} ${fmt(b)} 벳, 내가 콜 (팟 ${fmt(st.pot + 2 * b)})`,
    });
    st.pot += 2 * b;
    st.inv += b;
  }
}

/** Hero bets each street before `street`, villain calls (hero acts first); [0, 0] = checked through. */
function heroBets(st: Built, upto: Street, villain: string, sizes: [number, number][], rand: () => number) {
  const n = STREETS.indexOf(upto);
  for (let k = 0; k < n; k++) {
    const [lo, hi] = sizes[k] ?? [0.5, 0.75];
    if (lo === 0) {
      st.lines.push({ street: STREETS[k]!, text: `내가 체크, ${villain} 체크` });
      st.checked.push(STREETS[k]!);
      continue;
    }
    const b = half(st.pot * (lo + rand() * (hi - lo)));
    st.lines.push({ street: STREETS[k]!, text: `내가 ${fmt(b)} 벳, ${villain} 콜 (팟 ${fmt(st.pot + 2 * b)})` });
    st.pot += 2 * b;
    st.inv += b;
  }
}

/** Flop: someone bets `c`, the other raises to `r`, the bettor calls (pot grows by 2r). */
function flopRaise(st: Built, text: (c: string, r: string, pot: string) => string, rand: () => number) {
  const c = half(st.pot * (0.33 + rand() * 0.17));
  const r = half(c * (3 + rand() * 0.6));
  st.lines.push({ street: 'flop', text: text(fmt(c), fmt(r), fmt(st.pot + 2 * r)) });
  st.pot += 2 * r;
  st.inv += r;
}

type Kind = 'bbDefend' | 'cr' | 'threeBetOOP' | 'threeBetIP' | 'sbOpen' | 'bbVsSb' | 'btn3' | 'sb3' | 'fourBet' | 'bbXR';
/** Streets on which each line can end in a jam that is 0.5x..2x pot with 35..100BB stacks. */
const KIND_STREETS: Record<Kind, Street[]> = {
  bbDefend: ['river'],
  cr: ['turn', 'river'],
  threeBetOOP: ['flop', 'turn', 'river'],
  threeBetIP: ['flop', 'turn'],
  sbOpen: ['turn', 'river'],
  bbVsSb: ['turn', 'river'],
  btn3: ['flop', 'turn', 'river'],
  sb3: ['turn', 'river'],
  fourBet: ['flop'],
  bbXR: ['flop'],
};
const KINDS = Object.keys(KIND_STREETS) as Kind[];

/** The 4-bettor's flop jam at SPR ~1.5-2: nearly the whole (narrow) range, A5s/A4s air only sometimes. */
const JAM_4BET: JamRule = {
  always: ['boat', 'flush', 'straight', 'set', 'trips', 'twopair', 'overpair', 'tptk', 'tpwk', 'combo', 'pairdraw', 'fd', 'oesd', 'second', 'overs'],
  maybe: [['weak', 0.6], ['none', 0.35]],
};

function buildTemplate(street: Street, rand: () => number): Built {
  const kind = pick(KINDS.filter((k) => KIND_STREETS[k].includes(street)), rand);
  if (kind === 'bbDefend') {
    // villain opens, hero defends the BB; villain barrels flop and turn and jams the river
    const v = pick(['HJ', 'CO', 'BTN'], rand);
    const st: Built = {
      heroPos: 'BB', villainPos: v, heroRange: 'bbDefend', villainRange: OPEN_OF[v]!,
      pre: `${v} 2.5BB 오픈, 내가 BB에서 콜`, lines: [], shovePrefix: `내가 체크, ${v}`, prePot: 5.5, checked: [], pot: 5.5, inv: 2.5,
    };
    barrels(st, street, v, false, [[0.33, 0.6], [0.5, 0.75]], rand);
    return st;
  }
  if (kind === 'cr') {
    // hero opens IP, BB check-raises the flop c-bet, then jams the turn (or the river after a checked turn)
    const h = pick(['CO', 'BTN'], rand);
    const st: Built = {
      heroPos: h, villainPos: 'BB', heroRange: OPEN_OF[h]!, villainRange: 'bbDefend',
      pre: `내가 ${h}에서 2.5BB 오픈, BB 콜`, lines: [], shovePrefix: 'BB', prePot: 5.5, checked: [], pot: 5.5, inv: 2.5,
    };
    flopRaise(st, (c, r, pot) => `BB 체크, 내가 ${c} 벳, BB ${r}로 체크레이즈, 내가 콜 (팟 ${pot})`, rand);
    if (street === 'river') {
      st.lines.push({ street: 'turn', text: 'BB 체크, 나도 체크' });
      st.checked.push('turn');
    }
    return st;
  }
  if (kind === 'bbXR') {
    // villain opens, hero defends the BB and check-raises the flop c-bet; villain jams over the raise
    const v = pick(['HJ', 'CO', 'BTN'], rand);
    const st: Built = {
      heroPos: 'BB', villainPos: v, heroRange: 'bbDefend', villainRange: OPEN_OF[v]!,
      pre: `${v} 2.5BB 오픈, 내가 BB에서 콜`, lines: [], shovePrefix: '', prePot: 5.5, checked: [], pot: 5.5, inv: 2.5,
    };
    const c = half(5.5 * (0.33 + rand() * 0.17));
    const r = half(c * (3 + rand() * 0.6));
    st.shovePrefix = `내가 체크, ${v} ${fmt(c)} 벳, 내가 ${fmt(r)}로 체크레이즈, ${v}`;
    st.potNote = `내가 더 낼 금액 기준, 팟은 ${v}의 ${fmt(r)} 콜분 포함`;
    st.pot += 2 * r;
    st.inv += r;
    return st;
  }
  if (kind === 'sbOpen') {
    // blind vs blind, hero is the SB opener (OOP): BB raises the flop c-bet and jams the turn,
    // or calls the c-bet, bets the turn and jams the river
    const st: Built = {
      heroPos: 'SB', villainPos: 'BB', heroRange: 'openSB', villainRange: 'bbVsSB',
      pre: '모두 폴드, 내가 SB에서 3BB 오픈, BB 콜', lines: [], shovePrefix: '내가 체크, BB', prePot: 6, checked: [], pot: 6, inv: 3,
    };
    if (street === 'turn') flopRaise(st, (c, r, pot) => `내가 ${c} 벳, BB ${r}로 레이즈, 내가 콜 (팟 ${pot})`, rand);
    else {
      heroBets(st, 'turn', 'BB', [[0.33, 0.5]], rand);
      const t = half(st.pot * (0.5 + rand() * 0.25));
      st.lines.push({ street: 'turn', text: `내가 체크, BB ${fmt(t)} 벳, 내가 콜 (팟 ${fmt(st.pot + 2 * t)})` });
      st.pot += 2 * t;
      st.inv += t;
    }
    return st;
  }
  if (kind === 'bbVsSb') {
    // blind vs blind, hero defends the BB (IP): SB barrels and jams the river, or calls a flop raise and jams the turn
    const st: Built = {
      heroPos: 'BB', villainPos: 'SB', heroRange: 'bbVsSB', villainRange: 'openSB',
      pre: '모두 폴드, SB 3BB 오픈, 내가 BB에서 콜', lines: [], shovePrefix: 'SB', prePot: 6, checked: [], pot: 6, inv: 3,
    };
    if (street === 'turn') flopRaise(st, (c, r, pot) => `SB ${c} 벳, 내가 ${r}로 레이즈, SB 콜 (팟 ${pot})`, rand);
    else barrels(st, street, 'SB', true, [[0.33, 0.6], [0.5, 0.75]], rand);
    return st;
  }
  if (kind === 'btn3' || kind === 'sb3') {
    // BTN opens, SB 3-bets, BB folds, BTN calls. btn3: hero is the BTN (IP), SB leads/jams.
    // sb3: hero is the SB 3-bettor, c-bets the flop, then checks and the BTN jams.
    const x = pick([10, 10.5, 11, 12], rand);
    const heroBtn = kind === 'btn3';
    const st: Built = heroBtn
      ? { heroPos: 'BTN', villainPos: 'SB', heroRange: 'btnCall3Bet', villainRange: 'sb3Bet',
          pre: `내가 BTN에서 2.5BB 오픈, SB ${fmt(x)}로 3벳, BB 폴드, 내가 콜`, lines: [], shovePrefix: 'SB', prePot: 2 * x + 1, checked: [], pot: 2 * x + 1, inv: x }
      : { heroPos: 'SB', villainPos: 'BTN', heroRange: 'sb3Bet', villainRange: 'btnCall3Bet',
          pre: `BTN 2.5BB 오픈, 내가 SB에서 ${fmt(x)}로 3벳, BB 폴드, BTN 콜`, lines: [], shovePrefix: '내가 체크, BTN', prePot: 2 * x + 1, checked: [], pot: 2 * x + 1, inv: x };
    const sizes: [number, number][] = [[0.25, 0.4], [0, 0]]; // small c-bet, turn checked through before a river jam
    if (heroBtn) barrels(st, street, 'SB', true, sizes, rand);
    else heroBets(st, street, 'BTN', sizes, rand);
    return st;
  }
  if (kind === 'fourBet') {
    // 4-bet pot, SPR ~1-2: either hero 3-bets IP and flats the 4-bet (villain jams the flop),
    // or hero opens, 4-bets and checks the flop (villain jams)
    const [early, late] = pick([['HJ', 'CO'], ['HJ', 'BTN'], ['CO', 'BTN']] as [string, string][], rand);
    const x = pick([7.5, 8, 8.5, 9], rand);
    const y = pick([20, 21, 22, 23, 24], rand);
    const base = { lines: [], prePot: 2 * y + 1.5, checked: [], pot: 2 * y + 1.5, inv: y };
    if (rand() < 0.5)
      return { ...base, heroPos: late, villainPos: early, heroRange: 'call4Bet', villainRange: 'fourBet', jam: JAM_4BET,
        pre: `${early} 2.5BB 오픈, 내가 ${late}에서 ${fmt(x)}로 3벳, ${early} ${fmt(y)}로 4벳, 블라인드 폴드, 내가 콜`, shovePrefix: early };
    return { ...base, heroPos: early, villainPos: late, heroRange: 'fourBet', villainRange: 'call4Bet',
      pre: `내가 ${early}에서 2.5BB 오픈, ${late} ${fmt(x)}로 3벳, 블라인드 폴드, 내가 ${fmt(y)}로 4벳, ${late} 콜`, shovePrefix: `내가 체크, ${late}` };
  }
  const pairs: [string, string][] = [['HJ', 'CO'], ['HJ', 'BTN'], ['CO', 'BTN']];
  const [early, late] = pick(pairs, rand);
  const x = pick([7.5, 8, 8.5, 9], rand);
  if (kind === 'threeBetOOP') {
    // hero opens, villain 3-bets in position, hero calls; villain keeps betting and jams
    const st: Built = {
      heroPos: early, villainPos: late, heroRange: 'call3Bet', villainRange: 'threeBet',
      pre: `내가 ${early}에서 2.5BB 오픈, ${late} ${fmt(x)}로 3벳, 블라인드 폴드, 내가 콜`, lines: [],
      shovePrefix: `내가 체크, ${late}`, prePot: 2 * x + 1.5, checked: [], pot: 2 * x + 1.5, inv: x,
    };
    barrels(st, street, late, false, [[0.33, 0.5], [0.5, 0.75]], rand);
    return st;
  }
  // threeBetIP: villain opens, hero 3-bets in position, villain calls and leads all-in (flop) or calls a c-bet then jams the turn
  const st: Built = {
    heroPos: late, villainPos: early, heroRange: 'threeBet', villainRange: 'call3Bet',
    pre: `${early} 2.5BB 오픈, 내가 ${late}에서 ${fmt(x)}로 3벳, 블라인드 폴드, ${early} 콜`, lines: [],
    shovePrefix: early, prePot: 2 * x + 1.5, checked: [], pot: 2 * x + 1.5, inv: x,
  };
  if (street === 'turn') {
    const b = half(st.pot * (0.33 + rand() * 0.2));
    st.lines.push({ street: 'flop', text: `${early} 체크, 내가 ${fmt(b)} 벳, ${early} 콜 (팟 ${fmt(st.pot + 2 * b)})` });
    st.pot += 2 * b;
    st.inv += b;
  }
  return st;
}

// ------------------------------------------------------------------ villain range per street

/** Categories in the villain's jamming range: always + optional ones (with inclusion probability). */
interface JamRule { always: Cat[]; maybe: [Cat, number][] }
const JAM: Record<Street, JamRule> = {
  flop: { always: ['boat', 'flush', 'straight', 'set', 'trips', 'twopair', 'overpair', 'combo'], maybe: [['tptk', 0.6], ['pairdraw', 0.5], ['fd', 0.85], ['oesd', 0.6]] },
  turn: { always: ['boat', 'flush', 'straight', 'set', 'twopair', 'combo'], maybe: [['trips', 0.7], ['overpair', 0.5], ['tptk', 0.25], ['pairdraw', 0.4], ['fd', 0.8], ['oesd', 0.6]] },
  river: { always: ['boat', 'flush', 'straight', 'set', 'twopair', 'missfd'], maybe: [['trips', 0.7], ['overpair', 0.35], ['tptk', 0.2], ['missst', 0.8]] },
};
const HERO_CATS: Record<PostType, Partial<Record<Street, Cat[]>>> = {
  bluffcatch: { river: ['overpair', 'tptk', 'tpwk', 'second'] },
  draw: { flop: ['combo', 'pairdraw', 'fd', 'oesd'], turn: ['combo', 'pairdraw', 'fd', 'oesd'] },
  made: { flop: ['overpair', 'tptk', 'tpwk', 'twopair'], turn: ['overpair', 'tptk', 'twopair', 'set', 'trips', 'straight'] },
  riverStrong: { river: ['twopair', 'set', 'straight', 'flush'] },
  overcards: { flop: ['overs'] },
  // a pair plus a flush draw or open-ended straight draw (top pair + draw counts too)
  comboTurn: { turn: ['tptk', 'tpwk', 'pairdraw'] },
};
export const TYPE_STREETS: Record<PostType, Street[]> = {
  bluffcatch: ['river'], draw: ['flop', 'turn'], made: ['flop', 'turn'], riverStrong: ['river'], overcards: ['flop'], comboTurn: ['turn'],
};
const BOARD_N: Record<Street, number> = { flop: 3, turn: 4, river: 5 };
const MIN_RANGE = 12;

/** riverStrong: at least this many value combos beat hero and at least this many value combos lose to hero. */
export const STRONG_MIN = { beats: 3, loses: 3 };
/** comboTurn: villain flush/straight combos that were draws on the flop, at least max(n, share x value). */
/** 4-bet pot: the jamming range is at least this share of the 4-bettor's live range. */
export const FOURBET_JAM_MIN = 0.5;
export const COMPLETED_MIN = { n: 4, share: 0.25 };

// ------------------------------------------------------------------ board texture

const maxSuit = (cs: number[]) => {
  const n = [0, 0, 0, 0];
  for (const c of cs) n[c & 3]!++;
  return Math.max(n[0]!, n[1]!, n[2]!, n[3]!);
};
const isPaired = (cs: number[]) => new Set(cs.map((c) => c >> 2)).size < cs.length;
/** Fewest hole cards that make a straight on this board (1, 2, or 3 = impossible). */
function straightNeed(cs: number[]): number {
  let m = 0;
  for (const c of cs) m |= 1 << (c >> 2);
  for (let r = 0; r < 13; r++) if (STR[m | (1 << r)]! >= 0) return 1;
  for (let r = 0; r < 13; r++) for (let q = r + 1; q < 13; q++) if (STR[m | (1 << r) | (1 << q)]! >= 0) return 2;
  return 3;
}
/** The turn or river changed the board: a flush or straight got possible (or one card away), or the board paired. */
export function scaryRunout(board: Card[]): boolean {
  return scaryInts(board.map(cardIndex));
}
function scaryInts(board: number[]): boolean {
  const flop = board.slice(0, 3);
  return (maxSuit(board) >= 3 && maxSuit(flop) < 3) || (isPaired(board) && !isPaired(flop)) || straightNeed(board) < straightNeed(flop);
}
/** The turn completed draws: it brought a third card of a suit or made a straight possible with fewer hole cards. */
export function completingTurn(board: Card[]): boolean {
  return completingInts(board.map(cardIndex));
}
function completingInts(board: number[]): boolean {
  const flop = board.slice(0, 3);
  return (maxSuit(board) >= 3 && maxSuit(flop) < 3) || straightNeed(board) < straightNeed(flop);
}
const BOARD_OK: Partial<Record<PostType, (board: number[]) => boolean>> = {
  riverStrong: scaryInts,
  comboTurn: completingInts,
};

interface Spot {
  type: PostType;
  street: Street;
  tpl: Built;
  hole: [number, number];
  board: number[];
  parts: { cat: Cat; hands: { cls: string; c: [number, number] }[] }[];
  equity: number;
  share: number; // bluff/draw combos / all combos
}

function shuffled<T>(arr: T[], rand: () => number): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const k = Math.floor(rand() * (i + 1));
    [a[i], a[k]] = [a[k]!, a[i]!];
  }
  return a;
}

function buildSpot(type: PostType, street: Street, rand: () => number): Spot | null {
  const tpl = buildTemplate(street, rand);
  // board
  const deck = Array.from({ length: 52 }, (_, i) => i);
  for (let i = 51; i > 0; i--) {
    const k = Math.floor(rand() * (i + 1));
    [deck[i], deck[k]] = [deck[k]!, deck[i]!];
  }
  const board = deck.slice(0, BOARD_N[street]);
  if (BOARD_OK[type] && !BOARD_OK[type]!(board)) return null;
  const used = new Uint8Array(52);
  for (const c of board) used[c] = 1;
  const river = street === 'river';
  const prevBoard = board.slice(0, 4);
  const catOf = (c: [number, number]) => primary(classify(c, board), river, river ? classify(c, prevBoard) : undefined);
  // both players put money in on every earlier street that was not checked through: they must have had something then
  const earlier = STREETS.slice(0, STREETS.indexOf(street)).filter((s) => !tpl.checked.includes(s)).map((s) => board.slice(0, BOARD_N[s]));
  const continued = (c: [number, number]) => earlier.every((b) => hadSomething(classify(c, b)));
  const strength = (c: [number, number]) => score(masks([c[0], c[1], ...board]));

  // villain: jamming range on this board, classified once (hero's card removal is applied per hero hand below)
  const rule = tpl.jam ?? JAM[street];
  const inRange = new Set<Cat>(rule.always);
  for (const [c, p] of rule.maybe) if (rand() < p) inRange.add(c);
  const liveV: [number, number][] = [];
  const cand: { cat: Cat; h: { cls: string; c: [number, number] } }[] = [];
  for (const h of rangeCombos(tpl.villainRange)) {
    if (used[h.c[0]] || used[h.c[1]] || !continued(h.c)) continue;
    liveV.push(h.c);
    const k = catOf(h.c);
    if (inRange.has(k)) cand.push({ cat: k, h });
  }
  // cheap upper bound before looking at hero hands: card removal only lowers these counts
  if (cand.filter((x) => VALUE.has(x.cat)).length < 3 || cand.filter((x) => !VALUE.has(x.cat)).length < 3) return null;

  // hero: a hand from the hero's preflop range that is the requested kind of hand on this board
  const want = HERO_CATS[type][street]!;
  const byCat = new Map<Cat, [number, number][]>();
  for (const { c } of rangeCombos(tpl.heroRange)) {
    if (used[c[0]] || used[c[1]] || !continued(c)) continue;
    if ((type === 'draw' || type === 'comboTurn') && c[0] >> 2 === c[1] >> 2) continue; // a pocket pair is not a drawing hand
    const k = catOf(c);
    if (!want.includes(k)) continue;
    if (type === 'comboTurn') {
      const i = classify(c, board); // the pair must come with a real draw
      if (!(i.fd || i.sd >= 2)) continue;
    }
    byCat.set(k, [...(byCat.get(k) ?? []), c]);
  }
  if (!byCat.size) return null;
  const cats = [...byCat.keys()];

  // a few hero hands on the same board (the villain classification above is reused)
  for (let tries = 0; tries < 3; tries++) {
    const hole = pick(byCat.get(pick(cats, rand))!, rand);
    const free = (c: [number, number]) => c[0] !== hole[0] && c[0] !== hole[1] && c[1] !== hole[0] && c[1] !== hole[1];
    const groups = new Map<Cat, { cls: string; c: [number, number] }[]>();
    for (const x of cand) if (free(x.h.c)) groups.set(x.cat, [...(groups.get(x.cat) ?? []), x.h]);
    let parts = CAT_ORDER.filter((k) => groups.has(k)).map((cat) => ({ cat, hands: groups.get(cat)! }));
    const count = (ps: typeof parts, v: boolean) => ps.filter((p) => VALUE.has(p.cat) === v).reduce((a, p) => a + p.hands.length, 0);
    let value = count(parts, true), other = count(parts, false);
    if (value < 3 || other < 3) continue;

    // keep the bluff/draw share plausible
    const keep = (v: boolean, n: number, strongest: boolean) => {
      // keep n combos of the value (v) or non-value side; whole categories stay in CAT_ORDER
      const side = parts.filter((p) => VALUE.has(p.cat) === v).flatMap((p) => p.hands.map((h) => ({ cat: p.cat, h })));
      // riverStrong value is thinned at random (mixed jam frequencies), so the thinner value hero beats stays in
      const order = river && !(v && type === 'riverStrong')
        ? side.map((x) => ({ ...x, s: strength(x.h.c) })).sort((a, b) => (strongest ? b.s - a.s : a.s - b.s))
        : shuffled(side, rand).sort((a, b) => CAT_ORDER.indexOf(a.cat) - CAT_ORDER.indexOf(b.cat));
      const kept = new Set(order.slice(0, n).map((x) => x.h));
      parts = parts
        .map((p) => (VALUE.has(p.cat) === v ? { cat: p.cat, hands: p.hands.filter((h) => kept.has(h)) } : p))
        .filter((p) => p.hands.length);
    };
    if (river) {
      // balanced bluff share for a jam of b into p is b/(p+2b) (0.25..0.4 here); aim at 0.5x..1.6x of a balanced share
      const target = (0.25 + rand() * 0.15) * Math.exp(Math.log(0.5) + rand() * Math.log(1.6 / 0.5));
      if (other / (value + other) > target) keep(false, Math.round((target * value) / (1 - target)), false); // bluffs with the least showdown value
      else keep(true, Math.round((other * (1 - target)) / target), true); // only the strongest value hands (riverStrong: a random part)
    } else {
      // semi-bluffs at most 0.6x..1.5x the value combos; the strongest draws stay
      const cap = Math.floor(value * (0.6 + rand() * (MAX_DRAW_RATIO - 0.6)));
      if (other > cap) keep(false, cap, true);
    }
    value = count(parts, true);
    other = count(parts, false);
    if (value < 3 || other < 3 || value + other < MIN_RANGE) continue;
    // 4-bet pot at SPR ~1.5-2: the 4-bettor jams most of the range, not a hand-picked slice
    if (tpl.jam && value + other < FOURBET_JAM_MIN * liveV.filter(free).length) continue;
    const valueHands = parts.filter((p) => VALUE.has(p.cat)).flatMap((p) => p.hands);
    if (type === 'riverStrong') {
      // strong but beatable: some of the value beats hero, some of it is worse than hero
      const hs = strength(hole);
      const beats = valueHands.filter((h) => strength(h.c) > hs).length;
      const loses = valueHands.filter((h) => strength(h.c) < hs).length;
      if (beats < STRONG_MIN.beats || loses < STRONG_MIN.loses) continue;
    }
    if (type === 'comboTurn') {
      // many of the villain's flop draws got there on the turn
      const flop = board.slice(0, 3); // one array, so classify() reuses its board context
      const done = parts
        .filter((p) => p.cat === 'flush' || p.cat === 'straight')
        .reduce((n, p) => n + p.hands.filter((h) => { const i = classify(h.c, flop); return i.fd || i.sd >= 1; }).length, 0);
      if (done < Math.max(COMPLETED_MIN.n, COMPLETED_MIN.share * value)) continue;
    }
    const equity = equityInts(hole, board, parts.flatMap((p) => p.hands.map((h) => h.c)));
    return { type, street, tpl, hole, board, parts, equity, share: other / (value + other) };
  }
  return null;
}

// ------------------------------------------------------------------ generator

/** River bluff share bounds relative to the balanced share bet/(pot+2*bet). */
export const BLUFF_SHARE = { min: 0.5, max: 1.6 };
/** Flop/turn: semi-bluff combos at most this many times the value combos. */
export const MAX_DRAW_RATIO = 1.5;

const SMIN: Record<Street, number> = { flop: 35, turn: 35, river: 40 };
const SMAX = 100;

/** Pick an integer effective stack so that the jam lands the spot in the wanted level/side, or null. */
function chooseStack(pot: number, inv: number, equity: number, level: QuizLevel, side: 'call' | 'fold' | null, street: Street, share: number, rand: () => number) {
  const { min, max } = POST_LEVEL_INFO[level];
  const ok: number[] = [];
  for (let S = SMIN[street]; S <= SMAX; S++) {
    const bet = S - inv;
    if (bet < 0.5 * pot || bet > 2 * pot) continue;
    const needed = bet / (pot + 2 * bet);
    // river: the stated bluff share must be within 0.5x..1.6x of the balanced share for this jam size
    if (street === 'river' && (share < BLUFF_SHARE.min * needed || share > BLUFF_SHARE.max * needed)) continue;
    const gap = equity - needed;
    const a = Math.abs(gap);
    if (a < min || a >= max) continue;
    if (side && (gap > 0 ? 'call' : 'fold') !== side) continue;
    ok.push(S);
  }
  return ok.length ? pick(ok, rand) : null;
}

function classLabel(hands: { cls: string }[]): string {
  const cls = [...new Set(hands.map((h) => h.cls))];
  const shown = cls.slice(0, 6).join(', ');
  return cls.length > 6 ? `${shown} 외 ${cls.length - 6}` : shown;
}

export function generatePostflopQuiz(rand: () => number = Math.random, filter: PostFilter = {}): PostQuiz {
  const streets = filter.streets?.length ? filter.streets : STREETS;
  const types: PostType[] = filter.types?.length ? filter.types : (Object.keys(TYPE_STREETS) as PostType[]);
  const levels: QuizLevel[] = filter.levels?.length ? filter.levels : ['easy', 'normal', 'hard'];
  const combos = types.flatMap((t) => TYPE_STREETS[t].filter((s) => streets.includes(s)).map((s) => [t, s] as const));
  if (!combos.length) throw new Error('선택한 스트리트와 유형 조합으로는 문제를 만들 수 없습니다 (블러프 캐치·리버 강한 핸드는 리버, 드로우·메이드 핸드는 플랍·턴, 오버카드는 플랍, 턴 페어+드로우는 턴)');
  let level = pick(levels, rand);
  const side: 'call' | 'fold' = rand() < 0.5 ? 'call' : 'fold';
  const [type0] = pick(combos, rand);
  for (let attempt = 0; attempt < 600; attempt++) {
    if (attempt > 0 && attempt % 60 === 0) level = pick(levels, rand);
    // pick the type first (equal weight) so streets with two types do not crowd out river bluff-catchers
    const type = attempt < 300 ? type0 : pick(combos, rand)[0];
    const street = pick(combos.filter(([t]) => t === type), rand)[1];
    const spot = buildSpot(type, street, rand);
    if (!spot) continue;
    const { tpl } = spot;
    const S = chooseStack(tpl.pot, tpl.inv, spot.equity, level, attempt < 400 ? side : null, street, spot.share, rand);
    if (S === null) continue;
    const bet = S - tpl.inv;
    const pot = tpl.pot;
    const needed = bet / (pot + 2 * bet);
    const ev = spot.equity * (pot + 2 * bet) - bet;
    const hole = spot.hole.map(cardName);
    const board = spot.board.map(cardName);
    const story: Line[] = [
      { street: 'preflop', text: `유효 스택 ${fmt(S)}. ${tpl.pre} (팟 ${fmt(tpl.prePot)})` },
      ...tpl.lines,
      { street, text: `${tpl.shovePrefix} 올인 ${fmt(bet)} (팟 ${fmt(pot)}${tpl.potNote ? `, ${tpl.potNote}` : ''})` },
    ];
    return {
      id: `post-${street}-${hole.join('')}-${board.join('')}-${S}`,
      category: 'post',
      type, level: postLevelOf(spot.equity - needed)!, street,
      heroPos: tpl.heroPos, villainPos: tpl.villainPos,
      hole, board, story, stack: S, pot, bet,
      villainRange: spot.parts.map((p) => ({
        label: `${CAT_LABEL[p.cat]} (${classLabel(p.hands)})`,
        combos: p.hands.length,
        hands: p.hands.map((h) => [cardName(h.c[0]), cardName(h.c[1])] as [Card, Card]),
      })),
      options: ['fold', 'call'],
      equity: spot.equity, needed, ev,
      best: ev > 0 ? 'call' : 'fold',
    };
  }
  throw new Error('조건에 맞는 문제를 찾지 못했습니다. 조건을 넓혀 주세요');
}
