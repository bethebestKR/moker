import type { Card } from './cards';

export type Mode = 'cash' | 'tournament';
export type Street = 'preflop' | 'flop' | 'turn' | 'river' | 'showdown';

export interface BlindLevel {
  sb: number;
  bb: number;
  ante: number;
}

export interface TableConfig {
  name: string;
  mode: Mode;
  maxSeats: number; // 2..9
  actionTime: number; // seconds per decision
  timeBank: number; // extra seconds per player (per session / tournament)
  // cash
  sb: number;
  bb: number;
  minBuyIn: number;
  maxBuyIn: number;
  // tournament
  buyIn: number;
  startingStack: number;
  blindMode: 'manual' | 'timer'; // manual = host raises blinds with a button
  levelMinutes: number;
  levels: BlindLevel[];
  payouts: number[]; // percentages, e.g. [65, 35]
}

export type ActionType = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin';

export interface LoggedAction {
  seat: number;
  userId: string;
  name: string;
  street: Street;
  type: ActionType | 'sb' | 'bb' | 'ante' | 'timeout';
  amount: number; // chips put in by this action
  to: number; // player's total bet on this street after action
}

export interface PotWinner {
  seat: number;
  userId: string;
  name: string;
  amount: number;
  hand?: string;
}

export interface PotResult {
  amount: number;
  winners: PotWinner[];
}

export interface HandRecord {
  id: string;
  tableId: string;
  tableName: string;
  mode: Mode;
  handNo: number;
  startedAt: number;
  endedAt: number;
  sb: number;
  bb: number;
  ante: number;
  dealerSeat: number;
  players: {
    seat: number;
    userId: string;
    name: string;
    startStack: number;
    endStack: number;
    hole: Card[]; // stored for everyone; filtered on read
  }[];
  board: Card[];
  actions: LoggedAction[];
  pots: PotResult[];
  shown: Record<string, Card[]>; // userId -> revealed cards at showdown
}

export interface ClientSeat {
  seat: number;
  userId: string;
  name: string;
  stack: number;
  bet: number;
  folded: boolean;
  allIn: boolean;
  inHand: boolean;
  cards: (Card | null)[]; // null = face down
  sittingOut: boolean;
  connected: boolean;
  timeBank: number;
  lastAction: string | null;
  handName?: string;
  winner?: boolean;
  best?: Card[]; // best five cards for showdown winners (for highlighting)
  leaving?: boolean; // will leave / be removed after this hand
}

export interface LegalActions {
  fold: boolean;
  check: boolean;
  call: number; // 0 = cannot call
  raise: { min: number; max: number } | null; // "to" amounts
  isBet: boolean; // no bet yet on this street
}

export interface ClientState {
  tableId: string;
  config: TableConfig;
  hostId: string;
  hostName: string;
  status: 'waiting' | 'running' | 'finished' | 'closed';
  paused: boolean;
  serverNow: number;
  handNo: number;
  dealerSeat: number;
  seats: (ClientSeat | null)[];
  board: Card[];
  pot: number; // collected pots
  pots: number[]; // side pots breakdown (collected)
  street: Street | null;
  toAct: number | null;
  actionDeadline: number | null;
  usingTimeBank: boolean;
  currentBet: number;
  blinds: BlindLevel; // blinds for the NEXT hand (host changes apply here)
  handBlinds: BlindLevel | null; // blinds of the hand in progress
  me: {
    userId: string;
    seat: number | null;
    legal: LegalActions | null;
    pendingLeave: boolean;
  };
  tournament: {
    level: number;
    nextLevelAt: number | null;
    nextBlinds: BlindLevel | null;
    prizePool: number;
    entrants: number;
    playersLeft: number;
    results: { place: number; userId: string; name: string; prize: number }[];
  } | null;
  lastResult: { pots: PotResult[]; at: number } | null;
  log: string[];
}

export type ClientMsg =
  | { t: 'sit'; seat: number; buyIn?: number }
  | { t: 'act'; action: ActionType; amount?: number }
  | { t: 'leave' }
  | { t: 'sitout'; value: boolean }
  | { t: 'rebuy'; amount: number }
  | { t: 'start' }
  | { t: 'close' }
  | { t: 'host'; op: HostOp }
  | { t: 'ping' };

export type HostOp =
  | { k: 'levelUp' }
  | { k: 'levelDown' }
  | { k: 'setBlinds'; sb: number; bb: number; ante: number }
  | { k: 'pause'; value: boolean }
  | { k: 'setTimes'; actionTime: number; timeBank: number }
  | { k: 'setBuyIn'; minBuyIn: number; maxBuyIn: number }
  | { k: 'kick'; userId: string };

export type ServerMsg =
  | { t: 'state'; state: ClientState }
  | { t: 'error'; message: string }
  | { t: 'points'; points: number }
  | { t: 'pong' };

export const DEFAULT_LEVELS: BlindLevel[] = [
  { sb: 10, bb: 20, ante: 0 },
  { sb: 15, bb: 30, ante: 0 },
  { sb: 25, bb: 50, ante: 0 },
  { sb: 50, bb: 100, ante: 10 },
  { sb: 75, bb: 150, ante: 15 },
  { sb: 100, bb: 200, ante: 25 },
  { sb: 150, bb: 300, ante: 30 },
  { sb: 200, bb: 400, ante: 50 },
  { sb: 300, bb: 600, ante: 75 },
  { sb: 400, bb: 800, ante: 100 },
  { sb: 600, bb: 1200, ante: 150 },
  { sb: 800, bb: 1600, ante: 200 },
  { sb: 1000, bb: 2000, ante: 300 },
  { sb: 1500, bb: 3000, ante: 400 },
  { sb: 2000, bb: 4000, ante: 500 },
];

export function validateConfig(c: Partial<TableConfig>): TableConfig | string {
  const name = String(c.name ?? '').trim().slice(0, 30);
  if (!name) return '테이블 이름을 입력하세요';
  const mode = c.mode === 'tournament' ? 'tournament' : 'cash';
  const int = (v: unknown, lo: number, hi: number, d: number) => {
    const n = Math.floor(Number(v));
    if (!Number.isFinite(n)) return d;
    return Math.min(hi, Math.max(lo, n));
  };
  const maxSeats = int(c.maxSeats, 2, 9, 6);
  const actionTime = int(c.actionTime, 5, 120, 20);
  const timeBank = int(c.timeBank, 0, 300, 30);
  const sb = int(c.sb, 1, 1_000_000, 10);
  const bb = int(c.bb, sb, 2_000_000, sb * 2);
  const minBuyIn = int(c.minBuyIn, bb, 100_000_000, bb * 40);
  const maxBuyIn = int(c.maxBuyIn, minBuyIn, 100_000_000, bb * 100);
  const buyIn = int(c.buyIn, 0, 100_000_000, 1000);
  const startingStack = int(c.startingStack, 100, 100_000_000, 5000);
  const blindMode = c.blindMode === 'timer' ? 'timer' : 'manual';
  const levelMinutes = int(c.levelMinutes, 1, 120, 10);
  let levels = Array.isArray(c.levels) ? c.levels : DEFAULT_LEVELS;
  levels = levels
    .slice(0, 40)
    .map((l) => {
      const lsb = int(l?.sb, 1, 100_000_000, 10);
      return { sb: lsb, bb: int(l?.bb, lsb, 200_000_000, lsb * 2), ante: int(l?.ante, 0, 100_000_000, 0) };
    });
  if (levels.length === 0) levels = DEFAULT_LEVELS;
  let payouts = Array.isArray(c.payouts) ? c.payouts.map((p) => Math.max(0, Number(p) || 0)).slice(0, 9) : [65, 35];
  payouts = payouts.filter((p) => p > 0);
  const total = payouts.reduce((a, b) => a + b, 0);
  if (payouts.length === 0 || Math.abs(total - 100) > 0.01) return '상금 분배 비율의 합은 100%여야 합니다';
  return {
    name, mode, maxSeats, actionTime, timeBank, sb, bb, minBuyIn, maxBuyIn,
    buyIn, startingStack, blindMode, levelMinutes, levels, payouts,
  };
}
