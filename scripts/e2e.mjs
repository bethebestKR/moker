// End-to-end smoke test against a running `wrangler dev` (default http://127.0.0.1:8787).
// Usage: node scripts/e2e.mjs [baseUrl]
const BASE = process.argv[2] ?? 'http://127.0.0.1:8787';
const sfx = Math.random().toString(36).slice(2, 6);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? '  ✔ ' : '  ✘ ') + m); if (!c) fails++; };

async function api(path, token, body) {
  const r = await fetch(BASE + '/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(path + ': ' + j.error);
  return j;
}
async function user(name) {
  try { return await api('/register', null, { username: name, password: 'pw1234' }); }
  catch { return await api('/login', null, { username: name, password: 'pw1234' }); }
}
function client(tableId, token, name, autoplay = true) {
  const ws = new WebSocket(BASE.replace('http', 'ws') + `/api/tables/${tableId}/ws?token=${token}`);
  const c = { ws, state: null, errors: [], name, autoplay, send: (m) => ws.send(JSON.stringify(m)) };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'state') {
      c.state = m.state;
      const l = m.state.me.legal;
      if (l && c.autoplay && !c.pending) {
        c.pending = true;
        setTimeout(() => {
          c.pending = false;
          const r = Math.random();
          if (r < 0.15 && !l.check) c.send({ t: 'act', action: 'fold' });
          else if (r < 0.75 || !l.raise) c.send({ t: 'act', action: l.check ? 'check' : 'call' });
          else c.send({ t: 'act', action: 'raise', amount: Math.random() < 0.2 ? l.raise.max : l.raise.min });
        }, 20);
      }
    }
    if (m.t === 'error') c.errors.push(m.message);
  };
  c.open = new Promise((r) => (ws.onopen = r));
  return c;
}
const pts = async (tok) => (await api('/me', tok)).user.points;

const admin = await user('admin');
console.log('admin isAdmin:', admin.user.isAdmin);
const A = await user('alice_' + sfx), B = await user('bob_' + sfx), C = await user('carl_' + sfx);
for (const u of [A, B, C]) await api('/admin/points', admin.token, { userId: u.user.id, delta: 10000, reason: 'test' });
ok((await pts(A.token)) === 10000, 'admin granted 10000 points');

console.log('CASH GAME');
const { id: cash } = await api('/tables', A.token, { name: 'cash ' + sfx, mode: 'cash', maxSeats: 6, actionTime: 10, timeBank: 0, sb: 10, bb: 20, minBuyIn: 400, maxBuyIn: 2000 });
const cs = [client(cash, A.token, 'A'), client(cash, B.token, 'B'), client(cash, C.token, 'C')];
await Promise.all(cs.map((c) => c.open));
cs.forEach((c, i) => c.send({ t: 'sit', seat: i, buyIn: 1000 }));
await sleep(500);
ok((await pts(A.token)) === 9000, 'buy-in deducted');
// host ops
cs[0].send({ t: 'host', op: { k: 'levelUp' } });
await sleep(300);
ok(cs[1].state.blinds.bb === 40, 'host level up doubles cash blinds');
cs[0].send({ t: 'host', op: { k: 'setBlinds', sb: 10, bb: 20, ante: 0 } });
cs[1].send({ t: 'host', op: { k: 'levelUp' } });
await sleep(300);
ok(cs[1].errors.some((e) => e.includes('방장')), 'non-host cannot use host ops');
// play for a while
const t0 = Date.now();
while (Date.now() - t0 < 25000 && (cs[0].state.handNo ?? 0) < 6) await sleep(300);
ok(cs[0].state.handNo >= 3, `played hands: ${cs[0].state.handNo}`);
const stacks = cs[0].state.seats.filter(Boolean).reduce((a, s) => a + s.stack + s.bet, 0) + cs[0].state.pot;
ok(stacks <= 3000, 'chips on table never exceed buy-ins: ' + stacks);
const otherView = cs[1].state.seats[0];
ok(!cs[1].state.street || cs[1].state.street === 'showdown' || otherView.cards.every((c) => c === null) || otherView.cards.length === 0, 'opponent hole cards hidden from others');
for (const c of cs) c.autoplay = true;
// everyone leaves
cs.forEach((c) => c.send({ t: 'leave' }));
const t1 = Date.now();
while (Date.now() - t1 < 20000 && cs[0].state.seats.some(Boolean)) await sleep(300);
ok(!cs[0].state.seats.some(Boolean), 'all players cashed out');
const total = (await pts(A.token)) + (await pts(B.token)) + (await pts(C.token));
ok(total === 30000, 'points conserved after cash game: ' + total);
const hist = await api('/history', A.token);
ok(hist.hands.length >= 3, 'history recorded: ' + hist.hands.length);
const h = (await api('/history/' + hist.hands[0].id, A.token)).hand;
ok(h.players.find((p) => p.userId === A.user.id).hole.length === 2, 'own hole cards visible in history');
const others = h.players.filter((p) => p.userId !== A.user.id);
ok(others.every((p) => p.hole.length === 0 || h.shown[p.userId]), 'others hidden unless shown');
cs.forEach((c) => c.ws.close());

console.log('TOURNAMENT (manual blinds)');
const { id: tour } = await api('/tables', B.token, { name: 'tour ' + sfx, mode: 'tournament', maxSeats: 3, actionTime: 10, timeBank: 0, buyIn: 1000, startingStack: 1000, blindMode: 'manual', payouts: [70, 30] });
const ts = [client(tour, A.token, 'A'), client(tour, B.token, 'B'), client(tour, C.token, 'C')];
await Promise.all(ts.map((c) => c.open));
ts.forEach((c, i) => c.send({ t: 'sit', seat: i }));
await sleep(500);
ok(ts[0].state.tournament.prizePool === 3000, 'prize pool 3000');
ts[1].send({ t: 'start' });
await sleep(300);
ok(ts[0].state.status === 'running', 'host started tournament');
// host keeps raising blinds so it ends quickly
const t2 = Date.now();
while (Date.now() - t2 < 60000 && ts[0].state.status !== 'finished') {
  ts[1].send({ t: 'host', op: { k: 'levelUp' } });
  await sleep(1500);
}
ok(ts[0].state.status === 'finished', 'tournament finished');
const res = ts[0].state.tournament.results;
console.log('  results', res.map((r) => `${r.place}:${r.name}:${r.prize}`).join(' '));
ok(res.reduce((a, r) => a + r.prize, 0) === 3000, 'prizes sum to pool');
const total2 = (await pts(A.token)) + (await pts(B.token)) + (await pts(C.token));
ok(total2 === 30000, 'points conserved after tournament: ' + total2);
ts.forEach((c) => c.ws.close());
console.log(fails ? `FAILED (${fails})` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
