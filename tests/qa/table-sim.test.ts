/**
 * Independent QA: drive worker/table.ts (TableRoom Durable Object) in-process with a fake
 * Cloudflare runtime + fake D1 that implements the points ledger, then check money flow.
 *
 * Invariants:
 *  - cash: sum(user points) + chips on table (+ chips committed in a live hand) is constant;
 *          after close, every chip is back in points.
 *  - tournament: total points after finish = total before registration (pool fully paid),
 *          places are 1..entrants exactly once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

import { TableRoom } from '../../worker/table';
import { validateConfig, type TableConfig } from '../../src/shared/types';

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ fake runtime
class FakeStmt {
  args: unknown[] = [];
  constructor(public db: FakeDB, public sql: string) {}
  bind(...a: unknown[]) {
    this.args = a;
    return this;
  }
  async run() {
    return this.db.exec(this);
  }
  async first() {
    return null;
  }
  async all() {
    return { results: [] };
  }
}
class FakeDB {
  points = new Map<string, number>();
  ledger: { user: string; delta: number; reason: string }[] = [];
  badBinds: string[] = [];
  results: unknown[][] = [];
  prepare(sql: string) {
    return new FakeStmt(this, sql);
  }
  exec(st: FakeStmt): { results: unknown[] } {
    for (const a of st.args) if (typeof a === 'number' && !Number.isFinite(a)) this.badBinds.push(`${st.sql.slice(0, 40)} ${String(a)}`);
    if (st.sql.startsWith('UPDATE users SET points')) {
      const [delta, id] = st.args as [number, string];
      const cur = this.points.get(id);
      if (cur === undefined || !Number.isFinite(delta) || cur + delta < 0) return { results: [] };
      this.points.set(id, cur + delta);
      return { results: [{ points: cur + delta }] };
    }
    if (st.sql.startsWith('INSERT INTO tournament_results')) this.results.push(st.args);
    return { results: [] };
  }
  async batch(stmts: FakeStmt[]) {
    const out = stmts.map((s) => this.exec(s));
    // ledger row only when the update succeeded
    if (stmts[0]?.sql.startsWith('UPDATE users SET points') && out[0].results.length) {
      const [delta, , reason] = [stmts[0].args[0] as number, null, stmts[1].args[1] as string];
      this.ledger.push({ user: stmts[0].args[1] as string, delta, reason });
    }
    return out;
  }
}

function makeRoom(db: FakeDB) {
  const ctx = {
    storage: { get: async () => undefined, put: async () => {}, setAlarm: async () => {}, deleteAlarm: async () => {} },
    blockConcurrencyWhile: (fn: () => Promise<void>) => fn(),
    getWebSockets: () => [],
    acceptWebSocket: () => {},
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return new TableRoom(ctx as any, { DB: db } as any) as any;
}

function wsFor(userId: string, name: string) {
  const errors: string[] = [];
  return {
    errors,
    deserializeAttachment: () => ({ userId, name }),
    send: (m: string) => {
      const j = JSON.parse(m);
      if (j.t === 'error') errors.push(j.message);
    },
  };
}

let now = 1_800_000_000_000;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
});
afterEach(() => vi.useRealTimers());
function advance(ms: number) {
  now += ms;
  vi.setSystemTime(now);
}

async function send(room: any, ws: ReturnType<typeof wsFor>, msg: unknown) {
  ws.errors.length = 0;
  await room.webSocketMessage(ws, JSON.stringify(msg));
  return ws.errors.slice();
}

/** fire all due timers (next hand / action deadlines / level) */
async function tick(room: any, ms?: number) {
  const r = room.room;
  const times = [r.actionDeadline, r.nextHandAt, r.levelEndsAt].filter((t: number | null) => !!t) as number[];
  if (ms !== undefined) advance(ms);
  else if (times.length) advance(Math.max(0, Math.min(...times) - now) + 1);
  await room.alarm();
}

function tableChips(room: any) {
  const gs = room.room.gs;
  const live = gs.hand && !gs.hand.done;
  return gs.seats.reduce((a: number, s: any) => a + (s ? s.stack + (live ? s.contributed : 0) : 0), 0);
}
const sumPoints = (db: FakeDB) => [...db.points.values()].reduce((a, b) => a + b, 0);

function cashCfg(over: Partial<TableConfig> = {}) {
  const c = validateConfig({ name: 'qa', mode: 'cash', maxSeats: 6, actionTime: 10, timeBank: 0, sb: 1, bb: 2, minBuyIn: 20, maxBuyIn: 200, ...over });
  if (typeof c === 'string') throw new Error(c);
  return c;
}
function tourCfg(over: Partial<TableConfig> = {}) {
  const c = validateConfig({
    name: 'qa-t', mode: 'tournament', maxSeats: 9, actionTime: 10, timeBank: 0, buyIn: 1000, startingStack: 100,
    levels: [{ sb: 5, bb: 10, ante: 0 }, { sb: 10, bb: 20, ante: 5 }], payouts: [50, 30, 20], ...over,
  } as Partial<TableConfig>);
  if (typeof c === 'string') throw new Error(c);
  return c;
}

// ------------------------------------------------------------------ tests
describe('table.ts money flow (in-process simulation)', () => {
  it('cash: random sit/leave/rebuy/sitout/kick/act/timeouts keep points+chips constant (excluding BUG-1/BUG-2 inputs)', async () => {
    const rand = mulberry(31337);
    let violations: string[] = [];
    let handsPlayed = 0;
    let bug1Hits = 0;
    for (let game = 0; game < 150; game++) {
      const db = new FakeDB();
      const users = Array.from({ length: 6 }, (_, i) => ({ id: `g${game}u${i}`, name: `U${i}` }));
      for (const u of users) db.points.set(u.id, 2000);
      const TOTAL = sumPoints(db);
      const room = makeRoom(db);
      await room.init('t' + game, cashCfg(), users[0].id, users[0].name);
      const ws = users.map((u) => wsFor(u.id, u.name));
      let lastHandNo = 0;
      let gameBug1 = false;
      for (let step = 0; step < 800; step++) {
        const i = Math.floor(rand() * users.length);
        const r = room.room;
        const gs = r.gs;
        const mySeat = gs.seats.findIndex((s: any) => s?.userId === users[i].id);
        const x = rand();
        if (x < 0.06) await send(room, ws[i], { t: 'sit', seat: Math.floor(rand() * 6), buyIn: 10 + Math.floor(rand() * 220) });
        else if (x < 0.075) await send(room, ws[i], { t: 'leave' });
        else if (x < 0.09) await send(room, ws[i], { t: 'sitout', value: rand() < 0.5 });
        else if (x < 0.1) await send(room, ws[i], { t: 'rebuy', amount: Math.floor(rand() * 150) });
        else if (x < 0.105) await send(room, ws[0], { t: 'host', op: { k: 'kick', userId: users[1 + Math.floor(rand() * 5)].id } });
        else if (x < 0.11) await send(room, ws[0], { t: 'host', op: { k: 'setBlinds', sb: 1 + Math.floor(rand() * 3), bb: 2 + Math.floor(rand() * 4), ante: Math.floor(rand() * 2) } });
        else if (x < 0.2) await tick(room);
        else {
          // the player to act acts (mostly legal, sometimes junk)
          const h = gs.hand;
          if (h && !h.done && h.toAct !== null) {
            const s = gs.seats[h.toAct];
            const j = users.findIndex((u) => u.id === s.userId);
            const view = room.view(s.userId);
            const l = view.me.legal;
            const y = rand();
            let msg: any;
            if (!l) msg = { t: 'act', action: 'check' };
            else if (y < 0.15) msg = { t: 'act', action: 'fold' };
            else if (y < 0.6 || !l.raise) msg = { t: 'act', action: l.check ? 'check' : 'call' };
            else if (y < 0.7) msg = { t: 'act', action: 'allin' };
            else if (y < 0.75) msg = { t: 'act', action: 'raise', amount: l.raise.min - 1 };
            else msg = { t: 'act', action: 'raise', amount: l.raise.min + Math.floor(rand() * (l.raise.max - l.raise.min + 1)) };
            await send(room, ws[j], msg);
          } else await tick(room);
        }
        void mySeat;
        // detect BUG-1 (pots empty although chips were committed)
        const h2 = room.room.gs.hand;
        if (h2 && h2.done && h2.handNo !== lastHandNo) {
          lastHandNo = h2.handNo;
          handsPlayed++;
          if (h2.pots.length === 0) {
            bug1Hits++;
            gameBug1 = true;
          }
        }
        const total = sumPoints(db) + tableChips(room);
        if (total !== TOTAL && !gameBug1) {
          violations.push(`game ${game} step ${step}: total ${total} != ${TOTAL} (x=${x.toFixed(3)}) log=${room.room.log.slice(-6).join(' | ')}`);
          break;
        }
        if (room.room.gs.seats.some((s: any) => s && (!Number.isInteger(s.stack) || s.stack < 0))) {
          violations.push(`game ${game} step ${step}: bad stack`);
          break;
        }
      }
      // close and verify full settlement
      while (room.room.gs.hand && !room.room.gs.hand.done) {
        await send(room, ws[0], { t: 'close' });
        await tick(room); // timeouts fold/check players
      }
      await send(room, ws[0], { t: 'close' });
      if (room.room.status !== 'closed') violations.push(`game ${game}: not closed (${room.room.status})`);
      if (room.room.gs.seats.some(Boolean)) violations.push(`game ${game}: seats left after close`);
      if (!gameBug1 && sumPoints(db) !== TOTAL) violations.push(`game ${game}: after close points ${sumPoints(db)} != ${TOTAL}`);
      if (db.badBinds.length) violations.push(`game ${game}: non-finite D1 binds ${db.badBinds.slice(0, 3).join(';')}`);
      if (violations.length > 5) break;
    }
    console.log(`[QA table-sim cash] hands=${handsPlayed} bug1Hits=${bug1Hits} violations=${JSON.stringify(violations, null, 1)}`);
    expect(handsPlayed).toBeGreaterThan(300);
    expect(violations).toEqual([]);
  }, 300_000);

  it('BUG-1 via table: SB and BB leave (cash-out) while UTG is to act -> 3 points disappear from the system', async () => {
    const db = new FakeDB();
    const users = ['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase() }));
    for (const u of users) db.points.set(u.id, 1000);
    const room = makeRoom(db);
    await room.init('bug1', cashCfg(), 'a', 'A');
    const ws = users.map((u) => wsFor(u.id, u.name));
    for (let i = 0; i < 3; i++) await send(room, ws[i], { t: 'sit', seat: i, buyIn: 100 });
    await tick(room); // start hand
    const h = room.room.gs.hand;
    expect(h && !h.done).toBe(true);
    const utg = h.toAct;
    const others = [h.sbSeat, h.bbSeat];
    expect(others).not.toContain(utg);
    for (const s of others) await send(room, ws[s], { t: 'leave' });
    expect(room.room.gs.hand.done).toBe(true);
    // everything settled: no live hand. Expected 3000 points+chips in the system.
    expect(sumPoints(db) + tableChips(room)).toBe(3000);
  });

  it('BUG-2 via table: raise amount "abc" over the websocket corrupts the stack (NaN) and is persisted', async () => {
    const db = new FakeDB();
    const users = ['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase() }));
    for (const u of users) db.points.set(u.id, 1000);
    const room = makeRoom(db);
    await room.init('bug2', cashCfg(), 'a', 'A');
    const ws = users.map((u) => wsFor(u.id, u.name));
    for (let i = 0; i < 3; i++) await send(room, ws[i], { t: 'sit', seat: i, buyIn: 100 });
    await tick(room);
    const h = room.room.gs.hand;
    const errs = await send(room, ws[h.toAct], { t: 'act', action: 'raise', amount: 'abc' });
    expect(errs.length).toBeGreaterThan(0); // expected: rejected
    expect(room.room.gs.seats.every((s: any) => !s || Number.isFinite(s.stack))).toBe(true);
  });

  it('BUG-5: host can kick an opponent who is ALL-IN mid-hand; the kicked player is folded and forfeits the pot to the host', async () => {
    const db = new FakeDB();
    const users = ['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase() }));
    for (const u of users) db.points.set(u.id, 1000);
    const room = makeRoom(db);
    await room.init('bug5', cashCfg(), 'a', 'A'); // a = host
    const ws = users.map((u) => wsFor(u.id, u.name));
    for (let i = 0; i < 3; i++) await send(room, ws[i], { t: 'sit', seat: i, buyIn: 100 });
    await tick(room);
    const gs = room.room.gs;
    const h = gs.hand;
    expect([h.dealer, h.sbSeat, h.bbSeat, h.toAct]).toEqual([0, 1, 2, 0]);
    gs.seats[1].hole = ['As', 'Ah']; // b holds the best hand
    expect(await send(room, ws[0], { t: 'act', action: 'raise', amount: 10 })).toEqual([]); // host opens to 10 (bb=2)
    expect(await send(room, ws[1], { t: 'act', action: 'allin' })).toEqual([]); // b all-in 100
    expect(gs.seats[1].allIn).toBe(true);
    // c still to act; host kicks b
    await send(room, ws[0], { t: 'host', op: { k: 'kick', userId: 'b' } });
    // expected: an all-in player keeps their hand (kick takes effect after the hand)
    expect(gs.seats[1]?.folded ?? true).toBe(false);
  });

  it('BUG-5b (fixed): a player who is all-in and presses leave keeps their stake and leaves after the hand', async () => {
    const db = new FakeDB();
    const users = ['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase() }));
    for (const u of users) db.points.set(u.id, 1000);
    const room = makeRoom(db);
    await room.init('obs-leave', cashCfg(), 'a', 'A');
    const ws = users.map((u) => wsFor(u.id, u.name));
    for (let i = 0; i < 3; i++) await send(room, ws[i], { t: 'sit', seat: i, buyIn: 100 });
    await tick(room);
    const gs = room.room.gs;
    await send(room, ws[0], { t: 'act', action: 'raise', amount: 10 });
    await send(room, ws[1], { t: 'act', action: 'allin' });
    await send(room, ws[1], { t: 'leave' });
    expect(gs.seats[1].folded).toBe(false);
    expect(room.room.extras['b'].pendingLeave).toBe(true);
  });

  it('tournament: random play with sitouts/kicks/timeouts pays out exactly the prize pool, places 1..N unique', async () => {
    const rand = mulberry(4242);
    const problems: string[] = [];
    let finished = 0;
    for (let game = 0; game < 200; game++) {
      const db = new FakeDB();
      const n = 2 + Math.floor(rand() * 7);
      const host = { id: `host${game}`, name: 'HOST' }; // host does not play
      const users = Array.from({ length: n }, (_, i) => ({ id: `t${game}u${i}`, name: `T${i}` }));
      db.points.set(host.id, 0);
      for (const u of users) db.points.set(u.id, 5000);
      const TOTAL = sumPoints(db);
      const room = makeRoom(db);
      await room.init('tt' + game, tourCfg({ payouts: rand() < 0.5 ? [50, 30, 20] : [100] }), host.id, host.name);
      const hws = wsFor(host.id, host.name);
      const ws = users.map((u) => wsFor(u.id, u.name));
      for (let i = 0; i < n; i++) await send(room, ws[i], { t: 'sit', seat: i, buyIn: 0 });
      // one player un-registers sometimes
      if (rand() < 0.3) await send(room, ws[n - 1], { t: 'leave' });
      await send(room, hws, { t: 'start' });
      if (room.room.status !== 'running') {
        // < 2 players
        await send(room, hws, { t: 'close' });
        if (sumPoints(db) !== TOTAL) problems.push(`game ${game}: refund mismatch`);
        continue;
      }
      let steps = 0;
      while (room.room.status === 'running' && steps++ < 4000) {
        const gs = room.room.gs;
        const h = gs.hand;
        const x = rand();
        if (x < 0.01) await send(room, hws, { t: 'host', op: { k: 'kick', userId: users[Math.floor(rand() * n)].id } });
        else if (x < 0.03) await send(room, ws[Math.floor(rand() * n)], { t: 'sitout', value: rand() < 0.5 });
        else if (x < 0.05) await send(room, hws, { t: 'host', op: { k: 'levelUp' } });
        else if (h && !h.done && h.toAct !== null && x < 0.9) {
          const s = gs.seats[h.toAct];
          const j = users.findIndex((u) => u.id === s.userId);
          const l = room.view(s.userId).me.legal;
          const y = rand();
          const msg = !l ? { t: 'act', action: 'check' } : y < 0.2 ? { t: 'act', action: 'fold' } : y < 0.5 ? { t: 'act', action: 'allin' } : { t: 'act', action: l.check ? 'check' : 'call' };
          await send(room, ws[j], msg);
        } else await tick(room);
      }
      if (room.room.status === 'running') {
        await send(room, hws, { t: 'close' });
        while (room.room.status === 'running') await tick(room);
      }
      finished++;
      const res = room.room.results as { place: number; prize: number; userId: string }[];
      const places = res.map((x) => x.place).sort((a, b) => a - b);
      const entrants = room.room.entrants;
      if (places.join(',') !== Array.from({ length: entrants }, (_, k) => k + 1).join(',')) problems.push(`game ${game}: places ${places.join(',')} entrants ${entrants}`);
      if (new Set(res.map((x) => x.userId)).size !== res.length) problems.push(`game ${game}: user listed twice in results`);
      const paid = res.reduce((a, x) => a + x.prize, 0);
      if (paid !== room.room.prizePool) problems.push(`game ${game}: paid ${paid} pool ${room.room.prizePool}`);
      if (sumPoints(db) !== TOTAL) problems.push(`game ${game}: points ${sumPoints(db)} != ${TOTAL}`);
      if (problems.length > 5) break;
    }
    console.log(`[QA table-sim tour] finished=${finished} problems=${JSON.stringify(problems, null, 1)}`);
    expect(problems).toEqual([]);
  }, 300_000);

  it('tournament: two players busting in the same hand are placed by starting stack (bigger stack finishes higher)', async () => {
    const db = new FakeDB();
    const users = ['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase() }));
    for (const u of users) db.points.set(u.id, 5000);
    const room = makeRoom(db);
    await room.init('place', tourCfg({ payouts: [50, 30, 20] }), 'a', 'A');
    const ws = users.map((u) => wsFor(u.id, u.name));
    for (let i = 0; i < 3; i++) await send(room, ws[i], { t: 'sit', seat: i });
    await send(room, ws[0], { t: 'start' });
    // give unequal stacks before the first hand: a=200, b=60, c=40
    const gs = room.room.gs;
    gs.seats[0].stack = 200;
    gs.seats[1].stack = 60;
    gs.seats[2].stack = 40;
    await tick(room); // start hand
    const h = gs.hand;
    expect(h && !h.done).toBe(true);
    gs.seats[0].hole = ['As', 'Ah'];
    gs.seats[1].hole = ['7c', '2d'];
    gs.seats[2].hole = ['8c', '3d'];
    const popped = ['2s', 'Kd', '9s', '4h', '3s', 'Qc', '5c', 'Jd']; // burn,flop x3,burn,turn,burn,river
    const used = new Set([...popped, 'As', 'Ah', '7c', '2d', '8c', '3d']);
    h.deck = h.deck.filter((c: string) => !used.has(c)).concat([...popped].reverse());
    let g = 0;
    while (!gs.hand.done && g++ < 20) {
      const s = gs.seats[gs.hand.toAct];
      await send(room, ws[users.findIndex((u) => u.id === s.userId)], { t: 'act', action: 'allin' });
    }
    const res = room.room.results as { place: number; userId: string; prize: number }[];
    const placeOf = (id: string) => res.find((x) => x.userId === id)?.place;
    expect(room.room.status).toBe('finished');
    {
      expect(placeOf('a')).toBe(1);
      expect(placeOf('b')).toBe(2); // 60 > 40
      expect(placeOf('c')).toBe(3);
      expect(res.reduce((a, x) => a + x.prize, 0)).toBe(3000);
      expect(res.find((x) => x.place === 1)!.prize).toBe(1500);
    }
  });

  it('tournament: payouts when entrants < payout spots are renormalised and remainder goes to 1st', async () => {
    const db = new FakeDB();
    const users = ['a', 'b'].map((id) => ({ id, name: id.toUpperCase() }));
    for (const u of users) db.points.set(u.id, 5000);
    const room = makeRoom(db);
    await room.init('pay', tourCfg({ buyIn: 333, payouts: [50, 30, 20] }), 'a', 'A');
    const ws = users.map((u) => wsFor(u.id, u.name));
    for (let i = 0; i < 2; i++) await send(room, ws[i], { t: 'sit', seat: i });
    await send(room, ws[0], { t: 'start' });
    let g = 0;
    while (room.room.status === 'running' && g++ < 500) {
      const h = room.room.gs.hand;
      if (h && !h.done && h.toAct !== null) {
        const s = room.room.gs.seats[h.toAct];
        await send(room, ws[users.findIndex((u) => u.id === s.userId)], { t: 'act', action: 'allin' });
      } else await tick(room);
    }
    expect(room.room.status).toBe('finished');
    const res = room.room.results as { place: number; prize: number }[];
    // pool 666, [50,30] renormalised -> floor(416.25)=416, floor(249.75)=249, remainder 1 -> 1st
    expect(res.find((x) => x.place === 1)!.prize).toBe(417);
    expect(res.find((x) => x.place === 2)!.prize).toBe(249);
    expect(sumPoints(db)).toBe(10000);
  });

  it('tournament: early close splits the pool by chips; busted players keep 0', async () => {
    const db = new FakeDB();
    const users = ['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase() }));
    for (const u of users) db.points.set(u.id, 5000);
    const room = makeRoom(db);
    await room.init('early', tourCfg({ buyIn: 1000 }), 'a', 'A');
    const ws = users.map((u) => wsFor(u.id, u.name));
    for (let i = 0; i < 3; i++) await send(room, ws[i], { t: 'sit', seat: i });
    await send(room, ws[0], { t: 'start' });
    const gs = room.room.gs;
    gs.seats[0].stack = 200;
    gs.seats[1].stack = 70;
    gs.seats[2].stack = 30;
    await send(room, ws[0], { t: 'close' });
    expect(room.room.status).toBe('closed');
    const res = room.room.results as { place: number; prize: number; userId: string }[];
    expect(res.map((x) => [x.userId, x.place, x.prize])).toEqual([
      ['a', 1, 2000],
      ['b', 2, 700],
      ['c', 3, 300],
    ]);
    expect(sumPoints(db)).toBe(15000);
  });

  it('tournament: kicked player during a running tournament - chips removed, placed, may still be paid (OBSERVED)', async () => {
    const db = new FakeDB();
    const users = ['h', 'a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase() }));
    for (const u of users) db.points.set(u.id, 5000);
    const room = makeRoom(db);
    await room.init('kick', tourCfg({ buyIn: 1000, payouts: [50, 30, 20] }), 'h', 'H');
    const ws = users.map((u) => wsFor(u.id, u.name));
    for (let i = 1; i < 4; i++) await send(room, ws[i], { t: 'sit', seat: i });
    await send(room, ws[0], { t: 'start' });
    await send(room, ws[0], { t: 'host', op: { k: 'kick', userId: 'a' } });
    // let it play to the end
    let g = 0;
    while (room.room.status === 'running' && g++ < 2000) {
      const h = room.room.gs.hand;
      if (h && !h.done && h.toAct !== null) {
        const s = room.room.gs.seats[h.toAct];
        await send(room, ws[users.findIndex((u) => u.id === s.userId)], { t: 'act', action: 'allin' });
      } else await tick(room);
    }
    await Promise.resolve();
    const res = room.room.results as { place: number; prize: number; userId: string }[];
    console.log('[QA kick] results', JSON.stringify(res));
    expect(res.find((x) => x.userId === 'a')!.place).toBe(3);
    expect(sumPoints(db)).toBe(20000);
  });
});
