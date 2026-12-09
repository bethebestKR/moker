import { RANKS, evaluate, rankOf, suitOf, type Card } from './cards';
import type { HandRecord, Street } from './types';

/** Starting-hand class: "AA", "AKs", "AKo". */
export function startingClass(hole: Card[]): string {
  if (hole.length !== 2) return '';
  const [a, b] = [...hole].sort((x, y) => rankOf(y) - rankOf(x));
  if (a[0] === b[0]) return a[0] + b[0];
  return a[0] + b[0] + (suitOf(a) === suitOf(b) ? 's' : 'o');
}

/** All 169 classes in the conventional 13x13 grid order (row = first rank, col = second). */
export function startingGrid(): string[][] {
  const r = RANKS.split('').reverse(); // A..2
  return r.map((hi, i) => r.map((lo, j) => (i === j ? hi + lo : i < j ? hi + lo + 's' : lo + hi + 'o')));
}

export interface HandRowStats {
  pot: number;
  endStreet: Street;
  players: number;
  board: Card[];
  flopPaired: number;
  flopSuits: number; // distinct suits on the flop (1 = monotone), 0 if no flop
}

export interface PlayerRowStats {
  vpip: number;
  pfr: number;
  sawFlop: number;
  showdown: number;
  sdWin: number;
  cls: string;
  cat: number | null; // hand category at showdown
  best: Card[] | null; // best five at showdown
}

/** Derive per-hand and per-player statistics from a finished hand record. */
export function computeHandStats(rec: HandRecord): { hand: HandRowStats; players: Record<string, PlayerRowStats> } {
  const pot = rec.pots.reduce((a, p) => a + p.amount, 0);
  const showdown = Object.keys(rec.shown).length > 0;
  const last = rec.actions[rec.actions.length - 1];
  const endStreet: Street = showdown ? 'showdown' : last?.street ?? 'preflop';
  const flop = rec.board.slice(0, 3);
  const hand: HandRowStats = {
    pot, endStreet, players: rec.players.length, board: rec.board,
    flopPaired: flop.length === 3 && new Set(flop.map((c) => c[0])).size < 3 ? 1 : 0,
    flopSuits: flop.length === 3 ? new Set(flop.map((c) => c[1])).size : 0,
  };
  const winners = new Set(rec.pots.flatMap((p) => p.winners.map((w) => w.userId)));
  const players: Record<string, PlayerRowStats> = {};
  for (const p of rec.players) {
    const pre = rec.actions.filter((a) => a.userId === p.userId && a.street === 'preflop');
    const vpip = pre.some((a) => a.type === 'call' || a.type === 'raise' || a.type === 'bet' || a.type === 'allin') ? 1 : 0;
    const pfr = pre.some((a) => a.type === 'raise' || a.type === 'bet' || (a.type === 'allin' && a.to > rec.bb)) ? 1 : 0;
    const foldedPre = pre.some((a) => a.type === 'fold' || a.type === 'timeout');
    const shownCards = rec.shown[p.userId];
    let cat: number | null = null;
    let best: Card[] | null = null;
    if (shownCards && rec.board.length === 5) {
      const v = evaluate([...shownCards, ...rec.board]);
      cat = v.category;
      best = v.best;
    }
    players[p.userId] = {
      vpip, pfr,
      sawFlop: rec.board.length >= 3 && !foldedPre && (rec.actions.some((a) => a.street !== 'preflop') || showdown) ? 1 : 0,
      showdown: shownCards ? 1 : 0,
      sdWin: shownCards && winners.has(p.userId) ? 1 : 0,
      cls: startingClass(p.hole),
      cat, best,
    };
  }
  return { hand, players };
}

// ------------------------------------------------------------------ API contract: GET /api/admin/stats

export interface AdminStats {
  generatedAt: number;
  overview: {
    hands: number;
    users: number;
    activePlayers: number; // distinct users with at least one hand
    tables: number;
    openTables: number;
    tournaments: number; // finished tournaments
    totalPot: number;
    avgPot: number;
    maxPot: number;
    showdownRate: number; // 0..1
    avgPlayers: number;
    pointsInCirculation: number; // sum of user balances
    pointsGranted: number; // sum of admin grants (positive)
    pointsRevoked: number; // sum of admin deductions (absolute)
  };
  byMode: { mode: 'cash' | 'tournament'; hands: number; totalPot: number }[];
  endStreets: { street: Street; n: number }[];
  /** per card, 52 entries max; hole = dealt as hole card, board = on board, winning = in a showdown winner's best five */
  cards: { card: Card; hole: number; board: number; winning: number }[];
  /** per starting-hand class (up to 169). net = total result in BIG BLINDS (chips/bb, comparable across cash & tournament) */
  startingHands: { cls: string; dealt: number; won: number; net: number; vpip: number; showdowns: number; sdWins: number }[];
  /** showdown hand categories 0..8 (see CATEGORY_NAMES) */
  categories: { category: number; showdowns: number; wins: number }[];
  actions: { street: Street; type: string; n: number }[];
  boards: { flops: number; pairedFlops: number; monotone: number; twoTone: number; rainbow: number };
  players: {
    userId: string;
    username: string;
    points: number;
    hands: number;
    net: number; // cash games only, in points
    wins: number; // hands with net > 0
    vpip: number; // count
    pfr: number; // count
    sawFlop: number;
    showdowns: number;
    sdWins: number;
    biggestWin: number; // cash only
    biggestLoss: number; // cash only
    tourneys: number;
    tourneyWins: number;
    itm: number;
    prizes: number;
  }[];
  daily: { day: string; hands: number; pot: number }[]; // last 30 days, YYYY-MM-DD (UTC+9)
  hourly: { hour: number; hands: number }[]; // 0..23, KST
  biggestPots: { handId: string; tableName: string; handNo: number; pot: number; winners: string; endedAt: number; board: Card[] }[];
  tables: { id: string; name: string; mode: string; hostName: string; status: string; hands: number; totalPot: number; createdAt: number }[];
  /** hands whose stats columns are not yet computed (older data); call POST /api/admin/stats/rebuild until 0 */
  pendingRebuild: number;
}
