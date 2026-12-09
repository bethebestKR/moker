import { validateConfig, type HandRecord, type TableConfig } from '../src/shared/types';
import {
  changePoints, err, hashPassword, json, randomId, timingSafeEqual, tokenFrom, userFromToken,
  type Env, type User,
} from './util';

import { adminStats, rebuildStats } from './stats';

export { TableRoom } from './table';
export { DealerRoom } from './dealer';

const SESSION_MS = 30 * 24 * 3600 * 1000;

async function readJson<T>(req: Request): Promise<Partial<T>> {
  try {
    return (await req.json()) as Partial<T>;
  } catch {
    return {};
  }
}

async function createSession(env: Env, userId: string) {
  const token = randomId(32);
  await env.DB.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(token, userId, Date.now() + SESSION_MS)
    .run();
  return token;
}

const publicUser = (u: User) => ({ id: u.id, username: u.username, isAdmin: !!u.is_admin, points: u.points });

async function handleApi(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname.replace(/^\/api/, '');
  const method = req.method;

  // ---------- auth ----------
  if (path === '/register' && method === 'POST') {
    const { username, password } = await readJson<{ username: string; password: string }>(req);
    const name = String(username ?? '').trim();
    if (!/^[A-Za-z0-9가-힣_]{2,16}$/.test(name)) return err('아이디는 2~16자 (한글/영문/숫자/_)');
    if (String(password ?? '').length < 4) return err('비밀번호는 4자 이상');
    const exists = await env.DB.prepare('SELECT 1 FROM users WHERE username = ?').bind(name).first();
    if (exists) return err('이미 사용 중인 아이디입니다');
    const count = (await env.DB.prepare('SELECT COUNT(*) AS c FROM users').first<{ c: number }>())!.c;
    const id = randomId(8);
    const salt = randomId(16);
    const hash = await hashPassword(String(password), salt);
    await env.DB.prepare('INSERT INTO users (id, username, pass_hash, salt, is_admin, points, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
      .bind(id, name, hash, salt, count === 0 ? 1 : 0, Date.now())
      .run();
    const token = await createSession(env, id);
    return json({ token, user: { id, username: name, isAdmin: count === 0, points: 0 } });
  }
  if (path === '/login' && method === 'POST') {
    const { username, password } = await readJson<{ username: string; password: string }>(req);
    const row = await env.DB.prepare('SELECT * FROM users WHERE username = ?')
      .bind(String(username ?? '').trim())
      .first<User & { pass_hash: string; salt: string }>();
    if (!row) return err('아이디 또는 비밀번호가 올바르지 않습니다', 401);
    const hash = await hashPassword(String(password ?? ''), row.salt);
    if (!timingSafeEqual(hash, row.pass_hash)) return err('아이디 또는 비밀번호가 올바르지 않습니다', 401);
    const token = await createSession(env, row.id);
    return json({ token, user: publicUser(row) });
  }

  const user = await userFromToken(env, tokenFrom(req));
  if (!user) return err('로그인이 필요합니다', 401);

  if (path === '/logout' && method === 'POST') {
    await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(tokenFrom(req)).run();
    return json({ ok: true });
  }
  if (path === '/me') return json({ user: publicUser(user) });

  if (path === '/password' && method === 'POST') {
    const { oldPassword, newPassword } = await readJson<{ oldPassword: string; newPassword: string }>(req);
    const row = await env.DB.prepare('SELECT pass_hash, salt FROM users WHERE id = ?').bind(user.id).first<{ pass_hash: string; salt: string }>();
    if (!row || !timingSafeEqual(await hashPassword(String(oldPassword ?? ''), row.salt), row.pass_hash)) return err('현재 비밀번호가 틀립니다');
    if (String(newPassword ?? '').length < 4) return err('비밀번호는 4자 이상');
    const salt = randomId(16);
    await env.DB.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?').bind(await hashPassword(String(newPassword), salt), salt, user.id).run();
    return json({ ok: true });
  }

  // ---------- tables ----------
  if (path === '/tables' && method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT id, name, mode, host_id, host_name, config, status, players, created_at FROM game_tables
       WHERE status != 'closed' AND mode != 'dealer' ORDER BY created_at DESC LIMIT 100`,
    ).all<{ id: string; name: string; mode: string; host_id: string; host_name: string; config: string; status: string; players: number; created_at: number }>();
    return json({ tables: results.map((r) => ({ ...r, config: JSON.parse(r.config) as TableConfig })) });
  }
  if (path === '/tables' && method === 'POST') {
    const body = await readJson<TableConfig>(req);
    const cfg = validateConfig(body);
    if (typeof cfg === 'string') return err(cfg);
    const id = randomId(6);
    await env.DB.prepare(
      `INSERT INTO game_tables (id, name, mode, host_id, host_name, config, status, players, created_at) VALUES (?, ?, ?, ?, ?, ?, 'waiting', 0, ?)`,
    )
      .bind(id, cfg.name, cfg.mode, user.id, user.username, JSON.stringify(cfg), Date.now())
      .run();
    const stub = env.TABLE.get(env.TABLE.idFromName(id));
    await stub.init(id, cfg, user.id, user.username);
    return json({ id });
  }
  const wsMatch = path.match(/^\/tables\/([a-f0-9]+)\/ws$/);
  if (wsMatch) {
    if (req.headers.get('upgrade') !== 'websocket') return err('websocket only', 426);
    const exists = await env.DB.prepare('SELECT 1 FROM game_tables WHERE id = ?').bind(wsMatch[1]).first();
    if (!exists) return err('테이블이 없습니다', 404);
    const stub = env.TABLE.get(env.TABLE.idFromName(wsMatch[1]));
    const headers = new Headers(req.headers);
    headers.set('x-user-id', user.id);
    headers.set('x-user-name', encodeURIComponent(user.username));
    return stub.fetch(new Request(req.url, { headers }));
  }

  // ---------- offline dealer mode ----------
  if (path === '/dealer' && method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT id, name, host_name, players, created_at FROM game_tables
       WHERE mode = 'dealer' AND status != 'closed' AND created_at > ? ORDER BY created_at DESC LIMIT 30`,
    ).bind(Date.now() - 24 * 3600 * 1000).all();
    return json({ rooms: results });
  }
  if (path === '/dealer' && method === 'POST') {
    const body = await readJson<{ name: string }>(req);
    const name = String(body.name ?? '').trim().slice(0, 30) || `${user.username}의 딜러 방`;
    const id = randomId(4);
    await env.DB.prepare(
      `INSERT INTO game_tables (id, name, mode, host_id, host_name, config, status, players, created_at) VALUES (?, ?, 'dealer', ?, ?, '{}', 'running', 0, ?)`,
    ).bind(id, name, user.id, user.username, Date.now()).run();
    await env.DEALER.get(env.DEALER.idFromName(id)).init(id, name, user.id, user.username);
    return json({ id });
  }
  const dealerWs = path.match(/^\/dealer\/([a-f0-9]+)\/ws$/);
  if (dealerWs) {
    if (req.headers.get('upgrade') !== 'websocket') return err('websocket only', 426);
    const exists = await env.DB.prepare(`SELECT 1 FROM game_tables WHERE id = ? AND mode = 'dealer'`).bind(dealerWs[1]).first();
    if (!exists) return err('방이 없습니다', 404);
    const headers = new Headers(req.headers);
    headers.set('x-user-id', user.id);
    headers.set('x-user-name', encodeURIComponent(user.username));
    return env.DEALER.get(env.DEALER.idFromName(dealerWs[1])).fetch(new Request(req.url, { headers }));
  }

  // ---------- history ----------
  if (path === '/history' && method === 'GET') {
    const before = Number(url.searchParams.get('before')) || Date.now() + 1;
    const { results } = await env.DB.prepare(
      `SELECT hp.hand_id, hp.net, hp.hole, hp.ended_at, h.table_name, h.mode, h.hand_no, h.data
       FROM hand_players hp JOIN hands h ON h.id = hp.hand_id
       WHERE hp.user_id = ? AND hp.ended_at < ? ORDER BY hp.ended_at DESC LIMIT 50`,
    )
      .bind(user.id, before)
      .all<{ hand_id: string; net: number; hole: string; ended_at: number; table_name: string; mode: string; hand_no: number; data: string }>();
    const hands = results.map((r) => {
      const d = JSON.parse(r.data) as HandRecord;
      return {
        id: r.hand_id, net: r.net, hole: JSON.parse(r.hole), endedAt: r.ended_at, tableName: r.table_name,
        mode: r.mode, handNo: r.hand_no, board: d.board, players: d.players.length, sb: d.sb, bb: d.bb,
        pot: d.pots.reduce((a, p) => a + p.amount, 0),
        won: d.pots.some((p) => p.winners.some((w) => w.userId === user.id)),
      };
    });
    // net in points is only meaningful for cash games; tournament hands are in tournament chips
    const stats = await env.DB.prepare(
      `SELECT COUNT(*) AS hands, COALESCE(SUM(CASE WHEN h.mode = 'cash' THEN hp.net END),0) AS net,
        COALESCE(SUM(hp.net > 0),0) AS wins, COALESCE(SUM(h.mode = 'cash'),0) AS cashHands, COALESCE(SUM(h.mode = 'tournament'),0) AS tourneyHands
       FROM hand_players hp JOIN hands h ON h.id = hp.hand_id WHERE hp.user_id = ?`,
    )
      .bind(user.id)
      .first<{ hands: number; net: number; wins: number; cashHands: number; tourneyHands: number }>();
    return json({ hands, stats });
  }
  const histMatch = path.match(/^\/history\/([a-f0-9]+)$/);
  if (histMatch && method === 'GET') {
    const part = await env.DB.prepare('SELECT 1 FROM hand_players WHERE hand_id = ? AND user_id = ?').bind(histMatch[1], user.id).first();
    if (!part && !user.is_admin) return err('내가 참여한 핸드만 볼 수 있습니다', 403);
    const row = await env.DB.prepare('SELECT data FROM hands WHERE id = ?').bind(histMatch[1]).first<{ data: string }>();
    if (!row) return err('없음', 404);
    const d = JSON.parse(row.data) as HandRecord;
    // hide other players' hole cards unless shown at showdown
    d.players = d.players.map((p) => ({ ...p, hole: p.userId === user.id ? p.hole : d.shown[p.userId] ?? [] }));
    return json({ hand: d });
  }
  if (path === '/ledger' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT delta, balance_after, reason, created_at FROM ledger WHERE user_id = ? ORDER BY id DESC LIMIT 100')
      .bind(user.id)
      .all();
    const { results: tourneys } = await env.DB.prepare('SELECT table_name, place, prize, entrants, created_at FROM tournament_results WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
      .bind(user.id)
      .all();
    return json({ ledger: results, tournaments: tourneys });
  }

  // ---------- admin ----------
  if (path.startsWith('/admin')) {
    if (!user.is_admin) return err('관리자만 가능합니다', 403);
    if (path === '/admin/users' && method === 'GET') {
      const { results } = await env.DB.prepare('SELECT id, username, is_admin, points, created_at FROM users ORDER BY created_at').all();
      return json({ users: results });
    }
    if (path === '/admin/points' && method === 'POST') {
      const { userId, delta, reason } = await readJson<{ userId: string; delta: number; reason: string }>(req);
      const d = Math.trunc(Number(delta));
      if (!userId || !Number.isFinite(d) || d === 0) return err('금액을 확인하세요');
      const bal = await changePoints(env, String(userId), d, `관리자 ${d > 0 ? '지급' : '차감'}${reason ? `: ${String(reason).slice(0, 50)}` : ''}`, user.id);
      if (bal === null) return err('잔액이 부족하거나 유저가 없습니다');
      return json({ points: bal });
    }
    if (path === '/admin/role' && method === 'POST') {
      const { userId, isAdmin } = await readJson<{ userId: string; isAdmin: boolean }>(req);
      if (userId === user.id) return err('자기 자신의 권한은 바꿀 수 없습니다');
      await env.DB.prepare('UPDATE users SET is_admin = ? WHERE id = ?').bind(isAdmin ? 1 : 0, String(userId)).run();
      return json({ ok: true });
    }
    if (path === '/admin/reset-password' && method === 'POST') {
      const { userId, password } = await readJson<{ userId: string; password: string }>(req);
      if (String(password ?? '').length < 4) return err('비밀번호는 4자 이상');
      const salt = randomId(16);
      await env.DB.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?').bind(await hashPassword(String(password), salt), salt, String(userId)).run();
      await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(String(userId)).run();
      return json({ ok: true });
    }
    if (path === '/admin/stats' && method === 'GET') return json(await adminStats(env));
    if (path === '/admin/stats/rebuild' && method === 'POST') return json(await rebuildStats(env));
    if (path === '/admin/ledger' && method === 'GET') {
      const { results } = await env.DB.prepare(
        'SELECT l.delta, l.balance_after, l.reason, l.created_at, u.username FROM ledger l JOIN users u ON u.id = l.user_id ORDER BY l.id DESC LIMIT 200',
      ).all();
      return json({ ledger: results });
    }
  }
  return err('not found', 404);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(req, env, url);
      } catch (e) {
        console.error(e);
        return err('서버 오류: ' + (e as Error).message, 500);
      }
    }
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;
