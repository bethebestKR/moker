// Pure helpers for the approximate preflop model (scripts/gen-preflop.mjs -> web/public/charts/preflop-model.json).
// No imports on purpose: Node runs this file directly from the generator (type stripping only), and the
// tests import it too, so the sizing / EQR rules live in exactly one place.
//
// This is a MODEL, not a solver output: see the header of scripts/gen-preflop.mjs for the game tree and
// the assumptions. Everything here is a plain number rule that is easy to read and to change.

export type ModelGame = 'cash' | 'mtt';

export interface ModelSpot {
  game: ModelGame;
  players: number;
  stack: number; // effective stack in bb (bets are capped at stack - ante, the ante comes out of the stack)
  ante: number; // per player, bb
}

/** Every table the generator solves. */
export const MODEL_SPOTS: ModelSpot[] = [
  { game: 'cash', players: 6, stack: 100, ante: 0 },
  { game: 'cash', players: 8, stack: 100, ante: 0 },
  { game: 'mtt', players: 6, stack: 40, ante: 0.125 },
  { game: 'mtt', players: 8, stack: 40, ante: 0.125 },
  { game: 'mtt', players: 9, stack: 40, ante: 0.125 },
];

export const MODEL_SOURCE: Record<ModelGame, string> = {
  cash: 'Moker 근사 모델 (에퀴티 실현율 기반, 솔버 아님)',
  mtt: 'Moker 근사 모델 (에퀴티 실현율 기반, 칩EV·ICM 미반영, 솔버 아님)',
};

const NON_BLIND: Record<number, string[]> = {
  4: ['UTG', 'HJ', 'CO', 'BTN'],
  5: ['UTG', 'LJ', 'HJ', 'CO', 'BTN'],
  6: ['UTG', 'UTG+1', 'LJ', 'HJ', 'CO', 'BTN'],
  7: ['UTG', 'UTG+1', 'UTG+2', 'LJ', 'HJ', 'CO', 'BTN'],
};
/** Same names and order as positionNames() in pushfold.ts (preflop acting order). */
export function seatNames(players: number): string[] {
  return [...NON_BLIND[players - 2]!, 'SB', 'BB'];
}

/** Blind posted by preflop seat index i (antes are handled separately as dead money). */
export const blindOf = (players: number, i: number) => (i === players - 2 ? 0.5 : i === players - 1 ? 1 : 0);

/**
 * Postflop the blinds act first, then the other seats in preflop order, so the later preflop seat is in
 * position unless it is a blind. Returns true when the opener (seat i) is in position against seat j > i.
 */
export function openerInPosition(players: number, i: number, j: number): boolean {
  const sb = players - 2;
  if (i === sb) return false; // SB vs BB: BB has position
  return j >= sb; // a non-blind opener has position on the blinds, not on later non-blind seats
}

const r1 = (x: number) => Math.round(x * 10) / 10;
const r05 = (x: number) => Math.round(x * 2) / 2;

export interface ModelSizes {
  open: number; // raise-to, bb
  threeBet: number;
  fourBet: number; // equals allIn when the 4-bet is a shove
  allIn: number; // biggest possible bet (stack - ante)
  fourBetIsAllIn: boolean;
}

/**
 * Bet sizes for opener seat i and defender seat j.
 * Open: cash 2.5bb (SB 3bb), mtt 2.2bb (SB 2.5bb).
 * 3-bet: 3x the open in position, 4x out of position. 4-bet: 2.3x the 3-bet. 5-bet: all-in.
 * When a 4-bet would commit more than 40% of the stack (40bb tournament, out-of-position 3-bets) it is an
 * all-in instead, because a 4-bet-fold at that depth is not a real option.
 */
export function modelSizes(s: ModelSpot, i: number, j: number): ModelSizes {
  const round = s.game === 'cash' ? r05 : r1;
  const sb = i === s.players - 2;
  const open = s.game === 'cash' ? (sb ? 3 : 2.5) : sb ? 2.5 : 2.2;
  const defIP = !openerInPosition(s.players, i, j);
  const threeBet = round(open * (defIP ? 3 : 4));
  const allIn = s.stack - s.ante;
  let fourBet = round(threeBet * 2.3);
  const fourBetIsAllIn = fourBet > 0.4 * s.stack;
  if (fourBetIsAllIn) fourBet = allIn;
  return { open, threeBet, fourBet, allIn, fourBetIsAllIn };
}

// ------------------------------------------------------------------ equity realisation (EQR)

export type PotType = 'srp' | '3bp' | '4bp';

/**
 * Base EQR by pot type and position, how strongly the hand-class adjustment applies (kIp / kOop), and the
 * equity power used by realisedShare(). Lower SPR (3-bet and 4-bet pots) -> everything closer to 1 and hand
 * class matters less. Tuned by hand so that cash 6-max 100bb lands near well-known solver ballparks
 * (see tests/preflop-model.test.ts); nothing is fitted to any solver's output.
 */
export const EQR_BASE: Record<PotType, { ip: number; oop: number; kIp: number; kOop: number; power: number }> = {
  srp: { ip: 1.0, oop: 0.8, kIp: 1.0, kOop: 2.2, power: 1.2 },
  '3bp': { ip: 1.0, oop: 0.9, kIp: 0.7, kOop: 1.1, power: 1.12 },
  '4bp': { ip: 1.0, oop: 0.96, kIp: 0.3, kOop: 0.4, power: 1.05 },
};

/**
 * Multiway risk after a cold call (the defender calls and players are still to act behind):
 * each of them enters with probability MULTIWAY_ALPHA x (how often they continue against this opener
 * heads-up), and an entrant takes MULTIWAY_SHARE of the pot. See updateMultiway() in gen-preflop.mjs.
 */
export const MULTIWAY_ALPHA = 1;
export const MULTIWAY_SHARE = 0.38;

const RANKS = '23456789TJQKA';

/**
 * Hand-class playability adjustment m (a fraction, around 0): suited and connected hands realise more of
 * their equity, offsuit trash less, pairs and broadways a bit above average. eqr() scales m by kIp / kOop,
 * so e.g. in a single-raised pot 72o realises ~0.75x OOP and 54s ~1.3x OOP relative to the base.
 * In the spirit of published EQR tables, not fitted to any solver.
 */
export function playability(cls: string): number {
  const hi = RANKS.indexOf(cls[0]!), lo = RANKS.indexOf(cls[1]!);
  if (hi === lo) return lo >= 8 ? 0.05 : 0.04; // pairs: sets / overpairs win big pots
  let m = 0;
  const suited = cls[2] === 's';
  const gap = hi === 12 && lo <= 3 ? 3 - lo : hi - lo - 1; // A2-A5 count as wheel connectors
  if (suited) m += 0.08;
  m += gap === 0 ? 0.05 : gap === 1 ? 0.03 : gap === 2 ? 0.01 : gap === 3 ? -0.01 : -0.04;
  if (lo >= 8) m += 0.02; // both broadway
  if (hi === 12) m += 0.02; // ace blocker / nut potential
  if (!suited) {
    if (lo < 8) m -= 0.05; // offsuit with a non-broadway kicker
    if (hi < 8) m -= 0.03; // offsuit without any broadway card
  }
  return m;
}

/** EQR multiplier for a hand class (before the zero-sum normalisation at the leaf). */
export function eqr(cls: string, pot: PotType, inPosition: boolean): number {
  const b = EQR_BASE[pot];
  const k = inPosition ? b.kIp : b.kOop; // out of position, playability matters more
  return (inPosition ? b.ip : b.oop) * Math.max(0.3, 1 + k * playability(cls));
}

/**
 * Zero-sum realised share of the pot: e^g*Ra / (e^g*Ra + (1-e)^g*Rb).
 * The power g > 1 (EQR_BASE[pot].power) lets the equity favourite realise more than its raw equity (it wins
 * the bigger pots and folds the opponent out), the underdog less; g = 1 for all-ins.
 */
export function realisedShare(eq: number, ra: number, rb: number, power = 1): number {
  const x = eq ** power * ra, y = (1 - eq) ** power * rb;
  return x + y > 0 ? x / (x + y) : 0.5;
}

// ------------------------------------------------------------------ chart ids / output helpers

/** Chart id with only [\w-] characters ('+' becomes 'p'). */
export function modelChartId(s: ModelSpot, scenario: 'rfi' | 'vsOpen' | 'vs3bet', hero: string, villain?: string): string {
  const p = (x: string) => x.replace(/\+/g, 'p');
  return ['model', s.game, s.players, scenario, p(hero), ...(villain ? [p(villain)] : []), s.stack].join('-');
}

/**
 * Probabilities (0..1) of the non-fold actions of one hand -> integer percents with sum <= 100.
 * Tiny frequencies (< 1.5%) are dropped and near-pure strategies (> 98.5%) are made pure so charts read cleanly.
 */
export function toIntPercents(ps: number[]): number[] {
  const p = ps.map((x) => (x < 0.015 ? 0 : x));
  const fold = Math.max(0, 1 - p.reduce((a, b) => a + b, 0));
  if (fold < 0.015) {
    const s = p.reduce((a, b) => a + b, 0);
    for (let k = 0; k < p.length; k++) p[k] = s > 0 ? p[k]! / s : 0;
  }
  const out = p.map((x) => Math.round(x * 100));
  let sum = out.reduce((a, b) => a + b, 0);
  while (sum > 100) {
    const k = out.indexOf(Math.max(...out));
    out[k]!--;
    sum--;
  }
  return out;
}
