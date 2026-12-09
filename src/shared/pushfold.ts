// Short-stack (<= 20bb) preflop push/fold: chart lookup, EV, and grading of real hands.
// Data comes from scripts/gen-pushfold.mjs (chip-EV Nash; a shove is called by at most one player).
import type { Card } from './cards';
import { startingClass, startingGrid } from './stats';
import type { HandRecord, LoggedAction } from './types';

export const CLASSES: string[] = startingGrid().flat();
const IDX = new Map(CLASSES.map((c, i) => [c, i]));
export const classIndex = (cls: string) => IDX.get(cls) ?? -1;
export const comboCount = (cls: string) => (cls.length === 2 ? 6 : cls[2] === 's' ? 4 : 12);

export interface PushFoldData {
  v: number;
  stacks: number[];
  antes: number[];
  players: number[];
  /** key `${anteIdx}|${players}|${stack}` -> shove ranges per position, call ranges per `${shover}-${caller}` */
  data: Record<string, { p: string[]; c: Record<string, string> }>;
}

export interface Equity {
  eq: Float32Array; // 169x169, equity of row class vs column class
  w: Uint8Array; // compatible combo pairs
}

function b64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function decodeEquity(raw: { eq: string; w: string }): Equity {
  const e = b64(raw.eq);
  const u16 = new Uint16Array(e.buffer, e.byteOffset, e.byteLength / 2);
  const eq = new Float32Array(u16.length);
  for (let i = 0; i < u16.length; i++) eq[i] = u16[i]! / 10000;
  return { eq, w: b64(raw.w) };
}

/** Preflop acting order names: first to act ... BTN, SB, BB (heads-up: SB is the button). */
const NON_BLIND: Record<number, string[]> = {
  1: ['BTN'],
  2: ['CO', 'BTN'],
  3: ['UTG', 'CO', 'BTN'],
  4: ['UTG', 'HJ', 'CO', 'BTN'], // 6-max
  5: ['UTG', 'LJ', 'HJ', 'CO', 'BTN'],
  6: ['UTG', 'UTG+1', 'LJ', 'HJ', 'CO', 'BTN'], // 8-max
  7: ['UTG', 'UTG+1', 'UTG+2', 'LJ', 'HJ', 'CO', 'BTN'], // 9-max
};
export function positionNames(players: number): string[] {
  if (players === 2) return ['SB', 'BB'];
  return [...NON_BLIND[players - 2]!, 'SB', 'BB'];
}

export function posts(players: number, ante: number): number[] {
  return Array.from({ length: players }, (_, i) =>
    ante + (players === 2 ? (i === 0 ? 0.5 : 1) : i === players - 2 ? 0.5 : i === players - 1 ? 1 : 0),
  );
}

export const freqOf = (range: string, cls: number) => Number(range[cls]) / 9;

export function rangePct(range: string): number {
  let num = 0, den = 0;
  CLASSES.forEach((c, i) => {
    const n = comboCount(c);
    den += n;
    num += n * freqOf(range, i);
  });
  return num / den;
}

export interface Spot {
  anteIdx: number;
  players: number;
  stack: number;
}
export const spotKey = (s: Spot) => `${s.anteIdx}|${s.players}|${s.stack}`;

function vsRange(E: Equity, h: number, range: string) {
  let num = 0, den = 0, tot = 0;
  for (let g = 0; g < 169; g++) {
    const w = E.w[h * 169 + g]!;
    if (!w) continue;
    tot += w;
    const f = freqOf(range, g);
    if (!f) continue;
    den += w * f;
    num += w * f * E.eq[h * 169 + g]!;
  }
  return { eq: den ? num / den : 0.5, p: tot ? den / tot : 0 };
}

/** EV (in big blinds) of shoving class h first-in from position i, relative to folding. */
export function evShove(D: PushFoldData, E: Equity, s: Spot, i: number, h: number): number {
  const d = D.data[spotKey(s)]!;
  const ps = posts(s.players, D.antes[s.anteIdx]!);
  const dead = ps.reduce((a, b) => a + b, 0);
  let pNone = 1, ev = 0;
  for (let j = i + 1; j < s.players; j++) {
    const { eq, p } = vsRange(E, h, d.c[`${i}-${j}`]!);
    const pot = 2 * s.stack + (dead - ps[i]! - ps[j]!);
    ev += pNone * p * (eq * pot - (s.stack - ps[i]!));
    pNone *= 1 - p;
  }
  return ev + pNone * dead;
}

/** EV (in big blinds) of calling a shove from position i with class g at position j, relative to folding. */
export function evCall(D: PushFoldData, E: Equity, s: Spot, i: number, j: number, g: number): number {
  const d = D.data[spotKey(s)]!;
  const ps = posts(s.players, D.antes[s.anteIdx]!);
  const dead = ps.reduce((a, b) => a + b, 0);
  const pot = 2 * s.stack + (dead - ps[i]! - ps[j]!);
  const { eq } = vsRange(E, g, d.p[i]!);
  return eq * pot - (s.stack - ps[j]!);
}

/** Below this EV difference both choices are treated as correct (the hand is on the boundary). */
export const CLOSE_BB = 0.05;
export type Verdict = 'correct' | 'close' | 'wrong';
export function judge(evPlay: number, played: boolean): Verdict {
  if (Math.abs(evPlay) < CLOSE_BB) return 'close';
  return evPlay > 0 === played ? 'correct' : 'wrong';
}

// ------------------------------------------------------------------ grading real hands

/** Hand record trimmed to what preflop review needs (no other players' hole cards). */
export interface PreflopHand {
  id: string;
  endedAt: number;
  mode: string;
  tableName: string;
  bb: number;
  sb: number;
  ante: number;
  hole: Card[];
  players: { seat: number; userId: string; name: string; startStack: number }[];
  actions: LoggedAction[]; // preflop only
}

export function toPreflopHand(rec: HandRecord, userId: string): PreflopHand {
  return {
    id: rec.id, endedAt: rec.endedAt, mode: rec.mode, tableName: rec.tableName, bb: rec.bb, sb: rec.sb, ante: rec.ante,
    hole: rec.players.find((p) => p.userId === userId)?.hole ?? [],
    players: rec.players.map(({ seat, userId, name, startStack }) => ({ seat, userId, name, startStack })),
    actions: rec.actions.filter((a) => a.street === 'preflop'),
  };
}

export type Review =
  | { ok: false; reason: string }
  | {
      ok: true;
      kind: 'open' | 'vsShove';
      spot: Spot;
      pos: string;
      shoverPos?: string;
      cls: string;
      action: 'fold' | 'shove' | 'call' | 'raise' | 'limp';
      best: 'shove' | 'call' | 'fold' | 'either';
      ev: number; // EV of shoving/calling vs folding, bb
      verdict: Verdict;
      exact: boolean; // false if stacks didn't match the model (approximation)
      note?: string;
    };

const isPost = (a: LoggedAction) => a.type === 'sb' || a.type === 'bb' || a.type === 'ante';

/** Order players into preflop acting order (UTG .. BTN, SB, BB). Returns null for unusual blind setups. */
export function actingOrder(h: PreflopHand): PreflopHand['players'] | null {
  const sbs = h.actions.filter((a) => a.type === 'sb');
  const bbs = h.actions.filter((a) => a.type === 'bb');
  if (sbs.length !== 1 || bbs.length !== 1) return null; // dead/extra blinds change the pot
  const seats = [...h.players].sort((a, b) => a.seat - b.seat);
  const sbI = seats.findIndex((p) => p.seat === sbs[0]!.seat);
  const bbI = seats.findIndex((p) => p.seat === bbs[0]!.seat);
  if (sbI < 0 || bbI < 0) return null;
  const n = seats.length;
  if (n === 2) return [seats[sbI]!, seats[bbI]!];
  if ((sbI + 1) % n !== bbI) return null;
  const rest: PreflopHand['players'] = [];
  for (let k = 1; k < n - 1; k++) rest.push(seats[(bbI + k) % n]!);
  return [...rest, seats[sbI]!, seats[bbI]!];
}

export function reviewHand(D: PushFoldData, E: Equity, h: PreflopHand, userId: string): Review {
  const order = actingOrder(h);
  if (!order) return { ok: false, reason: '블라인드 구조가 특수한 핸드' };
  const P = order.length;
  if (P < 2 || P > 9) return { ok: false, reason: '2~9명 테이블만 지원' };
  const me = order.findIndex((p) => p.userId === userId);
  if (me < 0 || h.hole.length !== 2) return { ok: false, reason: '참여하지 않은 핸드' };
  const bb = h.bb;
  const anteIdx = h.ante > 0 ? 1 : 0;
  const names = positionNames(P);
  const cls = startingClass(h.hole);
  const ci = classIndex(cls);
  const acts = h.actions.filter((a) => !isPost(a));
  const myFirst = acts.findIndex((a) => a.userId === userId);
  if (myFirst < 0) return { ok: false, reason: '프리플랍 결정 없음' };
  const before = acts.slice(0, myFirst);
  const mine = acts[myFirst]!;
  const stackOf = (u: string) => order.find((p) => p.userId === u)!.startStack;
  const myStack = stackOf(userId);
  const isShove = (a: LoggedAction) => a.type === 'allin' || ((a.type === 'raise' || a.type === 'bet') && a.to >= stackOf(a.userId) * 0.95);
  const folded = (a: LoggedAction) => a.type === 'fold' || (a.type === 'timeout' && a.amount === 0);

  const toBB = (chips: number) => chips / bb;
  const spotFor = (stackBB: number): Spot | null => {
    if (stackBB > 20.5) return null;
    return { anteIdx, players: P, stack: Math.min(20, Math.max(2, Math.round(stackBB))) };
  };

  // first in: everyone before me folded
  if (before.every(folded)) {
    if (me === P - 1) return { ok: false, reason: 'BB 무혈입성' };
    const behind = order.slice(me + 1).map((p) => p.startStack);
    const eff = Math.min(myStack, Math.max(...behind));
    const spot = spotFor(toBB(eff));
    if (!spot) return { ok: false, reason: '20BB 초과 (딥스택)' };
    const ev = evShove(D, E, spot, me, ci);
    let action: 'fold' | 'shove' | 'raise' | 'limp' = 'fold';
    if (folded(mine)) action = 'fold';
    else if (isShove(mine)) action = 'shove';
    else if (mine.type === 'raise' || mine.type === 'bet') action = 'raise';
    else if (mine.type === 'call' || mine.type === 'check') action = 'limp';
    else return { ok: false, reason: '분석할 수 없는 액션' };
    // multi-way charts are averaged equilibria: where the chart's pure action and the EV disagree the hand is contested
    const digit = D.data[spotKey(spot)]!.p[me]![ci];
    const contested = (digit === '9' && ev < 0) || (digit === '0' && ev > 0) || (digit !== '9' && digit !== '0');
    const best = Math.abs(ev) < CLOSE_BB || contested ? 'either' : ev > 0 ? 'shove' : 'fold';
    const played = action !== 'fold';
    let verdict = contested ? 'close' : judge(ev, played);
    let note: string | undefined;
    if (action === 'raise' || action === 'limp') {
      note = action === 'raise' ? '20BB 이하에서는 작은 레이즈 대신 올인/폴드가 기준입니다' : '림프는 올인/폴드 모델에 없는 선택입니다';
      if (verdict === 'correct') verdict = 'close';
    }
    return {
      ok: true, kind: 'open', spot, pos: names[me]!, cls, action, best, ev, verdict,
      exact: behind.every((s) => s >= myStack), note,
    };
  }

  // facing a single shove, everyone else folded
  const live = before.filter((a) => !folded(a));
  if (live.length === 1 && isShove(live[0]!)) {
    const shover = order.findIndex((p) => p.userId === live[0]!.userId);
    const shoverStack = stackOf(live[0]!.userId);
    const spot = spotFor(toBB(Math.min(shoverStack, myStack)));
    if (!spot) return { ok: false, reason: '20BB 초과 (딥스택)' };
    const ev = evCall(D, E, spot, shover, me, ci);
    const action = folded(mine) ? 'fold' : mine.type === 'call' || mine.type === 'allin' || isShove(mine) ? 'call' : null;
    if (!action) return { ok: false, reason: '분석할 수 없는 액션' };
    const cd = D.data[spotKey(spot)]!.c[`${shover}-${me}`]![ci];
    const contested = (cd === '9' && ev < 0) || (cd === '0' && ev > 0) || (cd !== '9' && cd !== '0');
    const best = Math.abs(ev) < CLOSE_BB || contested ? 'either' : ev > 0 ? 'call' : 'fold';
    return {
      ok: true, kind: 'vsShove', spot, pos: names[me]!, shoverPos: names[shover]!, cls, action, best, ev,
      verdict: contested ? 'close' : judge(ev, action === 'call'), exact: myStack >= shoverStack,
    };
  }
  return { ok: false, reason: '림프/레이즈가 있었던 팟 (모델 밖)' };
}
