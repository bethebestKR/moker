// Push/fold quiz: realistic short-stack spots with hands near the decision boundary.
// Every answer comes from the solved charts (never hand-written), so it is always consistent with GTO.
import type { Card } from './cards';
import {
  CLASSES, CLOSE_BB, comboCount, evCall, evShove, positionNames, posts, rangePct, spotKey,
  type Equity, type PushFoldData, type Spot,
} from './pushfold';

export type QuizAction = 'fold' | 'shove' | 'call';
export type QuizType = 'hu' | 'openUTG' | 'openMid' | 'openLate' | 'openSB' | 'callBvB' | 'callBB' | 'callOther';
export type TableSize = 'hu' | 'six' | 'eight' | 'nine' | 'other';
export type QuizLevel = 'easy' | 'normal' | 'hard';
export type StackBand = 'short' | 'mid' | 'deep';

export const TYPE_INFO: Record<QuizType, { label: string; desc: string }> = {
  openUTG: { label: 'UTG 올인', desc: '첫 번째 자리(UTG)에서 올인 또는 폴드' },
  openMid: { label: '중간 자리 올인', desc: 'UTG+1~HJ에서 앞사람 모두 폴드 후 올인 또는 폴드' },
  openLate: { label: 'CO·BTN 올인', desc: 'CO·BTN에서 앞사람 모두 폴드 후 올인 또는 폴드' },
  openSB: { label: 'SB 올인 (BvB)', desc: '모두 폴드, SB에서 BB 상대로 올인 또는 폴드' },
  callBvB: { label: 'BB vs SB 올인', desc: '블라인드 배틀: SB의 올인을 BB에서 콜 또는 폴드' },
  callBB: { label: 'BB 방어', desc: '다른 자리의 올인을 BB에서 콜 또는 폴드' },
  callOther: { label: '올인 받기', desc: 'BB가 아닌 자리에서 올인을 받고 콜 또는 폴드' },
  hu: { label: '헤즈업', desc: '1:1 상황의 SB 올인 / BB 콜' },
};
export const SIZE_INFO: Record<TableSize, { label: string; players: number[] }> = {
  hu: { label: '헤즈업', players: [2] },
  six: { label: '6링', players: [6] },
  eight: { label: '8링', players: [8] },
  nine: { label: '9링', players: [9] },
  other: { label: '기타 (3~5·7명)', players: [3, 4, 5, 7] },
};
export const LEVEL_INFO: Record<QuizLevel, { label: string; min: number; max: number }> = {
  easy: { label: '쉬움', min: 0.4, max: Infinity },
  normal: { label: '보통', min: 0.15, max: 0.4 },
  hard: { label: '어려움', min: CLOSE_BB, max: 0.15 },
};
export const STACK_INFO: Record<StackBand, { label: string; min: number; max: number }> = {
  short: { label: '짧음 4~8BB', min: 4, max: 8 },
  mid: { label: '중간 9~14BB', min: 9, max: 14 },
  deep: { label: '김 15~20BB', min: 15, max: 20 },
};
export const levelOf = (ev: number): QuizLevel => {
  const a = Math.abs(ev);
  return a < LEVEL_INFO.normal.min ? 'hard' : a < LEVEL_INFO.easy.min ? 'normal' : 'easy';
};

export interface QuizSeat {
  pos: string;
  stack: number; // bb, before posting
  posted: number; // blind + ante already in front of the player (bb)
  state: 'folded' | 'waiting' | 'shove' | 'hero';
}

export interface Quiz {
  id: string;
  type: QuizType;
  level: QuizLevel;
  spot: Spot;
  ante: number; // per-player ante in bb
  kind: 'open' | 'vsShove';
  heroIdx: number;
  shoverIdx?: number;
  seats: QuizSeat[]; // preflop acting order: first to act ... SB, BB
  cls: string;
  hole: Card[];
  options: QuizAction[];
  ev: number; // EV of shoving/calling minus folding, in bb
  best: QuizAction | 'either';
  rangePct: number; // how wide the relevant range is (shove range, or calling range)
}

export interface QuizFilter {
  sizes?: TableSize[]; // empty/undefined = all
  types?: QuizType[];
  levels?: QuizLevel[];
  stacks?: StackBand[];
}

const pickWeighted = <T,>(items: [T, number][], rand: () => number): T => {
  const tot = items.reduce((a, [, w]) => a + w, 0);
  let x = rand() * tot;
  for (const [v, w] of items) if ((x -= w) <= 0) return v;
  return items[items.length - 1]![0];
};
const pick = <T,>(arr: T[], rand: () => number): T => arr[Math.floor(rand() * arr.length)]!;

const RING_WEIGHTS: [number, number][] = [[3, 1], [4, 1], [5, 1], [6, 4], [7, 1], [8, 4], [9, 3]];
const TYPE_WEIGHTS: [QuizType, number][] = [
  ['openUTG', 2], ['openMid', 2], ['openLate', 3], ['openSB', 2], ['callBvB', 2], ['callBB', 3], ['callOther', 2], ['hu', 2],
];
const SUITS = 'shdc';

function holeFor(cls: string, rand: () => number): Card[] {
  // Fisher-Yates (not sort with a random comparator, which differs between browsers and would break daily sets)
  const s = [...SUITS];
  for (let i = s.length - 1; i > 0; i--) {
    const k = Math.floor(rand() * (i + 1));
    [s[i], s[k]] = [s[k]!, s[i]!];
  }
  if (cls.length === 2) return [cls[0]! + s[0], cls[1]! + s[1]];
  if (cls[2] === 's') return [cls[0]! + s[0], cls[1]! + s[0]];
  return [cls[0]! + s[0], cls[1]! + s[1]];
}

const round1 = (x: number) => Math.round(x * 2) / 2;

/** Largest EV gap (bb) for a question: beyond this the answer is obvious (e.g. calling with AA). */
export const maxEvGap = (stack: number) => Math.max(0.6, stack * 0.1);


/** Choose the hero/shover positions for a question type at a given table size (null if impossible). */
function layout(type: QuizType, players: number, rand: () => number) {
  if (type === 'hu' || players === 2) {
    if (type !== 'hu' || players !== 2) return null;
    return rand() < 0.5 ? { kind: 'open' as const, heroIdx: 0 } : { kind: 'vsShove' as const, shoverIdx: 0, heroIdx: 1 };
  }
  const names = positionNames(players);
  const sb = players - 2, bb = players - 1;
  const mid = names.map((n, i) => (['UTG+1', 'UTG+2', 'LJ', 'HJ'].includes(n) ? i : -1)).filter((i) => i >= 0);
  const late = names.map((n, i) => (['CO', 'BTN'].includes(n) ? i : -1)).filter((i) => i >= 0);
  switch (type) {
    case 'openUTG':
      return names[0] === 'UTG' ? { kind: 'open' as const, heroIdx: 0 } : null;
    case 'openMid':
      return mid.length ? { kind: 'open' as const, heroIdx: pick(mid, rand) } : null;
    case 'openLate':
      return { kind: 'open' as const, heroIdx: pick(late, rand) };
    case 'openSB':
      return { kind: 'open' as const, heroIdx: sb };
    case 'callBvB':
      return { kind: 'vsShove' as const, shoverIdx: sb, heroIdx: bb };
    case 'callBB':
      return { kind: 'vsShove' as const, shoverIdx: Math.floor(rand() * sb), heroIdx: bb };
    case 'callOther': {
      const shoverIdx = Math.floor(rand() * sb); // someone before the SB
      const heroIdx = shoverIdx + 1 + Math.floor(rand() * (sb - shoverIdx)); // between shover+1 and SB
      return { kind: 'vsShove' as const, shoverIdx, heroIdx };
    }
  }
}

export function generateQuiz(D: PushFoldData, E: Equity, rand: () => number = Math.random, filter: QuizFilter = {}): Quiz {
  const sizes = filter.sizes?.length ? filter.sizes.flatMap((z) => SIZE_INFO[z].players) : null;
  const rings = sizes ? RING_WEIGHTS.filter(([n]) => sizes.includes(n)) : RING_WEIGHTS;
  const huAllowed = !sizes || sizes.includes(2);
  let types = filter.types?.length ? TYPE_WEIGHTS.filter(([t]) => filter.types!.includes(t)) : TYPE_WEIGHTS;
  if (!huAllowed) types = types.filter(([t]) => t !== 'hu');
  if (!rings.length) types = types.filter(([t]) => t === 'hu');
  if (!types.length) throw new Error('이 조건으로는 문제를 만들 수 없습니다');
  const levels: QuizLevel[] = filter.levels?.length ? filter.levels : ['easy', 'normal', 'hard'];
  const bands: StackBand[] = filter.stacks?.length ? filter.stacks : ['short', 'mid', 'deep'];
  for (let attempt = 0; attempt < 200; attempt++) {
    const type = pickWeighted(types, rand);
    const players = type === 'hu' ? 2 : pickWeighted(rings, rand);
    const lay = layout(type, players, rand);
    if (!lay) continue;
    const { kind, heroIdx } = lay;
    const shoverIdx = 'shoverIdx' in lay ? lay.shoverIdx : undefined;
    const band = STACK_INFO[pick(bands, rand)];
    const stack = band.min + Math.floor(rand() * (band.max - band.min + 1));
    const anteIdx = rand() < 0.35 ? 1 : 0;
    const spot: Spot = { anteIdx, players, stack };
    if (!D.data[spotKey(spot)]) continue;
    const ante = D.antes[anteIdx]!;
    const ev = CLASSES.map((_, h) =>
      kind === 'open' ? evShove(D, E, spot, heroIdx, h) : evCall(D, E, spot, shoverIdx!, heroIdx, h),
    );
    // only hands whose answer is not obvious: the EV gap must stay small for this stack depth
    const cap = maxEvGap(stack);
    const idx = CLASSES.map((_, i) => i);
    const d = D.data[spotKey(spot)]!;
    const range = kind === 'open' ? d.p[heroIdx]! : d.c[`${shoverIdx}-${heroIdx}`]!;
    // the solved chart (pure 9 = always, 0 = never) must agree with the EV: mixed or contested hands are never asked
    const plus = idx.filter((h) => ev[h]! >= CLOSE_BB && ev[h]! <= cap && range[h] === '9');
    const minus = idx.filter((h) => ev[h]! <= -CLOSE_BB && ev[h]! >= -cap && range[h] === '0');
    // skip lopsided spots (almost everything shoves or almost nothing does): not instructive
    if (plus.length < 4 || minus.length < 4) continue;
    const level = pick(levels, rand);
    const inLevel = (h: number) => levelOf(ev[h]!) === level;
    const side = rand() < 0.5;
    const candidates = (side ? plus : minus).filter(inLevel).length ? (side ? plus : minus).filter(inLevel) : (side ? minus : plus).filter(inLevel);
    if (!candidates.length) continue;
    const h = pickWeighted(candidates.map((i) => [i, comboCount(CLASSES[i]!)] as [number, number]), rand);
    const cls = CLASSES[h]!;

    const ps = posts(players, ante);
    const names = positionNames(players);
    const seats: QuizSeat[] = names.map((pos, i) => {
      let st: number;
      if (i === heroIdx || (kind === 'vsShove' && i === shoverIdx)) st = stack; // effective stack
      else if (i > heroIdx) st = round1(stack * (1 + rand() * 1.4)); // players still to act cover you
      else st = round1(4 + rand() * 36);
      let state: QuizSeat['state'] = 'waiting';
      if (i === heroIdx) state = 'hero';
      else if (i === shoverIdx) state = 'shove';
      else if (i < heroIdx) state = 'folded';
      return { pos, stack: st, posted: ps[i]!, state };
    });
    if (kind === 'vsShove' && rand() < 0.5) seats[heroIdx]!.stack = round1(stack * (1 + rand() * 0.8)); // hero covers the shover
    return {
      id: Math.floor(rand() * 1e9).toString(36),
      type, level: levelOf(ev[h]!), spot, ante, kind, heroIdx, shoverIdx, seats, cls, hole: holeFor(cls, rand),
      options: kind === 'open' ? ['fold', 'shove'] : ['fold', 'call'],
      ev: ev[h]!, best: ev[h]! > 0 ? (kind === 'open' ? 'shove' : 'call') : 'fold',
      rangePct: rangePct(range),
    };
  }
  throw new Error('이 조건으로는 문제를 만들 수 없습니다');
}

export const ACTION_LABEL: Record<QuizAction, string> = { fold: '폴드', shove: '올인', call: '콜' };

// ------------------------------------------------------------------ daily challenge

/** Deterministic RNG from a string seed (same sequence on every device). */
export function seededRand(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const DAILY_COUNT = 10;
/** Korean calendar day (UTC+9), e.g. "2026-12-09". */
export const kstDay = (t = Date.now()) => new Date(t + 9 * 3600_000).toISOString().slice(0, 10);

/** The day's 10 questions: every type once (+2 extra), 3 easy / 4 normal / 3 hard, identical for everyone. */
export function dailyQuizzes(D: PushFoldData, E: Equity, day: string): Quiz[] {
  const rand = seededRand(`moker-daily-${day}`);
  const types: QuizType[] = ['openUTG', 'openMid', 'openLate', 'openSB', 'callBvB', 'callBB', 'callOther', 'hu'];
  types.push(pick(['openLate', 'callBB', 'openMid'] as QuizType[], rand), pick(['openUTG', 'callOther', 'openSB'] as QuizType[], rand));
  const levels: QuizLevel[] = ['easy', 'easy', 'easy', 'normal', 'normal', 'normal', 'normal', 'hard', 'hard', 'hard'];
  for (let i = types.length - 1; i > 0; i--) {
    const k = Math.floor(rand() * (i + 1));
    [types[i], types[k]] = [types[k]!, types[i]!];
  }
  return types.map((t, i) => {
    try {
      return generateQuiz(D, E, rand, { types: [t], levels: [levels[i]!] });
    } catch {
      return generateQuiz(D, E, rand, { types: [t] });
    }
  });
}
