// Offline dealer mode: the app only shuffles, deals and reveals cards.
// Chips and betting happen at the real table. Pure, JSON-serialisable state.
import { evaluate, freshDeck, secureRandom, shuffle, type Card } from './cards';

export interface DPlayer {
  userId: string;
  name: string;
}

export interface DHand {
  no: number;
  deck: Card[];
  /** players dealt into this hand, in dealing order (left of the button first) */
  order: string[];
  holes: Record<string, Card[]>;
  board: Card[];
  /** 0 preflop, 1 flop, 2 turn, 3 river */
  street: 0 | 1 | 2 | 3;
  folded: string[];
  revealed: string[];
  dealerSeat: number;
}

export interface DealerState {
  id: string;
  name: string;
  hostId: string;
  hostName: string;
  seats: (DPlayer | null)[];
  dealerSeat: number;
  handNo: number;
  hand: DHand | null;
  closed: boolean;
}

export const DEALER_MAX_SEATS = 10;
export const STREET_NAMES = ['프리플랍', '플랍', '턴', '리버'] as const;

export function newDealerRoom(id: string, name: string, hostId: string, hostName: string, maxSeats = DEALER_MAX_SEATS): DealerState {
  return { id, name, hostId, hostName, seats: Array(maxSeats).fill(null), dealerSeat: -1, handNo: 0, hand: null, closed: false };
}

export const seatOf = (s: DealerState, userId: string) => s.seats.findIndex((p) => p?.userId === userId);
const inHand = (s: DealerState, userId: string) => !!s.hand?.holes[userId];
export const handOver = (h: DHand) => h.order.filter((u) => !h.folded.includes(u)).length <= 1;

export function sit(s: DealerState, userId: string, name: string, seat: number): string | null {
  if (s.closed) return '종료된 방입니다';
  if (!Number.isInteger(seat) || seat < 0 || seat >= s.seats.length) return '잘못된 자리입니다';
  if (s.seats[seat]) return '이미 누가 앉은 자리입니다';
  const cur = seatOf(s, userId);
  if (cur >= 0) {
    if (inHand(s, userId) && !s.hand!.folded.includes(userId)) return '핸드 중에는 자리를 옮길 수 없습니다';
    s.seats[cur] = null;
  }
  s.seats[seat] = { userId, name };
  return null;
}

export function stand(s: DealerState, userId: string): string | null {
  const cur = seatOf(s, userId);
  if (cur < 0) return null;
  if (inHand(s, userId)) fold(s, userId);
  s.seats[cur] = null;
  return null;
}

function nextOccupied(s: DealerState, from: number): number {
  const n = s.seats.length;
  for (let i = 1; i <= n; i++) {
    const k = (((from + i) % n) + n) % n;
    if (s.seats[k]) return k;
  }
  return -1;
}

/** Shuffle a fresh deck and deal two cards to every seated player, one at a time from left of the button. */
export function deal(s: DealerState, rand: () => number = secureRandom): string | null {
  if (s.closed) return '종료된 방입니다';
  const seated = s.seats.filter(Boolean).length;
  if (seated < 2) return '2명 이상 앉아야 딜링할 수 있습니다';
  const button = nextOccupied(s, s.dealerSeat < 0 ? -1 : s.dealerSeat);
  s.dealerSeat = button;
  const order: string[] = [];
  for (let k = nextOccupied(s, button); order.length < seated; k = nextOccupied(s, k)) order.push(s.seats[k]!.userId);
  const deck = shuffle(freshDeck(), rand);
  const holes: Record<string, Card[]> = {};
  for (const u of order) holes[u] = [];
  for (let round = 0; round < 2; round++) for (const u of order) holes[u]!.push(deck.pop()!);
  s.handNo += 1;
  s.hand = { no: s.handNo, deck, order, holes, board: [], street: 0, folded: [], revealed: [], dealerSeat: button };
  return null;
}

/** Burn one card and open the next street: flop (3), turn (1), river (1). */
export function nextStreet(s: DealerState): string | null {
  const h = s.hand;
  if (!h) return '먼저 카드를 나눠 주세요';
  if (h.street >= 3) return '리버까지 모두 열렸습니다';
  h.deck.pop(); // burn
  const count = h.street === 0 ? 3 : 1;
  for (let i = 0; i < count; i++) h.board.push(h.deck.pop()!);
  h.street = (h.street + 1) as DHand['street'];
  return null;
}

export function fold(s: DealerState, userId: string): string | null {
  const h = s.hand;
  if (!h || !h.holes[userId]) return '이번 핸드에 참여하지 않았습니다';
  if (!h.folded.includes(userId)) h.folded.push(userId);
  h.revealed = h.revealed.filter((u) => u !== userId);
  return null;
}

export function reveal(s: DealerState, userId: string): string | null {
  const h = s.hand;
  if (!h || !h.holes[userId]) return '이번 핸드에 참여하지 않았습니다';
  if (h.folded.includes(userId)) return '폴드한 카드는 공개할 수 없습니다';
  if (!h.revealed.includes(userId)) h.revealed.push(userId);
  return null;
}

export interface DealerResult {
  /** winners among players who revealed (or the last player left) */
  winners: string[];
  byFold: boolean;
  /** hand descriptions per revealed player (only once the river is out) */
  hands: Record<string, { name: string; best: Card[]; score: number }>;
}

/** Winner only once the board is complete (or everyone else folded); only revealed hands count. */
export function result(s: DealerState): DealerResult | null {
  const h = s.hand;
  if (!h) return null;
  const live = h.order.filter((u) => !h.folded.includes(u));
  if (live.length === 1) return { winners: live, byFold: true, hands: {} };
  if (h.street < 3) return null;
  const hands: DealerResult['hands'] = {};
  for (const u of h.revealed) {
    const v = evaluate([...h.holes[u]!, ...h.board]);
    hands[u] = { name: v.name, best: v.best, score: v.score };
  }
  const shown = Object.keys(hands);
  if (!shown.length) return { winners: [], byFold: false, hands };
  const top = Math.max(...shown.map((u) => hands[u]!.score));
  return { winners: shown.filter((u) => hands[u]!.score === top), byFold: false, hands };
}

// ------------------------------------------------------------------ view

export interface DealerSeatView {
  seat: number;
  userId: string;
  name: string;
  online: boolean;
  inHand: boolean;
  folded: boolean;
  revealed: boolean;
  cards: Card[] | null;
}

export interface DealerView {
  id: string;
  name: string;
  hostId: string;
  hostName: string;
  closed: boolean;
  maxSeats: number;
  handNo: number;
  dealerSeat: number;
  street: number;
  board: Card[];
  seats: (DealerSeatView | null)[];
  mySeat: number;
  myCards: Card[] | null;
  myFolded: boolean;
  myRevealed: boolean;
  result: DealerResult | null;
  watchers: number;
}

export function dealerView(s: DealerState, userId: string, online: Set<string>, watchers: number): DealerView {
  const h = s.hand;
  const res = result(s);
  return {
    id: s.id,
    name: s.name,
    hostId: s.hostId,
    hostName: s.hostName,
    closed: s.closed,
    maxSeats: s.seats.length,
    handNo: s.handNo,
    dealerSeat: h ? h.dealerSeat : s.dealerSeat,
    street: h?.street ?? 0,
    board: h?.board ?? [],
    seats: s.seats.map((p, seat) => {
      if (!p) return null;
      const dealt = !!h?.holes[p.userId];
      const revealed = !!h?.revealed.includes(p.userId);
      return {
        seat,
        userId: p.userId,
        name: p.name,
        online: online.has(p.userId),
        inHand: dealt,
        folded: !!h?.folded.includes(p.userId),
        revealed,
        cards: revealed ? h!.holes[p.userId]! : null,
      };
    }),
    mySeat: seatOf(s, userId),
    myCards: h?.holes[userId] ?? null,
    myFolded: !!h?.folded.includes(userId),
    myRevealed: !!h?.revealed.includes(userId),
    result: res,
    watchers,
  };
}

export type DealerMsg =
  | { t: 'ping' }
  | { t: 'sit'; seat: number }
  | { t: 'stand' }
  | { t: 'deal' }
  | { t: 'street' }
  | { t: 'fold' }
  | { t: 'reveal' }
  | { t: 'close' };

export type DealerServerMsg = { t: 'state'; state: DealerView } | { t: 'error'; message: string } | { t: 'pong' };
