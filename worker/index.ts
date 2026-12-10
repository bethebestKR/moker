import { validateChart, type PfChart } from '../src/shared/preflop';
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
  // ---------- study quiz ----------
  if (path === '/study/attempts' && method === 'POST') {
    const raw = await req.text();
    if (raw.length > 8000) return err('too large');
    let body: { quiz?: { kind?: string; options?: string[]; best?: string }; answer?: string };
    try {
      body = JSON.parse(raw);
    } catch {
      return err('bad json');
    }
    const q = body.quiz;
    const answer = String(body.answer ?? '');
    let correct: number;
    let kind: string;
    const anyQ = q as { category?: string; options?: unknown[]; freqs?: Record<string, number>; best?: string; scenario?: string; type?: string };
    if (anyQ?.category === 'preflop' || anyQ?.category === 'flopgto') {
      // options are {key,label}; graded by the chart / solver frequency of the chosen action (ties with the top count)
      const keys = (anyQ.options as { key: string }[]).map((o) => o?.key);
      if (!keys.includes(answer) || !anyQ.freqs) return err('잘못된 답안');
      const f = anyQ.freqs[answer] ?? 0;
      const top = Math.max(...Object.values(anyQ.freqs).map(Number));
      correct = answer === anyQ.best || f >= 0.5 || f >= top - 1e-9 ? 1 : 0;
      kind = anyQ.category;
    } else if (anyQ?.category === 'post') {
      if (!Array.isArray(anyQ.options) || !anyQ.options.includes(answer)) return err('잘못된 답안');
      correct = anyQ.best === answer ? 1 : 0;
      kind = 'post';
    } else {
      if (!q || !Array.isArray(q.options) || !q.options.includes(answer) || (q.kind !== 'open' && q.kind !== 'vsShove')) return err('잘못된 답안');
      correct = q.best === 'either' || q.best === answer ? 1 : 0;
      kind = q.kind;
    }
    const no = Number((q as { no?: unknown }).no);
    const problemNo = Number.isInteger(no) && no > 0 ? no : null;
    if (problemNo) {
      // first attempt of this user on this numbered problem counts toward its stats
      const seen = await env.DB.prepare('SELECT 1 FROM quiz_attempts WHERE problem_no = ? AND user_id = ? LIMIT 1').bind(problemNo, user.id).first();
      if (!seen) await env.DB.prepare('UPDATE problems SET solvers = solvers + 1, correct = correct + ? WHERE no = ?').bind(correct, problemNo).run();
    }
    await env.DB.prepare('INSERT INTO quiz_attempts (id, user_id, created_at, correct, answer, kind, quiz, problem_no) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(randomId(8), user.id, Date.now(), correct, answer, kind, raw.length < 8000 ? JSON.stringify(q) : '{}', problemNo)
      .run();
    return json({ correct: !!correct });
  }
  if (path === '/study/attempts' && method === 'GET') {
    const filter = url.searchParams.get('filter');
    const before = Number(url.searchParams.get('before')) || Date.now() + 1;
    const cond = filter === 'wrong' ? 'AND correct = 0' : filter === 'right' ? 'AND correct = 1' : '';
    const [list, stats] = await env.DB.batch([
      env.DB.prepare(
        `SELECT id, created_at AS createdAt, correct, answer, quiz FROM quiz_attempts
         WHERE user_id = ? AND created_at < ? ${cond} ORDER BY created_at DESC LIMIT 50`,
      ).bind(user.id, before),
      env.DB.prepare(
        `SELECT kind, COALESCE(json_extract(quiz, '$.type'), json_extract(quiz, '$.scenario')) AS type, json_extract(quiz, '$.level') AS level,
           COUNT(*) AS n, COALESCE(SUM(correct), 0) AS ok,
           COALESCE(SUM(created_at > ?), 0) AS today, COALESCE(SUM(CASE WHEN created_at > ? THEN correct END), 0) AS todayOk
         FROM quiz_attempts WHERE user_id = ? GROUP BY kind, type, level`,
      ).bind(Date.now() - 24 * 3600 * 1000, Date.now() - 24 * 3600 * 1000, user.id),
    ]);
    const rows = (list!.results as { id: string; createdAt: number; correct: number; answer: string; quiz: string }[])
      .map((r) => `{"id":${JSON.stringify(r.id)},"createdAt":${r.createdAt},"correct":${r.correct ? 'true' : 'false'},"answer":${JSON.stringify(r.answer)},"quiz":${r.quiz}}`)
      .join(',');
    return new Response(`{"attempts":[${rows}],"stats":${JSON.stringify(stats!.results)}}`, {
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }

  // ---------- daily challenge ----------
  const kstDay = (t: number) => new Date(t + 9 * 3600_000).toISOString().slice(0, 10);
  if (path === '/study/daily' && method === 'GET') {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('day') ?? '') ? url.searchParams.get('day')! : kstDay(Date.now());
    const weekStart = kstDay(Date.parse(day + 'T00:00:00Z') - 6 * 86400_000);
    const [mine, ranking, week] = await env.DB.batch([
      env.DB.prepare('SELECT answers, answered, correct, started_at AS startedAt, finished_at AS finishedAt FROM daily_results WHERE user_id = ? AND day = ?').bind(user.id, day),
      env.DB.prepare(
        `SELECT u.username, d.correct, d.answered, d.started_at AS startedAt, d.finished_at AS finishedAt
         FROM daily_results d JOIN users u ON u.id = d.user_id WHERE d.day = ?
         ORDER BY d.correct DESC, (d.finished_at IS NULL), (COALESCE(d.finished_at, 9e15) - d.started_at) ASC LIMIT 100`,
      ).bind(day),
      env.DB.prepare(
        `SELECT u.username, SUM(d.correct) AS correct, COUNT(*) AS days, SUM(d.answered) AS answered
         FROM daily_results d JOIN users u ON u.id = d.user_id WHERE d.day BETWEEN ? AND ?
         GROUP BY d.user_id ORDER BY correct DESC, answered ASC LIMIT 100`,
      ).bind(weekStart, day),
    ]);
    const m = mine!.results[0] as { answers: string; answered: number; correct: number; startedAt: number; finishedAt: number | null } | undefined;
    return json({
      day, today: kstDay(Date.now()),
      me: m ? { ...m, answers: JSON.parse(m.answers) } : null,
      ranking: ranking!.results, week: week!.results,
    });
  }
  if (path === '/study/daily/answer' && method === 'POST') {
    const b = await readJson<{ day: string; idx: number; answer: string; correct: boolean }>(req);
    const now = Date.now();
    const day = String(b.day ?? '');
    if (day !== kstDay(now) && day !== kstDay(now - 86400_000)) return err('오늘(또는 어제) 챌린지만 풀 수 있습니다');
    const idx = Number(b.idx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= 10) return err('잘못된 문제 번호');
    if (!['fold', 'shove', 'call'].includes(String(b.answer))) return err('잘못된 답');
    await env.DB.prepare('INSERT OR IGNORE INTO daily_results (user_id, day, started_at) VALUES (?, ?, ?)').bind(user.id, day, now).run();
    const row = await env.DB.prepare('SELECT answers FROM daily_results WHERE user_id = ? AND day = ?').bind(user.id, day).first<{ answers: string }>();
    const answers = JSON.parse(row!.answers) as ({ a: string; ok: boolean } | null)[];
    if (answers[idx]) return err('이미 푼 문제입니다');
    answers[idx] = { a: String(b.answer), ok: !!b.correct };
    for (let i = 0; i < 10; i++) answers[i] ??= null;
    const answered = answers.filter(Boolean).length;
    const correct = answers.filter((x) => x?.ok).length;
    // the answers column is compared too, so a concurrent duplicate answer can't overwrite this one
    const res = await env.DB.prepare(
      'UPDATE daily_results SET answers = ?, answered = ?, correct = ?, finished_at = ? WHERE user_id = ? AND day = ? AND answers = ?',
    ).bind(JSON.stringify(answers), answered, correct, answered >= 10 ? now : null, user.id, day, row!.answers).run();
    if (!res.meta.changes) return err('잠시 후 다시 시도해 주세요', 409);
    return json({ answered, correct, finished: answered >= 10 });
  }

  // ---------- numbered problems ----------
  if (path === '/study/problems' && method === 'POST') {
    const raw = await req.text();
    if (raw.length > 8000) return err('too large');
    const m = raw.match(/^\{"category":"(push|preflop|post|flopgto)","quiz":(\{[\s\S]*\})\}$/);
    if (!m) return err('잘못된 문제');
    const r = await env.DB.prepare('INSERT INTO problems (category, quiz, created_at, created_by) VALUES (?, ?, ?, ?) RETURNING no')
      .bind(m[1], m[2], Date.now(), user.id)
      .first<{ no: number }>();
    return json({ no: r!.no });
  }
  const pm = path.match(/^\/study\/problems\/(\d+)$/);
  if (pm && method === 'GET') {
    const no = Number(pm[1]);
    const [p, who] = await env.DB.batch([
      env.DB.prepare('SELECT no, category, quiz, solvers, correct FROM problems WHERE no = ?').bind(no),
      env.DB.prepare(
        `SELECT u.username, a.correct, a.answer, MIN(a.created_at) AS at FROM quiz_attempts a JOIN users u ON u.id = a.user_id
         WHERE a.problem_no = ? GROUP BY a.user_id ORDER BY at LIMIT 50`,
      ).bind(no),
    ]);
    const row = p!.results[0] as { no: number; category: string; quiz: string; solvers: number; correct: number } | undefined;
    if (!row) return err('없는 문제 번호입니다', 404);
    return new Response(
      `{"no":${row.no},"category":"${row.category}","solvers":${row.solvers},"correct":${row.correct},"who":${JSON.stringify(who!.results)},"quiz":${row.quiz}}`,
      { headers: { 'content-type': 'application/json; charset=utf-8' } },
    );
  }

  // ---------- starred problems ----------
  if (path === '/study/stars' && method === 'GET') {
    // ?ids=1 -> just the numbers (to paint the star buttons); otherwise the problems with my last result
    if (url.searchParams.get('ids')) {
      const { results } = await env.DB.prepare('SELECT problem_no AS no FROM problem_stars WHERE user_id = ? ORDER BY created_at DESC LIMIT 1000')
        .bind(user.id).all<{ no: number }>();
      return json({ nos: results.map((r) => r.no) });
    }
    const { results } = await env.DB.prepare(
      `SELECT s.problem_no AS no, s.created_at AS starredAt, p.category, p.quiz,
         (SELECT a.correct FROM quiz_attempts a WHERE a.user_id = s.user_id AND a.problem_no = s.problem_no ORDER BY a.created_at DESC LIMIT 1) AS last,
         (SELECT a.answer FROM quiz_attempts a WHERE a.user_id = s.user_id AND a.problem_no = s.problem_no ORDER BY a.created_at DESC LIMIT 1) AS answer
       FROM problem_stars s JOIN problems p ON p.no = s.problem_no WHERE s.user_id = ? ORDER BY s.created_at DESC LIMIT 200`,
    ).bind(user.id).all<{ no: number; starredAt: number; category: string; quiz: string; last: number | null; answer: string | null }>();
    const rows = results
      .map((r) => `{"no":${r.no},"starredAt":${r.starredAt},"category":"${r.category}","last":${r.last === null ? 'null' : r.last ? 'true' : 'false'},"answer":${JSON.stringify(r.answer)},"quiz":${r.quiz}}`)
      .join(',');
    return new Response(`{"stars":[${rows}]}`, { headers: { 'content-type': 'application/json; charset=utf-8' } });
  }
  const sm = path.match(/^\/study\/stars\/(\d+)$/);
  if (sm && (method === 'PUT' || method === 'DELETE')) {
    const no = Number(sm[1]);
    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM problem_stars WHERE user_id = ? AND problem_no = ?').bind(user.id, no).run();
      return json({ starred: false });
    }
    const p = await env.DB.prepare('SELECT no FROM problems WHERE no = ?').bind(no).first();
    if (!p) return err('없는 문제 번호입니다', 404);
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM problem_stars WHERE user_id = ?').bind(user.id).first<{ n: number }>();
    if (n!.n >= 1000) return err('별표는 1000개까지 달 수 있습니다');
    await env.DB.prepare('INSERT OR IGNORE INTO problem_stars (user_id, problem_no, created_at) VALUES (?, ?, ?)').bind(user.id, no, Date.now()).run();
    return json({ starred: true });
  }

  // ---------- preflop charts ----------
  if (path === '/study/charts' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT data FROM preflop_charts ORDER BY id').all<{ data: string }>();
    return new Response(`{"charts":[${results.map((r) => r.data).join(',')}]}`, {
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }

  if (path === '/history/preflop' && method === 'GET') {
    // trimmed preflop view of my recent hands for push/fold review. Built in SQL (no JSON parsing in the
    // Worker, which has a 10ms CPU budget); other players' hole cards are never selected.
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 300));
    const { results } = await env.DB.prepare(
      `SELECT hp.hand_id AS id, hp.hole, h.ended_at AS endedAt, h.mode, h.table_name AS tableName,
         json_extract(h.data, '$.bb') AS bb, json_extract(h.data, '$.sb') AS sb, json_extract(h.data, '$.ante') AS ante,
         (SELECT json_group_array(json_object('seat', json_extract(p.value, '$.seat'), 'userId', json_extract(p.value, '$.userId'),
                 'name', json_extract(p.value, '$.name'), 'startStack', json_extract(p.value, '$.startStack')))
            FROM json_each(h.data, '$.players') p) AS players,
         (SELECT json_group_array(json(a.value)) FROM json_each(h.data, '$.actions') a
            WHERE json_extract(a.value, '$.street') = 'preflop') AS actions
       FROM hand_players hp JOIN hands h ON h.id = hp.hand_id
       WHERE hp.user_id = ? ORDER BY hp.ended_at DESC LIMIT ?`,
    )
      .bind(user.id, limit)
      .all<{ id: string; hole: string; endedAt: number; mode: string; tableName: string; bb: number; sb: number; ante: number; players: string; actions: string }>();
    const body = results
      .map((r) => `{"id":${JSON.stringify(r.id)},"endedAt":${r.endedAt},"mode":${JSON.stringify(r.mode)},"tableName":${JSON.stringify(r.tableName)},"bb":${r.bb},"sb":${r.sb},"ante":${r.ante ?? 0},"hole":${r.hole},"players":${r.players},"actions":${r.actions}}`)
      .join(',');
    return new Response(`{"hands":[${body}]}`, { headers: { 'content-type': 'application/json; charset=utf-8' } });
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
    if (path === '/admin/charts' && method === 'POST') {
      const raw = await req.text();
      if (raw.length > 400_000) return err('한 번에 너무 많습니다 (차트 20개씩 나눠 주세요)');
      const body = JSON.parse(raw) as { charts?: PfChart[] };
      const charts = Array.isArray(body.charts) ? body.charts : [];
      if (!charts.length || charts.length > 40) return err('차트는 1~40개씩 저장할 수 있습니다');
      for (const c of charts) {
        const e = validateChart(c);
        if (e) return err(`${c?.id ?? '?'}: ${e}`);
      }
      const now = Date.now();
      await env.DB.batch(
        charts.map((c) =>
          env.DB.prepare('INSERT INTO preflop_charts (id, data, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, updated_by = excluded.updated_by')
            .bind(c.id, JSON.stringify(c), now, user.id),
        ),
      );
      return json({ saved: charts.length });
    }
    if (path.startsWith('/admin/charts/') && method === 'DELETE') {
      await env.DB.prepare('DELETE FROM preflop_charts WHERE id = ?').bind(decodeURIComponent(path.slice('/admin/charts/'.length))).run();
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
