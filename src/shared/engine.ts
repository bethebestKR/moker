import { type Card, evaluate, freshDeck, shuffle } from './cards';
import type { ActionType, LegalActions, LoggedAction, PotResult, Street } from './types';

/**
 * Pure, JSON-serialisable No-Limit Hold'em engine.
 * All functions mutate the passed GameState in place.
 */

export interface SeatState {
  seat: number;
  userId: string;
  name: string;
  stack: number;
  dealIn: boolean; // set by the table before each hand
  // per-hand
  inHand: boolean;
  folded: boolean;
  allIn: boolean;
  bet: number; // on current street
  contributed: number; // whole hand
  hole: Card[];
  acted: boolean;
  raiseSeen: number;
  startStack: number;
  lastAction: string | null;
  lastActBet?: number; // currentBet right after this player's last voluntary action (TDA 43 reopen check)
  postBB?: boolean; // newcomer posts a live big blind on their first hand
}

export interface HandState {
  handNo: number;
  sb: number;
  bb: number;
  ante: number;
  dealer: number;
  sbSeat: number;
  bbSeat: number;
  deck: Card[];
  board: Card[];
  street: Street;
  toAct: number | null;
  currentBet: number;
  minRaise: number;
  fullRaiseCount: number;
  actions: LoggedAction[];
  done: boolean;
  pots: PotResult[]; // filled at end
  collected: number[]; // pots collected from previous streets (display)
  shown: Record<number, Card[]>; // seat -> cards shown at showdown
  handNames: Record<number, string>;
  startedAt: number;
}

export interface GameState {
  maxSeats: number;
  seats: (SeatState | null)[];
  dealer: number;
  handNo: number;
  hand: HandState | null;
  lastSb?: number; // SB seat of the previous hand (button follows it)
  lastHeadsUp?: boolean;
}

export function newGame(maxSeats: number): GameState {
  return { maxSeats, seats: Array(maxSeats).fill(null), dealer: -1, handNo: 0, hand: null };
}

export function makeSeat(seat: number, userId: string, name: string, stack: number): SeatState {
  return {
    seat, userId, name, stack, dealIn: true,
    inHand: false, folded: false, allIn: false, bet: 0, contributed: 0, hole: [],
    acted: false, raiseSeen: 0, startStack: stack, lastAction: null,
  };
}

function nextSeat(gs: GameState, from: number, pred: (s: SeatState) => boolean): number {
  for (let i = 1; i <= gs.maxSeats; i++) {
    const idx = (from + i) % gs.maxSeats;
    const s = gs.seats[idx];
    if (s && pred(s)) return idx;
  }
  return -1;
}

const canAct = (s: SeatState) => s.inHand && !s.folded && !s.allIn;
const live = (s: SeatState) => s.inHand && !s.folded;

export function eligibleCount(gs: GameState): number {
  return gs.seats.filter((s) => s && s.dealIn && s.stack > 0).length;
}

function log(h: HandState, s: SeatState, type: LoggedAction['type'], amount: number) {
  h.actions.push({ seat: s.seat, userId: s.userId, name: s.name, street: h.street, type, amount, to: s.bet });
}

function put(s: SeatState, amount: number): number {
  const a = Math.min(amount, s.stack);
  s.stack -= a;
  s.bet += a;
  s.contributed += a;
  if (s.stack === 0) s.allIn = true;
  return a;
}

/** Start a new hand. Returns false if fewer than 2 players can be dealt. */
export function startHand(
  gs: GameState,
  blinds: { sb: number; bb: number; ante: number },
  rand: () => number,
  now = Date.now(),
): boolean {
  for (const s of gs.seats) {
    if (!s) continue;
    s.inHand = s.dealIn && s.stack > 0;
    s.folded = false;
    s.allIn = false;
    s.bet = 0;
    s.contributed = 0;
    s.hole = [];
    s.acted = false;
    s.raiseSeen = 0;
    s.startStack = s.stack;
    s.lastAction = null;
    s.lastActBet = 0;
  }
  const players = gs.seats.filter((s): s is SeatState => !!s && s.inHand);
  if (players.length < 2) {
    for (const s of players) s.inHand = false;
    gs.hand = null;
    return false;
  }
  gs.handNo++;
  const headsUp = players.length === 2;
  // Button follows the previous small blind, so nobody pays the blinds twice when players join
  // (falls back to the next dealt seat after the previous button).
  const prevSb = gs.lastSb ?? -1;
  if (!headsUp && !gs.lastHeadsUp && prevSb >= 0 && gs.seats[prevSb]?.inHand && prevSb !== gs.dealer) gs.dealer = prevSb;
  else gs.dealer = nextSeat(gs, gs.dealer < 0 ? gs.maxSeats - 1 : gs.dealer, (s) => s.inHand);
  const sbSeat = headsUp ? gs.dealer : nextSeat(gs, gs.dealer, (s) => s.inHand);
  const bbSeat = nextSeat(gs, sbSeat, (s) => s.inHand);

  const h: HandState = {
    handNo: gs.handNo, sb: blinds.sb, bb: blinds.bb, ante: blinds.ante,
    dealer: gs.dealer, sbSeat, bbSeat,
    deck: shuffle(freshDeck(), rand), board: [], street: 'preflop',
    toAct: null, currentBet: blinds.bb, minRaise: blinds.bb, fullRaiseCount: 0,
    actions: [], done: false, pots: [], collected: [], shown: {}, handNames: {}, startedAt: now,
  };
  gs.hand = h;

  if (blinds.ante > 0) {
    for (const s of players) {
      const a = put(s, blinds.ante);
      log(h, s, 'ante', a);
      s.bet = 0; // antes go straight to the pot
    }
    h.collected = [players.reduce((a, s) => a + s.contributed, 0)];
  }
  const sbS = gs.seats[sbSeat]!;
  log(h, sbS, 'sb', put(sbS, blinds.sb));
  const bbS = gs.seats[bbSeat]!;
  log(h, bbS, 'bb', put(bbS, blinds.bb));
  gs.lastSb = sbSeat;
  gs.lastHeadsUp = headsUp;
  // newcomers post a live big blind (they then have the option like the BB)
  for (const p of players) {
    if (p.postBB && p.seat !== sbSeat && p.seat !== bbSeat) log(h, p, 'bb', put(p, blinds.bb));
    p.postBB = false;
  }

  // deal two cards each, starting left of the dealer
  for (let r = 0; r < 2; r++) {
    let idx = gs.dealer;
    for (let i = 0; i < players.length; i++) {
      idx = nextSeat(gs, idx, (s) => s.inHand);
      gs.seats[idx]!.hole.push(h.deck.pop()!);
    }
  }

  const first = nextSeat(gs, bbSeat, canAct);
  h.toAct = first === -1 ? null : first;
  advanceIfDone(gs);
  return true;
}

export function legalActions(gs: GameState, seat: number): LegalActions | null {
  const h = gs.hand;
  if (!h || h.done || h.toAct !== seat) return null;
  const s = gs.seats[seat]!;
  const toCall = Math.max(0, h.currentBet - s.bet);
  const call = Math.min(toCall, s.stack);
  const maxTo = s.bet + s.stack;
  const others = gs.seats.filter((o) => o && o.seat !== seat && canAct(o)).length;
  // betting is reopened by a full raise, or by several short all-ins that together reach a full raise (TDA 43)
  const reopened = !s.acted || s.raiseSeen < h.fullRaiseCount || h.currentBet - (s.lastActBet ?? 0) >= h.minRaise;
  let raise: LegalActions['raise'] = null;
  if (reopened && maxTo > h.currentBet && others > 0) {
    const minTo = h.currentBet === 0 ? Math.min(h.bb, maxTo) : Math.min(h.currentBet + h.minRaise, maxTo);
    raise = { min: minTo, max: maxTo };
  }
  return { fold: true, check: toCall === 0, call: toCall > 0 ? call : 0, raise, isBet: h.currentBet === 0 };
}

export type ActResult = { ok: true } | { ok: false; error: string };

export function act(gs: GameState, seat: number, type: ActionType, amount = 0, timeout = false): ActResult {
  const h = gs.hand;
  const legal = legalActions(gs, seat);
  if (!h || !legal) return { ok: false, error: '당신의 차례가 아닙니다' };
  const s = gs.seats[seat]!;
  amount = Number(amount);
  if (!Number.isFinite(amount)) return { ok: false, error: '금액이 올바르지 않습니다' };

  if (type === 'allin') {
    if (legal.raise) {
      type = 'raise';
      amount = legal.raise.max;
    } else if (legal.call > 0) type = 'call';
    else type = 'check';
  }
  if (type === 'bet') type = 'raise';
  if (type === 'call' && legal.call === 0) type = 'check';

  switch (type) {
    case 'fold':
      s.folded = true;
      s.lastAction = timeout ? '시간초과 폴드' : '폴드';
      log(h, s, timeout ? 'timeout' : 'fold', 0);
      break;
    case 'check':
      if (!legal.check) return { ok: false, error: '체크할 수 없습니다' };
      s.lastAction = '체크';
      log(h, s, 'check', 0);
      break;
    case 'call': {
      const a = put(s, legal.call);
      s.lastAction = s.allIn ? '올인' : '콜';
      log(h, s, s.allIn ? 'allin' : 'call', a);
      break;
    }
    case 'raise': {
      if (!legal.raise) return { ok: false, error: '레이즈할 수 없습니다' };
      let to = Math.floor(amount);
      if (to >= legal.raise.max) to = legal.raise.max;
      if (to < legal.raise.min) return { ok: false, error: `최소 ${legal.raise.min} 이상이어야 합니다` };
      const wasBet = h.currentBet === 0;
      const raiseSize = to - h.currentBet;
      const a = put(s, to - s.bet);
      if (raiseSize >= h.minRaise) {
        h.minRaise = raiseSize;
        h.fullRaiseCount++;
      }
      h.currentBet = Math.max(h.currentBet, s.bet);
      s.lastAction = s.allIn ? '올인' : wasBet ? '벳' : '레이즈';
      log(h, s, s.allIn ? 'allin' : wasBet ? 'bet' : 'raise', a);
      break;
    }
    default:
      return { ok: false, error: '알 수 없는 액션' };
  }
  s.acted = true;
  s.raiseSeen = h.fullRaiseCount;
  s.lastActBet = h.currentBet;
  const nxt = nextSeat(gs, seat, (o) => canAct(o) && (!o.acted || o.bet < h.currentBet));
  h.toAct = nxt === -1 ? null : nxt;
  advanceIfDone(gs);
  return { ok: true };
}

/** A player folds while it is not their turn (e.g. leaving the table). */
export function foldOutOfTurn(gs: GameState, seat: number) {
  const h = gs.hand;
  const s = gs.seats[seat];
  if (!h || h.done || !s || !s.inHand || s.folded) return;
  if (h.toAct === seat) {
    act(gs, seat, 'fold');
    return;
  }
  s.folded = true;
  s.lastAction = '폴드';
  log(h, s, 'fold', 0);
  advanceIfDone(gs);
}

function roundComplete(gs: GameState): boolean {
  const h = gs.hand!;
  const active = gs.seats.filter((s): s is SeatState => !!s && canAct(s));
  if (active.length === 0) return true;
  if (active.length === 1) {
    // nobody left who can respond: done once the last active player matches the biggest other bet
    // (e.g. SB vs a BB who is all-in for less than the SB: the excess is simply returned)
    const others = gs.seats.filter((s): s is SeatState => !!s && live(s) && s !== active[0]);
    const maxOther = Math.max(0, ...others.map((s) => s.bet));
    if (others.length > 0 && active[0].bet >= maxOther) return true;
  }
  return active.every((s) => s.acted && s.bet === h.currentBet);
}

function collectBets(gs: GameState) {
  const h = gs.hand!;
  for (const s of gs.seats) {
    if (!s) continue;
    s.bet = 0;
    s.acted = false;
    s.raiseSeen = 0;
    s.lastActBet = 0;
  }
  h.currentBet = 0;
  h.minRaise = h.bb;
  h.fullRaiseCount = 0;
  h.collected = buildPots(gs).map((p) => p.amount);
}

function dealStreet(h: HandState) {
  h.deck.pop(); // burn
  if (h.street === 'preflop') {
    h.board.push(h.deck.pop()!, h.deck.pop()!, h.deck.pop()!);
    h.street = 'flop';
  } else if (h.street === 'flop') {
    h.board.push(h.deck.pop()!);
    h.street = 'turn';
  } else if (h.street === 'turn') {
    h.board.push(h.deck.pop()!);
    h.street = 'river';
  }
}

function advanceIfDone(gs: GameState) {
  const h = gs.hand!;
  if (h.done) return;
  const liveSeats = gs.seats.filter((s): s is SeatState => !!s && live(s));
  if (liveSeats.length === 1) {
    finish(gs, false);
    return;
  }
  if (h.toAct !== null && !roundComplete(gs)) return;

  collectBets(gs);
  const active = gs.seats.filter((s) => s && canAct(s)).length;
  if (h.street === 'river' || active <= 1) {
    while (h.board.length < 5) dealStreet(h);
    finish(gs, true);
    return;
  }
  dealStreet(h);
  for (const s of gs.seats) if (s && s.inHand) s.lastAction = s.folded ? '폴드' : s.allIn ? '올인' : null;
  h.toAct = nextSeat(gs, h.dealer, canAct);
  if (h.toAct === -1) h.toAct = null;
  advanceIfDone(gs);
}

interface RawPot {
  amount: number;
  eligible: number[]; // seats
}

function buildPots(gs: GameState): RawPot[] {
  const rem = new Map<number, number>();
  for (const s of gs.seats) if (s && s.contributed > 0) rem.set(s.seat, s.contributed);
  const pots: RawPot[] = [];
  while (true) {
    const liveWithChips = [...rem.entries()].filter(([seat, v]) => v > 0 && live(gs.seats[seat]!));
    if (liveWithChips.length === 0) break;
    const level = Math.min(...liveWithChips.map(([, v]) => v));
    let amount = 0;
    for (const [seat, v] of rem) {
      const take = Math.min(v, level);
      amount += take;
      rem.set(seat, v - take);
    }
    const eligible = liveWithChips.map(([seat]) => seat);
    const last = pots[pots.length - 1];
    if (last && last.eligible.length === eligible.length && last.eligible.every((e) => eligible.includes(e))) last.amount += amount;
    else pots.push({ amount, eligible });
  }
  // dead money from folded players beyond the last live level
  const leftover = [...rem.values()].reduce((a, b) => a + b, 0);
  if (leftover > 0) {
    if (pots.length) pots[pots.length - 1].amount += leftover;
    else {
      // only folded players put chips in: everything goes to whoever is still live
      const eligible = gs.seats.filter((s): s is SeatState => !!s && live(s)).map((s) => s.seat);
      if (eligible.length) pots.push({ amount: leftover, eligible });
    }
  }
  return pots;
}

function finish(gs: GameState, showdown: boolean) {
  const h = gs.hand!;
  h.toAct = null;
  h.done = true;
  for (const s of gs.seats) if (s) s.bet = 0;
  const pots = buildPots(gs);
  h.collected = [];
  if (showdown) {
    h.street = 'showdown';
    for (const s of gs.seats) {
      if (s && live(s)) {
        h.shown[s.seat] = s.hole;
        h.handNames[s.seat] = evaluate([...s.hole, ...h.board]).name;
      }
    }
  }
  const results: PotResult[] = [];
  for (const pot of pots) {
    let winners: number[];
    if (pot.eligible.length === 1) winners = pot.eligible;
    else {
      const scores = pot.eligible.map((seat) => ({ seat, v: evaluate([...gs.seats[seat]!.hole, ...h.board]) }));
      const best = Math.max(...scores.map((x) => x.v.score));
      winners = scores.filter((x) => x.v.score === best).map((x) => x.seat);
    }
    // order winners from left of dealer for odd chips
    winners.sort((a, b) => ((a - h.dealer - 1 + gs.maxSeats) % gs.maxSeats) - ((b - h.dealer - 1 + gs.maxSeats) % gs.maxSeats));
    const share = Math.floor(pot.amount / winners.length);
    let odd = pot.amount - share * winners.length;
    const pr: PotResult = { amount: pot.amount, winners: [] };
    for (const w of winners) {
      const s = gs.seats[w]!;
      const amt = share + (odd > 0 ? 1 : 0);
      if (odd > 0) odd--;
      s.stack += amt;
      pr.winners.push({ seat: w, userId: s.userId, name: s.name, amount: amt, hand: showdown ? h.handNames[w] : undefined });
    }
    results.push(pr);
  }
  h.pots = results;
}

export function totalPot(gs: GameState): number {
  return gs.seats.reduce((a, s) => a + (s ? s.contributed : 0), 0);
}
