// Preflop (100bb-style) decision charts: open / vs open / vs 3-bet, with per-action frequencies.
// Charts come from outside (an admin pastes solver output) or from built-in reference ranges.
// Nothing here invents strategy: questions and grading only read the chart.
import type { Card } from './cards';
import { CLASSES, comboCount, positionNames } from './pushfold';
import { OPEN_RANGES_6MAX, OPEN_SOURCE, expandRange } from './openRanges';
import type { QuizLevel } from './quiz';

export type PfScenario = 'rfi' | 'vsOpen' | 'vs3bet';
export type PfAction = 'fold' | 'check' | 'call' | 'limp' | 'raise' | '3bet' | '4bet' | 'allin';

export const PF_SCENARIO_INFO: Record<PfScenario, { label: string; short: string; desc: string }> = {
  rfi: { label: '오픈 (먼저 레이즈)', short: '오픈', desc: '앞사람이 모두 폴드, 레이즈로 열지 폴드할지' },
  vsOpen: { label: '오픈 받았을 때', short: '오픈 받음', desc: '누군가 레이즈했을 때 폴드 / 콜 / 3벳' },
  vs3bet: { label: '3벳 받았을 때', short: '3벳 받음', desc: '내 오픈에 3벳이 왔을 때 폴드 / 콜 / 4벳' },
};
export const PF_ACTION_LABEL: Record<PfAction, string> = {
  fold: '폴드', check: '체크', call: '콜', limp: '림프', raise: '레이즈', '3bet': '3벳', '4bet': '4벳', allin: '올인',
};
const ACTIONS: PfAction[] = ['fold', 'check', 'call', 'limp', 'raise', '3bet', '4bet', 'allin'];

export interface PfChartAction {
  a: Exclude<PfAction, 'fold'>;
  size?: number; // bb (total raise-to)
  f: number[]; // 169 frequencies 0..100 (integer percent), CLASSES order
}
export type PfGame = 'cash' | 'mtt';
export const GAME_LABEL: Record<PfGame, string> = { cash: '캐시', mtt: '토너먼트' };

/** solver = imported solver output, model = our own approximate solver, ref = public reference chart. */
/** summary = simplified solver output published as a free chart (RangeConverter, high-rake). */
export type PfKind = 'solver' | 'summary' | 'model' | 'ref';
export const KIND_LABEL: Record<PfKind, string> = { solver: '솔버 차트', summary: '솔버 요약', model: '근사 모델', ref: '참고 차트' };
export const chartKind = (c: Pick<PfChart, 'id' | 'solver'>): PfKind =>
  c.solver ? 'solver' : c.id.startsWith('model-') ? 'model' : c.id.startsWith('rc-') ? 'summary' : 'ref';

export interface PfChart {
  id: string;
  game: PfGame; // cash game or tournament: strategies differ (rake, antes, ICM, stack depth)
  players: number; // 2..9
  stack: number; // effective stack in bb (e.g. 100)
  ante: number; // per player, bb
  scenario: PfScenario;
  hero: string; // position name as in positionNames(players)
  villain?: string; // opener (vsOpen) or 3-bettor (vs3bet)
  openSize?: number; // size of the open being faced / hero's open (vs3bet)
  threeBetSize?: number; // vs3bet: villain's 3-bet size
  actions: PfChartAction[]; // fold is whatever is left
  source: string; // where the numbers come from (shown to users)
  solver: boolean; // true = solver output
  note?: string;
}

// ------------------------------------------------------------------ positions

const ALIAS: Record<string, string> = {
  BU: 'BTN', BUTTON: 'BTN', D: 'BTN', UTG1: 'UTG+1', 'UTG+1': 'UTG+1', UTG2: 'UTG+2', 'UTG+2': 'UTG+2', EP: 'UTG',
  MP1: 'LJ', LOJACK: 'LJ', HIJACK: 'HJ', CUTOFF: 'CO',
};
/** Normalize a position label for a table size (6-max "MP" is the HJ). */
export function normPos(p: string, players: number): string | null {
  let x = p.trim().toUpperCase().replace(/\s+/g, '');
  x = ALIAS[x] ?? x;
  const names = positionNames(players);
  if (x === 'MP') x = names.includes('LJ') ? 'LJ' : 'HJ';
  return names.includes(x) ? x : null;
}

// ------------------------------------------------------------------ parsing pasted ranges

const RANKS = '23456789TJQKA';
const SUITS = 'shdc';
const classOfCombo = (a: string, b: string): string => {
  const [x, y] = RANKS.indexOf(a[0]!) >= RANKS.indexOf(b[0]!) ? [a, b] : [b, a];
  if (x[0] === y[0]) return x[0]! + y[0]!;
  return x[0]! + y[0]! + (x[1] === y[1] ? 's' : 'o');
};

/**
 * Parse a range in the common text formats into 169 frequencies (0..1):
 *  - "AA:1,AKs:0.5,AKo:0.25" (PioSolver / GTO Wizard export), weights 0..1 or percent
 *  - specific combos "AhKh:0.5,AsKs:1" (averaged per hand class)
 *  - PokerStove notation "22+, A2s+, KTo+" optionally with ":0.5"
 *  - "[50]AKs, AQs[/50]" bracket weights (Flopzilla / HRC)
 */
export function parseRange(text: string): number[] {
  const out = new Array<number>(169).fill(0);
  const comboSum = new Map<string, number>();
  let src = text.replace(/\[(\d+(?:\.\d+)?)\]([^[]*)\[\/\1\]/g, (_, w: string, body: string) =>
    body.split(',').map((t) => (t.trim() ? `${t.trim()}:${Number(w) / 100}` : '')).join(','),
  );
  src = src.replace(/[\n\r\t;]+/g, ',').replace(/\s*:\s*/g, ':').replace(/\s*@\s*/g, ':');
  for (const raw of src.split(/[,\s]+/).map((t) => t.trim()).filter(Boolean)) {
    const [hand, wRaw] = raw.split(':') as [string, string | undefined];
    let w = wRaw === undefined ? 1 : Number(wRaw);
    if (!Number.isFinite(w) || w < 0) throw new Error(`잘못된 빈도: ${raw}`);
    if (w > 1) w /= 100;
    if (w > 1) throw new Error(`빈도는 0~1 또는 0~100이어야 합니다: ${raw}`);
    const h = hand.replace(/10/g, 'T');
    const m = h.match(/^([2-9TJQKA])([shdc])([2-9TJQKA])([shdc])$/i);
    if (m) {
      const a = m[1]!.toUpperCase() + m[2]!.toLowerCase(), b = m[3]!.toUpperCase() + m[4]!.toLowerCase();
      if (a === b) throw new Error(`같은 카드 두 장: ${raw}`);
      const c = classOfCombo(a, b);
      comboSum.set(c, (comboSum.get(c) ?? 0) + w);
      continue;
    }
    const norm = h.replace(/[2-9tjqka]/gi, (x) => x.toUpperCase()).replace(/[SO]/g, (x) => x.toLowerCase());
    let set: Set<string>;
    try {
      set = expandRange(
        norm
          .replace(/^([2-9TJQKA])([2-9TJQKA])\+$/, (_, x: string, y: string) => (x === y ? `${x}${y}+` : `${x}${y}s+,${x}${y}o+`))
          .replace(/^([2-9TJQKA])([2-9TJQKA])$/, (_, x: string, y: string) => (x === y ? x + y : `${x}${y}s,${x}${y}o`)),
      );
    } catch {
      throw new Error(`알 수 없는 핸드: ${raw}`);
    }
    for (const c of set) out[CLASSES.indexOf(c)] = w;
  }
  for (const [c, sum] of comboSum) out[CLASSES.indexOf(c)] = Math.min(1, sum / comboCount(c));
  return out;
}

export const toPercent = (f: number[]) => f.map((x) => Math.round(x * 100));

/** Range text from percent array (compact, PioSolver style). */
export function rangeText(f: number[]): string {
  return CLASSES.map((c, i) => (f[i]! <= 0 ? '' : f[i]! >= 100 ? c : `${c}:${(f[i]! / 100).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}`))
    .filter(Boolean)
    .join(',');
}

// ------------------------------------------------------------------ validation

export function validateChart(c: PfChart): string | null {
  if (!c || typeof c !== 'object') return '차트 형식이 아닙니다';
  if (typeof c.id !== 'string' || !/^[\w-]{1,40}$/.test(c.id)) return 'id가 올바르지 않습니다';
  if (c.game !== 'cash' && c.game !== 'mtt') return '캐시/토너먼트를 골라 주세요';
  if (!Number.isInteger(c.players) || c.players < 2 || c.players > 9) return '인원은 2~9명';
  if (!(c.stack > 0 && c.stack <= 1000)) return '스택이 올바르지 않습니다';
  if (!(c.ante >= 0 && c.ante <= 5)) return '앤티가 올바르지 않습니다';
  if (!['rfi', 'vsOpen', 'vs3bet'].includes(c.scenario)) return '상황 종류가 올바르지 않습니다';
  const names = positionNames(c.players);
  if (!names.includes(c.hero)) return `내 자리(${c.hero})가 ${c.players}명 테이블에 없습니다`;
  const hi = names.indexOf(c.hero);
  if (c.scenario === 'rfi') {
    if (c.hero === 'BB') return 'BB는 오픈할 수 없습니다';
  } else {
    if (!c.villain || !names.includes(c.villain)) return '상대 자리가 필요합니다';
    const vi = names.indexOf(c.villain);
    if (c.scenario === 'vsOpen' && vi >= hi) return '오픈한 사람은 내 앞 자리여야 합니다';
    if (c.scenario === 'vs3bet' && (vi <= hi || c.hero === 'BB')) return '3벳한 사람은 내 뒤 자리여야 합니다';
    if (!(Number(c.openSize) > 1)) return '오픈 크기가 필요합니다';
    if (c.scenario === 'vs3bet' && !(Number(c.threeBetSize) > Number(c.openSize))) return '3벳 크기가 필요합니다';
  }
  if (!Array.isArray(c.actions) || c.actions.length < 1 || c.actions.length > 5) return '액션은 1~5개';
  const seen = new Set<string>();
  for (const a of c.actions) {
    if (!ACTIONS.includes(a.a) || (a.a as PfAction) === 'fold') return `알 수 없는 액션: ${a.a}`;
    const key = `${a.a}:${a.size ?? ''}`;
    if (seen.has(key)) return `같은 액션이 두 번: ${key}`;
    seen.add(key);
    if (!Array.isArray(a.f) || a.f.length !== 169 || a.f.some((x) => !Number.isInteger(x) || x < 0 || x > 100)) return '빈도 배열이 올바르지 않습니다';
  }
  for (let h = 0; h < 169; h++) {
    const s = c.actions.reduce((t, a) => t + a.f[h]!, 0);
    if (s > 101) return `${CLASSES[h]}의 빈도 합이 100%를 넘습니다 (${s}%)`;
  }
  if (typeof c.source !== 'string' || !c.source.trim() || c.source.length > 200) return '출처를 적어 주세요';
  return null;
}

// ------------------------------------------------------------------ helpers

export const actionKey = (a: { a: PfAction; size?: number }) => (a.size ? `${a.a}:${a.size}` : a.a);
export function actionLabel(a: { a: PfAction; size?: number }): string {
  return PF_ACTION_LABEL[a.a] + (a.size && a.a !== 'call' && a.a !== 'allin' ? ` ${a.size}BB` : '');
}

/** Frequencies (0..1) of every option for one hand, fold included and listed first. */
export function handFreqs(c: PfChart, h: number): { key: string; label: string; a: PfAction; f: number }[] {
  const acts = c.actions.map((a) => ({ key: actionKey(a), label: actionLabel(a), a: a.a, f: a.f[h]! / 100 }));
  const rest = Math.max(0, 1 - acts.reduce((t, x) => t + x.f, 0));
  const foldName: PfAction = c.scenario === 'rfi' && c.hero === 'BB' ? 'check' : 'fold';
  return [{ key: 'fold', label: PF_ACTION_LABEL[foldName], a: foldName, f: rest }, ...acts];
}

export function chartTitle(c: PfChart): string {
  const t = `${GAME_LABEL[c.game]} ${c.players === 2 ? '헤즈업' : `${c.players}링`}`;
  const s = c.scenario === 'rfi' ? `${c.hero} 오픈` : c.scenario === 'vsOpen' ? `${c.villain} 오픈 → ${c.hero}` : `${c.hero} 오픈 → ${c.villain} 3벳`;
  return `${t} ${c.stack}BB · ${s}`;
}

// ------------------------------------------------------------------ quiz

export interface PfSeat {
  pos: string;
  state: 'folded' | 'waiting' | 'hero' | 'open' | '3bet';
  bet: number; // chips in front (bb)
}
export interface PfQuiz {
  id: string;
  category: 'preflop';
  chartId: string;
  game: PfGame;
  scenario: PfScenario;
  level: QuizLevel;
  players: number;
  stack: number;
  ante: number;
  hero: string;
  villain?: string;
  seats: PfSeat[];
  pot: number;
  cls: string;
  hole: Card[];
  options: { key: string; label: string; a: PfAction }[];
  freqs: Record<string, number>; // option key -> GTO frequency 0..1
  best: string;
  source: string;
  solver: boolean;
  kind?: PfKind;
}

export interface PfFilter {
  kinds?: PfKind[]; // empty = solver + model when there are any, else everything
  stacks?: number[];
  games?: PfGame[];
  scenarios?: PfScenario[];
  players?: number[];
  solverOnly?: boolean;
}

const pick = <T,>(a: T[], rand: () => number) => a[Math.floor(rand() * a.length)]!;

/** Neighbours of the same kind (pair / suited / offsuit) one rank apart: used to find the edges of a range. */
function neighbours(h: number): number[] {
  const c = CLASSES[h]!;
  const r1 = RANKS.indexOf(c[0]!), r2 = RANKS.indexOf(c[1]!);
  const t = c[2] ?? '';
  const out: string[] = [];
  const mk = (a: number, b: number, s: string) => {
    if (a < 0 || b < 0 || a > 12 || b > 12) return;
    if (a === b) out.push(RANKS[a]! + RANKS[b]!);
    else if (a > b && s) out.push(RANKS[a]! + RANKS[b]! + s);
  };
  if (!t) {
    mk(r1 + 1, r1 + 1, ''); mk(r1 - 1, r1 - 1, ''); // pairs compare with pairs only
  } else {
    mk(r1, r2 + 1, t); mk(r1, r2 - 1, t); mk(r1 + 1, r2, t); mk(r1 - 1, r2, t);
  }
  return out.map((x) => CLASSES.indexOf(x)).filter((i) => i >= 0);
}

const dominant = (c: PfChart, h: number) => handFreqs(c, h).reduce((a, b) => (b.f > a.f ? b : a)).key;

/** Hands worth asking: mixed strategies, or pure hands on the edge of a range. Never trash folds or AA raises. */
export function instructiveHands(c: PfChart): number[] {
  const out: number[] = [];
  for (let h = 0; h < 169; h++) {
    const fr = handFreqs(c, h);
    const top = Math.max(...fr.map((x) => x.f));
    if (top < 0.9) { out.push(h); continue; }
    const d = dominant(c, h);
    if (neighbours(h).some((n) => dominant(c, n) !== d)) out.push(h);
  }
  // one step further in: pure hands next to an edge hand with the same answer ("easy" problems that still teach the edge)
  const edge = new Set(out);
  for (let h = 0; h < 169; h++) {
    if (edge.has(h)) continue;
    const d = dominant(c, h);
    if (Math.max(...handFreqs(c, h).map((x) => x.f)) < 0.9) continue;
    if (neighbours(h).some((n) => edge.has(n) && dominant(c, n) === d && neighbours(n).some((m) => dominant(c, m) !== d))) out.push(h);
  }
  return out.sort((a, b) => a - b);
}

const SUIT_PERMS = (rand: () => number) => {
  const s = [...SUITS];
  for (let i = s.length - 1; i > 0; i--) {
    const k = Math.floor(rand() * (i + 1));
    [s[i], s[k]] = [s[k]!, s[i]!];
  }
  return s;
};
function holeFor(cls: string, rand: () => number): Card[] {
  const s = SUIT_PERMS(rand);
  if (cls.length === 2) return [cls[0]! + s[0], cls[1]! + s[1]];
  if (cls[2] === 's') return [cls[0]! + s[0], cls[1]! + s[0]];
  return [cls[0]! + s[0], cls[1]! + s[1]];
}

export const pfLevel = (top: number): QuizLevel => (top >= 0.9 ? 'easy' : top >= 0.65 ? 'normal' : 'hard');

export function pfSeats(c: PfChart): { seats: PfSeat[]; pot: number } {
  const names = positionNames(c.players);
  const hi = names.indexOf(c.hero);
  const vi = c.villain ? names.indexOf(c.villain) : -1;
  const blind = (i: number) => (c.players === 2 ? (i === 0 ? 0.5 : 1) : i === c.players - 2 ? 0.5 : i === c.players - 1 ? 1 : 0);
  const seats: PfSeat[] = names.map((pos, i) => {
    let state: PfSeat['state'] = 'waiting';
    let bet = blind(i);
    if (i === hi) state = 'hero';
    if (c.scenario === 'rfi') {
      if (i < hi) state = 'folded';
    } else if (c.scenario === 'vsOpen') {
      if (i === vi) { state = 'open'; bet = c.openSize!; }
      else if (i < hi && i !== vi) state = 'folded';
    } else {
      if (i === hi) bet = c.openSize!;
      if (i === vi) { state = '3bet'; bet = c.threeBetSize!; }
      else if (i < vi && i !== hi) state = 'folded';
    }
    return { pos, state, bet };
  });
  const pot = seats.reduce((t, s) => t + s.bet, 0) + c.ante * c.players;
  return { seats, pot };
}

/** Spots where our approximate model is known to be off, kept out of the quiz (the charts stay viewable). */
const WEAK_MODEL_PAIRS = new Set(['55', '66', '77', '88', '99']);
export const isWeakModelChart = (c: PfChart): boolean =>
  chartKind(c) === 'model' && c.game === 'mtt' && c.scenario === 'vsOpen' && c.hero === 'BB'; // tournament BB defence too wide
export const isWeakModelHand = (c: PfChart, cls: string): boolean =>
  chartKind(c) === 'model' && c.scenario === 'vsOpen' && c.hero === 'BTN' && c.villain === 'CO' && WEAK_MODEL_PAIRS.has(cls); // small pairs pure 3-bet

export function generatePfQuiz(charts: PfChart[], rand: () => number = Math.random, filter: PfFilter = {}): PfQuiz {
  const avail = new Set(charts.map(chartKind));
  const kinds: PfKind[] = filter.kinds?.length ? filter.kinds : avail.has('solver') || avail.has('model') ? ['solver', 'model'] : ['ref'];
  const pool = charts.filter(
    (c) =>
      kinds.includes(chartKind(c)) &&
      !isWeakModelChart(c) &&
      (!filter.stacks?.length || filter.stacks.includes(c.stack)) &&
      (!filter.games?.length || filter.games.includes(c.game)) &&
      (!filter.scenarios?.length || filter.scenarios.includes(c.scenario)) &&
      (!filter.players?.length || filter.players.includes(c.players)) &&
      (!filter.solverOnly || c.solver),
  );
  if (!pool.length) throw new Error('이 조건에 맞는 차트가 없습니다');
  for (let attempt = 0; attempt < 50; attempt++) {
    // pick the situation type first so opens are not drowned out by the many vs-open / vs-3-bet charts
    const scen = pick([...new Set(pool.map((x) => x.scenario))], rand);
    const c = pick(pool.filter((x) => x.scenario === scen), rand);
    let hands = instructiveHands(c);
    if (c.scenario === 'vs3bet') {
      // only hands the hero actually opens in this spot (otherwise the situation could never happen)
      const rfi = charts.find((o) => o.scenario === 'rfi' && o.hero === c.hero && o.game === c.game && o.players === c.players && o.stack === c.stack && chartKind(o) === chartKind(c));
      if (rfi) hands = hands.filter((h) => rfi.actions.some((x) => x.a !== 'limp' && x.f[h]! >= 25));
    }
    hands = hands.filter((h) => !isWeakModelHand(c, CLASSES[h]!));
    if (!hands.length) continue;
    // weight by combos so suited/offsuit/pairs appear as often as at the table
    const tot = hands.reduce((t, h) => t + comboCount(CLASSES[h]!), 0);
    let x = rand() * tot, h = hands[0]!;
    for (const k of hands) if ((x -= comboCount(CLASSES[k]!)) <= 0) { h = k; break; }
    const fr = handFreqs(c, h);
    const best = fr.reduce((a, b) => (b.f > a.f ? b : a));
    const { seats, pot } = pfSeats(c);
    return {
      id: Math.floor(rand() * 1e9).toString(36),
      category: 'preflop', chartId: c.id, game: c.game, scenario: c.scenario, level: pfLevel(best.f),
      players: c.players, stack: c.stack, ante: c.ante, hero: c.hero, villain: c.villain,
      seats, pot, cls: CLASSES[h]!, hole: holeFor(CLASSES[h]!, rand),
      options: fr.map(({ key, label, a }) => ({ key, label, a })),
      freqs: Object.fromEntries(fr.map((o) => [o.key, Math.round(o.f * 100) / 100])),
      best: best.key, source: c.source, solver: c.solver, kind: chartKind(c),
    };
  }
  throw new Error('출제할 핸드가 없습니다');
}

export type PfVerdict = 'best' | 'ok' | 'mistake';
/** best = the most frequent GTO action (or ≥50%); ok = GTO also plays it ≥15% of the time; otherwise a mistake. */
export function pfVerdict(q: Pick<PfQuiz, 'freqs' | 'best'>, answer: string): PfVerdict {
  const f = q.freqs[answer] ?? 0;
  const top = Math.max(...Object.values(q.freqs));
  if (answer === q.best || f >= 0.5 || f >= top - 1e-9) return 'best'; // ties with the top action count as best
  if (f >= 0.15) return 'ok';
  return 'mistake';
}

// ------------------------------------------------------------------ built-in reference charts


const OPEN_SIZE: Record<string, number> = { '3BB': 3, '2.5BB': 2.5, '2BB': 2 };
/** Reference open ranges (not solver output) so the engine works before any chart is imported. */
export const REFERENCE_CHARTS: PfChart[] = OPEN_RANGES_6MAX.map((r) => {
  const set = expandRange(r.list);
  return {
    id: `ref-6-rfi-${r.pos.toLowerCase()}`,
    game: 'cash' as const,
    players: 6, stack: 100, ante: 0, scenario: 'rfi' as const,
    hero: normPos(r.pos, 6)!,
    actions: [{ a: 'raise' as const, size: OPEN_SIZE[r.size], f: CLASSES.map((c) => (set.has(c) ? 100 : 0)) }],
    source: `${OPEN_SOURCE.name} (참고, 솔버 아님)`, solver: false,
  };
});
