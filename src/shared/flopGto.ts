// Flop GTO quiz ("플랍 GTO"): questions and grading read solver output only.
// Data: web/public/charts/flop-gto/<scenario>.json, made offline by scripts/flop-gto (postflop-solver,
// cash 6-max 100bb, no rake). Each file holds a set of flops; each flop holds a few decision nodes with
// a per-combo strategy (integer percent).
import type { Card } from './cards';
import { categoryOfScore, evalFast } from './fasteval';
import { pfLevel, pfVerdict, type PfVerdict } from './preflop';
import { CLASSES } from './pushfold';
import type { QuizLevel } from './quiz';

// ------------------------------------------------------------------ data format

export type FlopSide = 'oop' | 'ip';
export type FlopActKind = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin';
export interface FlopAct {
  a: FlopActKind;
  bb?: number; // bet / raise-to amount on the flop, in bb
  pct?: number; // bets only: percent of the pot
}
export interface FlopNode {
  /** a = first to act (OOP), b = IP after a check, c<pct> = OOP facing an IP bet after checking, d<pct> = IP facing an OOP lead */
  id: string;
  p: FlopSide; // player to act
  pot: number; // bb, before the current bet
  call: number; // bb to call
  acts: FlopAct[];
  agg: number[]; // whole-range frequency of each action (integer percent, sums to 100)
  /** per combo (spotCombos order of player p), acts.length integer percents summing to 100 */
  f: number[];
  /** c-nodes only: percent of each combo that reaches this node (i.e. checked first) */
  r?: number[];
}
export interface FlopSpot {
  flop: string; // "As7h2d"
  expl: number; // exploitability, percent of the pot
  nodes: FlopNode[];
}
export interface FlopGtoData {
  v: 1;
  id: string; // e.g. "btn-bb"
  type: 'srp' | '3bet';
  oop: string;
  ip: string;
  opener: string;
  threeBettor?: string;
  openSize: number;
  threeBetSize?: number;
  pot: number; // bb at the flop
  stack: number; // effective stack behind at the flop, bb
  ranges: { oop: number[]; ip: number[] }; // 169 preflop weights in percent (CLASSES order)
  combos: { oop: number; ip: number };
  bbChips: number;
  spots: FlopSpot[];
}
export interface FlopGtoIndex {
  v: 1;
  settings: Record<string, string>;
  scenarios: {
    id: string; file: string; type: 'srp' | '3bet'; oop: string; ip: string; flops: number; bytes: number;
    exploitability: { median: number; max: number } | null;
  }[];
}

export const FLOP_GTO_SOURCE = '솔버 계산 (postflop-solver, 캐시 6링 100BB, 레이크 없음)';
export const FLOP_GTO_SCENARIOS = ['btn-bb', 'co-bb', 'utg-bb', 'sb-bb', 'btn3b-co', 'bb3b-btn'] as const;

export type FlopNodeKind = 'first' | 'vsCheck' | 'vsCbet' | 'vsLead';
export const FLOP_NODE_INFO: Record<FlopNodeKind, { label: string; desc: string }> = {
  first: { label: '먼저 액션', desc: '플랍에서 먼저 결정: 체크 또는 베팅' },
  vsCheck: { label: '상대가 체크했을 때', desc: '상대가 체크: 체크 또는 베팅' },
  vsCbet: { label: '체크 후 베팅 받았을 때', desc: '내가 체크했는데 상대가 베팅: 폴드 / 콜 / 레이즈' },
  vsLead: { label: '먼저 베팅 받았을 때', desc: '상대가 먼저 베팅: 폴드 / 콜 / 레이즈' },
};
export const nodeKind = (id: string): FlopNodeKind =>
  id === 'a' ? 'first' : id === 'b' ? 'vsCheck' : id[0] === 'c' ? 'vsCbet' : 'vsLead';

// ------------------------------------------------------------------ combos

const RANKS = '23456789TJQKA';
const SOLVER_SUITS = 'cdhs'; // solver card id = 4 * rank + suit (c, d, h, s)
const cardStr = (id: number) => RANKS[id >> 2]! + SOLVER_SUITS[id & 3]!;
const cardId = (c: string) => RANKS.indexOf(c[0]!) * 4 + SOLVER_SUITS.indexOf(c[1]!);

/** Hand class ("AKs", "77", "T9o") of a combo string such as "AsKs". */
export function comboClass(combo: string): string {
  const a = combo.slice(0, 2), b = combo.slice(2, 4);
  const [x, y] = RANKS.indexOf(a[0]!) >= RANKS.indexOf(b[0]!) ? [a, b] : [b, a];
  if (x[0] === y[0]) return x[0]! + y[0]!;
  return x[0]! + y[0]! + (x[1] === y[1] ? 's' : 'o');
}

export const boardCards = (flop: string): Card[] => flop.match(/../g)!;

const comboCache = new WeakMap<FlopSpot, Partial<Record<FlopSide, string[]>>>();
/**
 * Combos of one player at a flop, in the order of the stored strategies:
 * for lo = 0..51, hi = lo+1..51 (solver card ids), skipping board cards and zero-weight hands.
 * Must match spotCombos() in scripts/flop-gto/build-data.mjs.
 */
export function spotCombos(data: FlopGtoData, spot: FlopSpot, side: FlopSide): string[] {
  let c = comboCache.get(spot);
  if (!c) comboCache.set(spot, (c = {}));
  const hit = c[side];
  if (hit) return hit;
  const dead = new Set(boardCards(spot.flop).map(cardId));
  const w = data.ranges[side];
  const out: string[] = [];
  for (let lo = 0; lo < 52; lo++)
    for (let hi = lo + 1; hi < 52; hi++) {
      if (dead.has(lo) || dead.has(hi)) continue;
      const combo = cardStr(hi) + cardStr(lo);
      if (w[CLASSES.indexOf(comboClass(combo))]! > 0) out.push(combo);
    }
  c[side] = out;
  return out;
}

export interface FlopHand {
  i: number; // index in spotCombos
  combo: string;
  cls: string;
  fr: number[]; // 0..1 per action
  weight: number; // preflop weight 0..1
  reach: number; // share of this combo that gets to the node, 0..1
}
/** Every combo of the acting player at a node with its strategy. */
export function nodeHands(data: FlopGtoData, spot: FlopSpot, node: FlopNode): FlopHand[] {
  const combos = spotCombos(data, spot, node.p);
  const n = node.acts.length;
  return combos.map((combo, i) => {
    const cls = comboClass(combo);
    return {
      i, combo, cls,
      fr: node.f.slice(i * n, i * n + n).map((x) => x / 100),
      weight: data.ranges[node.p][CLASSES.indexOf(cls)]! / 100,
      reach: node.r ? node.r[i]! / 100 : 1,
    };
  });
}

// ------------------------------------------------------------------ labels

const SUIT_SYM: Record<string, string> = { s: '♠', h: '♥', d: '♦', c: '♣' };
export const prettyCards = (cards: string): string => (cards.match(/../g) ?? []).map((c) => c[0] + SUIT_SYM[c[1]!]!).join('');

const fmtBb = (x: number) => `${Math.round(x * 100) / 100}BB`;

export function actKey(a: FlopAct): string {
  return a.a === 'bet' ? `bet${a.pct}` : a.a;
}
export function actLabel(a: FlopAct): string {
  switch (a.a) {
    case 'fold': return '폴드';
    case 'check': return '체크';
    case 'call': return '콜';
    case 'bet': return `베팅 ${a.pct}% (${fmtBb(a.bb!)})`;
    case 'raise': return `레이즈 ${fmtBb(a.bb!)}`;
    case 'allin': return `올인 (${fmtBb(a.bb!)})`;
  }
}

export function scenarioLabel(d: Pick<FlopGtoData, 'type' | 'opener' | 'oop' | 'ip' | 'threeBettor'>): string {
  if (d.type === '3bet') {
    const caller = d.threeBettor === d.oop ? d.ip : d.oop;
    return `${d.threeBettor} 3벳 vs ${caller} (3벳 팟)`;
  }
  const caller = d.opener === d.oop ? d.ip : d.oop;
  return `${d.opener} 오픈 vs ${caller} 콜 (싱글 레이즈 팟)`;
}

/** Preflop action in words, e.g. "BTN 2.5BB 오픈, BB 콜". */
export function preflopLine(d: FlopGtoData): string {
  const open = `${d.opener} ${fmtBb(d.openSize)} 오픈`;
  if (d.type === '3bet') return `${open}, ${d.threeBettor} ${fmtBb(d.threeBetSize!)} 3벳, ${d.opener} 콜`;
  const caller = d.opener === d.oop ? d.ip : d.oop;
  return `${open}, ${caller} 콜`;
}

/** The whole line up to the decision, e.g. "BTN 2.5BB 오픈, BB 콜 → 플랍 K♠7♦2♣, BB 체크". */
export function describeLine(d: FlopGtoData, spot: FlopSpot, node: FlopNode): string {
  const head = `${preflopLine(d)} → 플랍 ${prettyCards(spot.flop)}`;
  const pct = Number(node.id.slice(1));
  switch (nodeKind(node.id)) {
    case 'first': return head;
    case 'vsCheck': return `${head}, ${d.oop} 체크`;
    case 'vsCbet': return `${head}, ${d.oop} 체크, ${d.ip} ${fmtBb(node.call)} 베팅 (${pct}%)`;
    case 'vsLead': return `${head}, ${d.oop} ${fmtBb(node.call)} 베팅 (${pct}%)`;
  }
}

// ------------------------------------------------------------------ picking instructive hands

const top = (fr: number[]) => Math.max(...fr);
const dominant = (fr: number[]) => fr.indexOf(top(fr));

/** Same-type classes one rank apart (like the preflop quiz): AQs ~ AKs, AJs, KQs; 77 ~ 88, 66. */
function classNeighbours(cls: string): string[] {
  const r1 = RANKS.indexOf(cls[0]!), r2 = RANKS.indexOf(cls[1]!);
  const t = cls[2] ?? '';
  const out: string[] = [];
  const mk = (a: number, b: number) => {
    if (a < 0 || b < 0 || a > 12 || b > 12) return;
    if (!t && a === b) out.push(RANKS[a]! + RANKS[b]!);
    else if (t && a > b) out.push(RANKS[a]! + RANKS[b]! + t);
  };
  if (!t) { mk(r1 + 1, r1 + 1); mk(r1 - 1, r1 - 1); }
  else { mk(r1, r2 + 1); mk(r1, r2 - 1); mk(r1 + 1, r2); mk(r1 - 1, r2); }
  return out;
}

/** Made hands so strong that a near-pure answer teaches nothing (sets, straights, flushes, two pair with both cards). */
export function isMonster(combo: string, flop: string): boolean {
  const board = boardCards(flop);
  const cat = categoryOfScore(evalFast([...board, combo.slice(0, 2), combo.slice(2, 4)]));
  if (cat >= 3) return true;
  const boardPaired = new Set(board.map((c) => c[0])).size < 3;
  return cat === 2 && !boardPaired;
}

/** Combos must reach the node at least this often to be asked (they really are in this spot). */
const MIN_REACH = 0.25;
const MIN_WEIGHT = 0.25;

const instructiveCache = new WeakMap<FlopNode, FlopHand[]>();
/**
 * Hands worth asking at a node: mixed strategies (top action < 90%), or near-pure hands whose answer
 * differs from a similar holding (same class with other suits, or a class one rank apart).
 * Near-pure monsters (sets, straights, ...) and hands that rarely get here are skipped.
 */
export function instructiveHands(d: FlopGtoData, spot: FlopSpot, node: FlopNode): FlopHand[] {
  const hit = instructiveCache.get(node);
  if (hit) return hit;
  const hands = nodeHands(d, spot, node).filter((h) => h.reach >= MIN_REACH && h.weight >= MIN_WEIGHT);
  const byClass = new Map<string, FlopHand[]>();
  for (const h of hands) {
    const l = byClass.get(h.cls);
    if (l) l.push(h);
    else byClass.set(h.cls, [h]);
  }
  const out = hands.filter((h) => {
    if (top(h.fr) < 0.9) return true;
    if (isMonster(h.combo, spot.flop)) return false;
    const dom = dominant(h.fr);
    const similar = [...(byClass.get(h.cls) ?? []), ...classNeighbours(h.cls).flatMap((c) => byClass.get(c) ?? [])];
    return similar.some((o) => o !== h && dominant(o.fr) !== dom && top(o.fr) >= 0.6);
  });
  instructiveCache.set(node, out);
  return out;
}

// ------------------------------------------------------------------ quiz

export interface FlopGtoOption { key: string; label: string; a: FlopActKind; bb?: number }
export interface FlopGtoQuiz {
  id: string;
  category: 'flopgto';
  scenario: string;
  scenarioLabel: string;
  type: 'srp' | '3bet';
  flop: string;
  nodeId: string;
  kind: FlopNodeKind;
  level: QuizLevel;
  hero: string; // position
  heroSide: FlopSide;
  villain: string;
  board: Card[];
  hole: Card[]; // the exact combo whose strategy is stored (suits matter)
  combo: string;
  cls: string;
  line: string; // Korean description of the action so far
  pot: number; // bb, before the bet faced
  toCall: number; // bb
  stack: number; // effective stack behind at the start of the flop, bb
  options: FlopGtoOption[];
  freqs: Record<string, number>; // option key -> solver frequency 0..1
  best: string;
  agg: Record<string, number>; // whole-range frequencies 0..1 at this node
  expl: number; // percent of pot
  source: string;
  solver: true;
}

export interface FlopGtoFilter {
  scenarios?: string[];
  kinds?: FlopNodeKind[];
  levels?: QuizLevel[];
}

const pick = <T,>(a: T[], rand: () => number) => a[Math.floor(rand() * a.length)]!;

/** Builds the quiz for one combo at one node (exported for tests and for reviewing a specific hand). */
export function flopQuizFor(d: FlopGtoData, spot: FlopSpot, node: FlopNode, h: FlopHand, id = ''): FlopGtoQuiz {
  const options = node.acts.map((a) => ({ key: actKey(a), label: actLabel(a), a: a.a, ...(a.bb ? { bb: a.bb } : {}) }));
  const bestIdx = dominant(h.fr);
  const heroSide = node.p;
  return {
    id, category: 'flopgto', scenario: d.id, scenarioLabel: scenarioLabel(d), type: d.type,
    flop: spot.flop, nodeId: node.id, kind: nodeKind(node.id), level: pfLevel(top(h.fr)),
    hero: heroSide === 'oop' ? d.oop : d.ip, heroSide, villain: heroSide === 'oop' ? d.ip : d.oop,
    board: boardCards(spot.flop), hole: [h.combo.slice(0, 2), h.combo.slice(2, 4)], combo: h.combo, cls: h.cls,
    line: describeLine(d, spot, node), pot: node.pot, toCall: node.call, stack: d.stack,
    options,
    freqs: Object.fromEntries(options.map((o, k) => [o.key, h.fr[k]!])),
    best: options[bestIdx]!.key,
    agg: Object.fromEntries(options.map((o, k) => [o.key, node.agg[k]! / 100])),
    expl: spot.expl, source: FLOP_GTO_SOURCE, solver: true,
  };
}

/**
 * One question: a scenario, a flop, a decision node and an instructive combo of the acting player.
 * `data` is one or more loaded scenario files. The node type is chosen first so the less common nodes
 * (leads) are not drowned out; the combo is drawn by how often it really reaches the node.
 */
export function generateFlopGtoQuiz(
  data: FlopGtoData | FlopGtoData[],
  rand: () => number = Math.random,
  filter: FlopGtoFilter = {},
): FlopGtoQuiz {
  const sets = (Array.isArray(data) ? data : [data]).filter(
    (d) => d.spots.length && (!filter.scenarios?.length || filter.scenarios.includes(d.id)),
  );
  if (!sets.length) throw new Error('이 조건에 맞는 플랍 데이터가 없습니다');
  const kindOk = (k: FlopNodeKind) => !filter.kinds?.length || filter.kinds.includes(k);
  const levelOk = (l: QuizLevel) => !filter.levels?.length || filter.levels.includes(l);
  for (let attempt = 0; attempt < 300; attempt++) {
    const d = pick(sets, rand);
    const spot = pick(d.spots, rand);
    const kinds = [...new Set(spot.nodes.map((n) => nodeKind(n.id)))].filter(kindOk);
    if (!kinds.length) continue;
    const kind = pick(kinds, rand);
    const node = pick(spot.nodes.filter((n) => nodeKind(n.id) === kind), rand);
    const hands = instructiveHands(d, spot, node).filter((h) => levelOk(pfLevel(top(h.fr))));
    if (!hands.length) continue;
    const tot = hands.reduce((t, h) => t + h.weight * h.reach, 0);
    let x = rand() * tot, h = hands[0]!;
    for (const k of hands) if ((x -= k.weight * k.reach) <= 0) { h = k; break; }
    return flopQuizFor(d, spot, node, h, Math.floor(rand() * 1e9).toString(36));
  }
  throw new Error('출제할 핸드가 없습니다');
}

/** Same rule as the preflop quiz: best = most frequent (or ≥50%), ok = played ≥15%, else a mistake. */
export const flopGtoVerdict = (q: Pick<FlopGtoQuiz, 'freqs' | 'best'>, answer: string): PfVerdict => pfVerdict(q, answer);
