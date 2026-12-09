export interface Env {
  DB: D1Database;
  TABLE: DurableObjectNamespace<import('./table').TableRoom>;
  DEALER: DurableObjectNamespace<import('./dealer').DealerRoom>;
  ASSETS: Fetcher;
  /** optional override for the empty-room auto-close delay (local testing) */
  IDLE_CLOSE_MS?: string;
  /** optional override for the not-started auto-close delay (local testing) */
  NOSTART_CLOSE_MS?: string;
}

export interface User {
  id: string;
  username: string;
  is_admin: number;
  points: number;
}

export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
export const err = (message: string, status = 400) => json({ error: message }, status);

export function randomId(bytes = 16): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export async function hashPassword(password: string, saltHex: string): Promise<string> {
  const salt = new Uint8Array(saltHex.match(/../g)!.map((h) => parseInt(h, 16)));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100_000 }, key, 256);
  return [...new Uint8Array(bits)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export async function userFromToken(env: Env, token: string | null): Promise<User | null> {
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.is_admin, u.points FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > ?`,
  )
    .bind(token, Date.now())
    .first<User>();
  return row ?? null;
}

export function tokenFrom(req: Request): string | null {
  const auth = req.headers.get('authorization');
  if (auth?.startsWith('Bearer ')) return auth.slice(7);
  return new URL(req.url).searchParams.get('token');
}

/**
 * Atomically change a user's points and write a ledger row.
 * Returns the new balance, or null if it would go negative.
 */
export async function changePoints(env: Env, userId: string, delta: number, reason: string, ref: string | null = null): Promise<number | null> {
  delta = Math.trunc(delta);
  // D1 batches run as one transaction: the ledger row is written only if the balance update succeeded.
  const [upd] = await env.DB.batch([
    env.DB.prepare('UPDATE users SET points = points + ?1 WHERE id = ?2 AND points + ?1 >= 0 RETURNING points').bind(delta, userId),
    env.DB.prepare(
      `INSERT INTO ledger (user_id, delta, balance_after, reason, ref, created_at)
       SELECT id, ?1, points, ?2, ?3, ?4 FROM users WHERE id = ?5 AND changes() = 1`,
    ).bind(delta, reason, ref, Date.now(), userId),
  ]);
  const row = (upd.results as { points: number }[])[0];
  return row ? row.points : null;
}
