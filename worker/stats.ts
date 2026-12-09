import { computeHandStats, type AdminStats } from '../src/shared/stats';
import type { HandRecord, PotResult, Street } from '../src/shared/types';
import type { Env } from './util';

/** UPDATE statements that fill the stats columns for one finished hand. */
export function statsStatements(env: Env, rec: HandRecord): D1PreparedStatement[] {
  const { hand, players } = computeHandStats(rec);
  const out = [
    env.DB.prepare('UPDATE hands SET pot = ?, end_street = ?, players = ?, board = ?, flop_paired = ?, flop_suits = ?, stats_v = 1 WHERE id = ?')
      .bind(hand.pot, hand.endStreet, hand.players, JSON.stringify(hand.board), hand.flopPaired, hand.flopSuits, rec.id),
  ];
  for (const [userId, p] of Object.entries(players)) {
    out.push(
      env.DB.prepare('UPDATE hand_players SET vpip = ?, pfr = ?, saw_flop = ?, showdown = ?, sd_win = ?, cls = ?, cat = ?, best = ? WHERE hand_id = ? AND user_id = ?')
        .bind(p.vpip, p.pfr, p.sawFlop, p.showdown, p.sdWin, p.cls, p.cat, p.best ? JSON.stringify(p.best) : null, rec.id, userId),
    );
  }
  return out;
}

export async function rebuildStats(env: Env, limit = 40): Promise<{ processed: number; remaining: number }> {
  const { results } = await env.DB.prepare('SELECT data FROM hands WHERE stats_v = 0 LIMIT ?').bind(limit).all<{ data: string }>();
  const stmts = results.flatMap((r) => statsStatements(env, JSON.parse(r.data) as HandRecord));
  if (stmts.length) await env.DB.batch(stmts);
  const rem = await env.DB.prepare('SELECT COUNT(*) AS c FROM hands WHERE stats_v = 0').first<{ c: number }>();
  return { processed: results.length, remaining: rem?.c ?? 0 };
}

const KST = `ended_at / 1000 + 32400, 'unixepoch'`;

export async function adminStats(env: Env): Promise<AdminStats> {
  const db = env.DB;
  const since = Date.now() - 30 * 86400_000;
  const q = [
    db.prepare(`SELECT COUNT(*) AS hands, COALESCE(SUM(pot),0) AS totalPot, COALESCE(MAX(pot),0) AS maxPot, COALESCE(AVG(players),0) AS avgPlayers,
      COALESCE(SUM(end_street = 'showdown'),0) AS sd FROM hands WHERE stats_v = 1`),
    db.prepare('SELECT COUNT(*) AS users, COALESCE(SUM(points),0) AS points FROM users'),
    db.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM hand_players'),
    db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(status != 'closed'),0) AS open FROM game_tables WHERE mode != 'dealer'`),
    db.prepare('SELECT COUNT(DISTINCT table_id) AS n FROM tournament_results'),
    db.prepare(`SELECT COALESCE(SUM(CASE WHEN reason LIKE '관리자 지급%' THEN delta END),0) AS granted,
      COALESCE(-SUM(CASE WHEN reason LIKE '관리자 차감%' THEN delta END),0) AS revoked FROM ledger`),
    db.prepare('SELECT mode, COUNT(*) AS hands, COALESCE(SUM(pot),0) AS totalPot FROM hands WHERE stats_v = 1 GROUP BY mode'),
    db.prepare('SELECT end_street AS street, COUNT(*) AS n FROM hands WHERE stats_v = 1 GROUP BY end_street'),
    db.prepare('SELECT j.value AS card, COUNT(*) AS n FROM hand_players hp, json_each(hp.hole) j GROUP BY j.value'),
    db.prepare('SELECT j.value AS card, COUNT(*) AS n FROM hands h, json_each(h.board) j WHERE h.stats_v = 1 GROUP BY j.value'),
    db.prepare('SELECT j.value AS card, COUNT(*) AS n FROM hand_players hp, json_each(hp.best) j WHERE hp.sd_win = 1 AND hp.best IS NOT NULL GROUP BY j.value'),
    db.prepare(`SELECT hp.cls, COUNT(*) AS dealt, SUM(hp.net > 0) AS won, ROUND(SUM(hp.net * 1.0 / MAX(json_extract(h.data, '$.bb'), 1)), 2) AS net, SUM(hp.vpip) AS vpip,
      SUM(hp.showdown) AS showdowns, SUM(hp.sd_win) AS sdWins
      FROM hand_players hp JOIN hands h ON h.id = hp.hand_id WHERE hp.cls IS NOT NULL AND hp.cls != '' GROUP BY hp.cls`),
    db.prepare('SELECT cat AS category, COUNT(*) AS showdowns, SUM(sd_win) AS wins FROM hand_players WHERE cat IS NOT NULL GROUP BY cat ORDER BY cat'),
    db.prepare(`SELECT json_extract(a.value, '$.street') AS street, json_extract(a.value, '$.type') AS type, COUNT(*) AS n
      FROM hands h, json_each(h.data, '$.actions') a GROUP BY 1, 2`),
    db.prepare(`SELECT COALESCE(SUM(flop_suits > 0),0) AS flops, COALESCE(SUM(flop_paired),0) AS pairedFlops, COALESCE(SUM(flop_suits = 1),0) AS monotone,
      COALESCE(SUM(flop_suits = 2),0) AS twoTone, COALESCE(SUM(flop_suits = 3),0) AS rainbow FROM hands WHERE stats_v = 1`),
    db.prepare(`SELECT u.id AS userId, u.username, u.points, COUNT(hp.hand_id) AS hands, COALESCE(SUM(CASE WHEN h.mode = 'cash' THEN hp.net END),0) AS net, COALESCE(SUM(hp.net > 0),0) AS wins,
      COALESCE(SUM(hp.vpip),0) AS vpip, COALESCE(SUM(hp.pfr),0) AS pfr, COALESCE(SUM(hp.saw_flop),0) AS sawFlop, COALESCE(SUM(hp.showdown),0) AS showdowns,
      COALESCE(SUM(hp.sd_win),0) AS sdWins,
      COALESCE(MAX(CASE WHEN h.mode = 'cash' THEN hp.net END),0) AS biggestWin, COALESCE(MIN(CASE WHEN h.mode = 'cash' THEN hp.net END),0) AS biggestLoss
      FROM users u LEFT JOIN hand_players hp ON hp.user_id = u.id LEFT JOIN hands h ON h.id = hp.hand_id GROUP BY u.id ORDER BY net DESC`),
    db.prepare('SELECT user_id, COUNT(*) AS tourneys, SUM(place = 1) AS wins, SUM(prize > 0) AS itm, SUM(prize) AS prizes FROM tournament_results GROUP BY user_id'),
    db.prepare(`SELECT strftime('%Y-%m-%d', ${KST}) AS day, COUNT(*) AS hands, COALESCE(SUM(pot),0) AS pot FROM hands WHERE ended_at > ? GROUP BY day ORDER BY day`).bind(since),
    db.prepare(`SELECT CAST(strftime('%H', ${KST}) AS INTEGER) AS hour, COUNT(*) AS hands FROM hands GROUP BY hour`),
    db.prepare(`SELECT id, table_name, hand_no, pot, ended_at, board, json_extract(data, '$.pots') AS pots FROM hands WHERE stats_v = 1 ORDER BY pot DESC LIMIT 10`),
    db.prepare(`SELECT t.id, t.name, t.mode, t.host_name, t.status, t.created_at, COUNT(h.id) AS hands, COALESCE(SUM(h.pot),0) AS totalPot
      FROM game_tables t LEFT JOIN hands h ON h.table_id = t.id WHERE t.mode != 'dealer' GROUP BY t.id ORDER BY t.created_at DESC LIMIT 50`),
    db.prepare('SELECT COUNT(*) AS c FROM hands WHERE stats_v = 0'),
  ];
  const r = (await db.batch(q)).map((x) => x.results as any[]);
  const [ov, us, act, tb, tr, pts, byMode, ends, hole, board, win, starting, cats, actions, boards, players, tours, daily, hourly, big, tables, pending] = r;
  const o = ov[0];
  const cardMap = new Map<string, { card: string; hole: number; board: number; winning: number }>();
  const add = (rows: { card: string; n: number }[], k: 'hole' | 'board' | 'winning') => {
    for (const x of rows) {
      const e = cardMap.get(x.card) ?? { card: x.card, hole: 0, board: 0, winning: 0 };
      e[k] = x.n;
      cardMap.set(x.card, e);
    }
  };
  add(hole, 'hole');
  add(board, 'board');
  add(win, 'winning');
  const tmap = new Map(tours.map((t) => [t.user_id, t]));
  return {
    generatedAt: Date.now(),
    overview: {
      hands: o.hands, users: us[0].users, activePlayers: act[0].n, tables: tb[0].n, openTables: tb[0].open, tournaments: tr[0].n,
      totalPot: o.totalPot, avgPot: o.hands ? Math.round(o.totalPot / o.hands) : 0, maxPot: o.maxPot,
      showdownRate: o.hands ? o.sd / o.hands : 0, avgPlayers: Math.round(o.avgPlayers * 10) / 10,
      pointsInCirculation: us[0].points, pointsGranted: pts[0].granted, pointsRevoked: pts[0].revoked,
    },
    byMode,
    endStreets: ends.map((e) => ({ street: e.street as Street, n: e.n })),
    cards: [...cardMap.values()],
    startingHands: starting,
    categories: cats,
    actions,
    boards: boards[0],
    players: players.map((p) => {
      const t = tmap.get(p.userId);
      return { ...p, tourneys: t?.tourneys ?? 0, tourneyWins: t?.wins ?? 0, itm: t?.itm ?? 0, prizes: t?.prizes ?? 0 };
    }),
    daily,
    hourly,
    biggestPots: big.map((b) => {
      const pots = JSON.parse(b.pots ?? '[]') as PotResult[];
      return {
        handId: b.id, tableName: b.table_name, handNo: b.hand_no, pot: b.pot, endedAt: b.ended_at, board: JSON.parse(b.board),
        winners: [...new Set(pots.flatMap((p) => p.winners.map((w) => w.name)))].join(', '),
      };
    }),
    tables: tables.map((t) => ({ id: t.id, name: t.name, mode: t.mode, hostName: t.host_name, status: t.status, hands: t.hands, totalPot: t.totalPot, createdAt: t.created_at })),
    pendingRebuild: pending[0].c,
  };
}
