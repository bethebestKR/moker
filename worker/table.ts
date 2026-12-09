import { DurableObject } from 'cloudflare:workers';
import { evaluate, secureRandom } from '../src/shared/cards';
import {
  act, eligibleCount, foldOutOfTurn, legalActions, makeSeat, newGame, startHand, type GameState,
} from '../src/shared/engine';
import type {
  ActionType, BlindLevel, ClientMsg, ClientSeat, ClientState, HandRecord, HostOp, PotResult, ServerMsg, TableConfig,
} from '../src/shared/types';
import { statsStatements } from './stats';
import { changePoints, randomId, type Env } from './util';

interface Extra {
  timeBank: number;
  timeouts: number;
  sittingOut: boolean;
  pendingLeave: boolean;
  kicked: boolean;
}

interface Room {
  id: string;
  config: TableConfig;
  hostId: string;
  hostName: string;
  status: 'waiting' | 'running' | 'finished' | 'closed';
  paused: boolean;
  pausedAt: number | null;
  closing: boolean;
  gs: GameState;
  extras: Record<string, Extra>;
  blinds: BlindLevel;
  level: number;
  levelEndsAt: number | null;
  actionDeadline: number | null;
  deadlineKey: string | null;
  usingBank: boolean;
  bankStartedAt: number | null;
  nextHandAt: number | null;
  recordedHand: number;
  entrants: number;
  prizePool: number;
  results: { place: number; userId: string; name: string; prize: number }[];
  lastResult: { pots: PotResult[]; at: number } | null;
  log: string[];
  lastDbSync: string;
  /** when the last connection dropped; the room auto-closes after IDLE_CLOSE_MS with nobody connected */
  emptySince?: number | null;
  /** since when the game could not run (tournament not started / cash table without 2 players) */
  stalledSince?: number | null;
}

export const IDLE_CLOSE_MS = 10 * 60_000;
export const NOSTART_CLOSE_MS = 30 * 60_000;

interface Attachment {
  userId: string;
  name: string;
}

const fmt = (n: number) => n.toLocaleString('en-US');
const SUITS: Record<string, string> = { s: '♠', h: '♥', d: '♦', c: '♣' };
const pc = (cs: string[]) => cs.map((c) => (c[0] === 'T' ? '10' : c[0]) + SUITS[c[1]]).join(' ');

export class TableRoom extends DurableObject<Env> {
  private room: Room | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.room = (await ctx.storage.get<Room>('room')) ?? null;
    });
  }

  /** Serialise all state-mutating work (D1 awaits would otherwise interleave). */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  // ------------------------------------------------------------------ RPC
  async init(id: string, config: TableConfig, hostId: string, hostName: string) {
    return this.run(async () => {
      if (this.room) return;
      const blinds = config.mode === 'cash' ? { sb: config.sb, bb: config.bb, ante: 0 } : { ...config.levels[0] };
      this.room = {
        id, config, hostId, hostName,
        status: config.mode === 'cash' ? 'running' : 'waiting',
        paused: false, pausedAt: null, closing: false,
        gs: newGame(config.maxSeats), extras: {}, blinds, level: 0, levelEndsAt: null,
        actionDeadline: null, deadlineKey: null, usingBank: false, bankStartedAt: null, nextHandAt: null,
        recordedHand: 0, entrants: 0, prizePool: 0, results: [], lastResult: null,
        log: [`테이블 생성 (방장: ${hostName})`], lastDbSync: '', emptySince: Date.now(),
      };
      await this.commit();
    });
  }

  // ------------------------------------------------------------ websockets
  async fetch(req: Request): Promise<Response> {
    const userId = req.headers.get('x-user-id');
    const name = decodeURIComponent(req.headers.get('x-user-name') ?? '');
    if (!userId || !this.room) return new Response('table not ready', { status: 404 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [userId]);
    pair[1].serializeAttachment({ userId, name } satisfies Attachment);
    if (this.room.emptySince) {
      this.room.emptySince = null;
      await this.ctx.storage.put('room', this.room);
    }
    this.send(pair[1], { t: 'state', state: this.view(userId) });
    // connection status changed
    this.broadcast();
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const att = ws.deserializeAttachment() as Attachment;
    let msg: ClientMsg;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    } catch {
      return;
    }
    if (msg.t === 'ping') {
      this.send(ws, { t: 'pong' });
      return;
    }
    await this.run(async () => {
      if (!this.room) return;
      const error = await this.handle(att, msg);
      if (error) this.send(ws, { t: 'error', message: error });
      await this.commit();
    });
  }

  async webSocketClose(ws: WebSocket) {
    try {
      ws.close();
    } catch {}
    await this.onDisconnect(ws);
  }

  async webSocketError(ws: WebSocket) {
    await this.onDisconnect(ws);
  }

  /** start the idle countdown once the last connection is gone */
  private async onDisconnect(ws: WebSocket) {
    await this.run(async () => {
      const r = this.room;
      if (!r) return;
      if (r.status !== 'closed' && !r.emptySince && this.openSockets(ws).length === 0) {
        r.emptySince = Date.now();
        await this.commit();
      } else this.broadcast();
    });
  }

  private noStartMs() {
    return Number(this.env.NOSTART_CLOSE_MS) || NOSTART_CLOSE_MS;
  }

  /** the game can't run: tournament never started, or a cash table that can't deal (not an intentional pause) */
  private stalled(): boolean {
    const r = this.room!;
    if (r.status === 'closed' || r.status === 'finished' || r.paused || this.handLive()) return false;
    if (r.config.mode === 'tournament') return r.status === 'waiting';
    return this.dealable() < 2;
  }

  private idleMs() {
    return Number(this.env.IDLE_CLOSE_MS) || IDLE_CLOSE_MS;
  }

  private openSockets(exclude?: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets().filter((w) => w !== exclude && w.readyState === WebSocket.OPEN);
  }

  async alarm() {
    await this.run(async () => {
      const r = this.room;
      if (!r) return;
      const now = Date.now();
      if (r.stalledSince && now >= r.stalledSince + this.noStartMs() && this.stalled()) {
        this.addLog(r.config.mode === 'tournament' ? '30분 동안 시작되지 않아 토너먼트를 닫습니다 (참가비 환불)' : '30분 동안 게임이 진행되지 않아 테이블을 닫습니다');
        await this.closeTable();
      }
      if (r.emptySince && now >= r.emptySince + this.idleMs() && r.status !== 'closed') {
        if (this.openSockets().length) r.emptySince = null;
        else {
          this.addLog('접속자가 없어 테이블을 자동으로 닫습니다');
          r.paused = false;
          if (this.handLive()) r.closing = true; // finish the hand (auto check/fold), then settle and close
          else await this.closeTable();
        }
      }
      if (!r.paused) {
        if (r.actionDeadline && r.actionDeadline <= now) this.onDeadline(now);
        if (r.levelEndsAt && r.levelEndsAt <= now && r.status === 'running') {
          this.changeLevel(1);
          r.levelEndsAt = now + r.config.levelMinutes * 60_000;
        }
        if (r.nextHandAt && r.nextHandAt <= now) {
          r.nextHandAt = null;
          this.tryStartHand(now);
        }
      }
      await this.commit();
    });
  }

  // -------------------------------------------------------------- helpers
  private sockets(userId?: string): WebSocket[] {
    return userId ? this.ctx.getWebSockets(userId) : this.ctx.getWebSockets();
  }

  private send(ws: WebSocket, m: ServerMsg) {
    try {
      ws.send(JSON.stringify(m));
    } catch {}
  }

  private broadcast() {
    if (!this.room) return;
    const cache = new Map<string, string>();
    for (const ws of this.sockets()) {
      const att = ws.deserializeAttachment() as Attachment | null;
      if (!att) continue;
      let s = cache.get(att.userId);
      if (!s) {
        s = JSON.stringify({ t: 'state', state: this.view(att.userId) } satisfies ServerMsg);
        cache.set(att.userId, s);
      }
      try {
        ws.send(s);
      } catch {}
    }
  }

  private notifyPoints(userId: string, points: number) {
    for (const ws of this.sockets(userId)) this.send(ws, { t: 'points', points });
  }

  private addLog(line: string) {
    const r = this.room!;
    r.log.push(line);
    if (r.log.length > 60) r.log.splice(0, r.log.length - 60);
  }

  private extra(userId: string): Extra {
    const r = this.room!;
    r.extras[userId] ??= { timeBank: r.config.timeBank, timeouts: 0, sittingOut: false, pendingLeave: false, kicked: false };
    return r.extras[userId];
  }

  private seatOf(userId: string): number {
    return this.room!.gs.seats.findIndex((s) => s?.userId === userId);
  }

  private handLive(): boolean {
    const h = this.room!.gs.hand;
    return !!h && !h.done;
  }

  /** Persist, run automatic progress, schedule alarm, broadcast, and sync the lobby row. */
  private async commit() {
    const r = this.room;
    if (!r) return;
    await this.progress();
    if (this.stalled()) r.stalledSince ??= Date.now();
    else r.stalledSince = null;
    await this.ctx.storage.put('room', r);
    const times = (r.paused ? [] : [r.actionDeadline, r.nextHandAt, r.levelEndsAt]).filter((t): t is number => !!t);
    if (r.emptySince) times.push(r.emptySince + this.idleMs());
    if (r.stalledSince) times.push(r.stalledSince + this.noStartMs());
    if (times.length && r.status !== 'closed') await this.ctx.storage.setAlarm(Math.min(...times));
    else await this.ctx.storage.deleteAlarm();
    this.broadcast();
    const players = r.gs.seats.filter(Boolean).length;
    const cfgJson = JSON.stringify(r.config);
    const key = `${r.status}:${players}:${cfgJson}`;
    if (key !== r.lastDbSync) {
      r.lastDbSync = key;
      await this.env.DB.prepare('UPDATE game_tables SET status = ?, players = ?, config = ? WHERE id = ?').bind(r.status, players, cfgJson, r.id).run();
      await this.ctx.storage.put('room', r);
    }
  }

  // -------------------------------------------------------------- messages
  private async handle(att: Attachment, msg: ClientMsg): Promise<string | void> {
    const r = this.room!;
    const { userId, name } = att;
    const cfg = r.config;
    const mySeat = this.seatOf(userId);
    const isHost = userId === r.hostId;
    if (r.status === 'closed' && msg.t !== 'close') return '닫힌 테이블입니다';

    switch (msg.t) {
      case 'sit': {
        if (mySeat >= 0) return '이미 앉아 있습니다';
        const seat = Math.floor(msg.seat);
        if (!(seat >= 0 && seat < cfg.maxSeats) || r.gs.seats[seat]) return '빈 자리가 아닙니다';
        if (r.extras[userId]?.kicked) return '방장에 의해 퇴장되었습니다';
        let stack: number;
        if (cfg.mode === 'cash') {
          const buyIn = Math.floor(Number(msg.buyIn));
          if (!(buyIn >= cfg.minBuyIn && buyIn <= cfg.maxBuyIn)) return `바이인은 ${fmt(cfg.minBuyIn)} ~ ${fmt(cfg.maxBuyIn)}`;
          const bal = await changePoints(this.env, userId, -buyIn, `캐시 바이인: ${cfg.name}`, r.id);
          if (bal === null) return '포인트가 부족합니다';
          this.notifyPoints(userId, bal);
          stack = buyIn;
        } else {
          if (r.status !== 'waiting') return '이미 시작된 토너먼트입니다';
          const bal = await changePoints(this.env, userId, -cfg.buyIn, `토너먼트 참가비: ${cfg.name}`, r.id);
          if (bal === null) return '포인트가 부족합니다';
          this.notifyPoints(userId, bal);
          r.entrants++;
          r.prizePool += cfg.buyIn;
          stack = cfg.startingStack;
        }
        if (r.gs.seats[seat]) {
          // seat got taken while awaiting (should not happen due to queue) — refund
          const refund = cfg.mode === 'cash' ? stack : cfg.buyIn;
          const bal = await changePoints(this.env, userId, refund, '자리 충돌 환불', r.id);
          if (bal !== null) this.notifyPoints(userId, bal);
          return '빈 자리가 아닙니다';
        }
        r.gs.seats[seat] = makeSeat(seat, userId, name, stack);
        // joining a cash game already in progress: post a live big blind on the first hand
        if (cfg.mode === 'cash' && r.gs.handNo > 0 && this.dealable() >= 3) r.gs.seats[seat]!.postBB = true;
        const ex = this.extra(userId);
        ex.sittingOut = false;
        ex.pendingLeave = false;
        ex.timeouts = 0;
        this.addLog(`${name} 착석 (${fmt(stack)})`);
        return;
      }
      case 'leave': {
        if (mySeat < 0) return;
        return this.leaveSeat(userId, false);
      }
      case 'sitout': {
        if (mySeat < 0) return;
        const ex = this.extra(userId);
        ex.sittingOut = !!msg.value;
        ex.timeouts = 0;
        this.addLog(`${name} ${ex.sittingOut ? '자리 비움' : '복귀'}`);
        return;
      }
      case 'rebuy': {
        if (cfg.mode !== 'cash') return '캐시 게임에서만 가능합니다';
        if (mySeat < 0) return '앉아 있지 않습니다';
        const s = r.gs.seats[mySeat]!;
        if (this.handLive() && s.inHand) return '핸드가 끝난 뒤에 충전할 수 있습니다';
        const amount = Math.floor(Number(msg.amount));
        if (!(amount > 0) || s.stack + amount > cfg.maxBuyIn) return `최대 ${fmt(cfg.maxBuyIn)}까지 보유할 수 있습니다`;
        const bal = await changePoints(this.env, userId, -amount, `캐시 리바이: ${cfg.name}`, r.id);
        if (bal === null) return '포인트가 부족합니다';
        this.notifyPoints(userId, bal);
        s.stack += amount;
        this.extra(userId).sittingOut = false;
        this.addLog(`${name} 칩 충전 +${fmt(amount)}`);
        return;
      }
      case 'act': {
        if (mySeat < 0) return '앉아 있지 않습니다';
        const amount = msg.amount === undefined ? 0 : Number(msg.amount);
        if (!Number.isFinite(amount)) return '금액이 올바르지 않습니다';
        return this.doAct(mySeat, msg.action, amount, false);
      }
      case 'start': {
        if (!isHost) return '방장만 시작할 수 있습니다';
        if (cfg.mode !== 'tournament' || r.status !== 'waiting') return;
        if (r.gs.seats.filter(Boolean).length < 2) return '2명 이상 필요합니다';
        r.status = 'running';
        r.level = 0;
        r.blinds = { ...cfg.levels[0] };
        r.levelEndsAt = cfg.blindMode === 'timer' ? Date.now() + cfg.levelMinutes * 60_000 : null;
        this.addLog(`토너먼트 시작! 참가 ${r.entrants}명, 상금 ${fmt(r.prizePool)}`);
        r.nextHandAt = Date.now() + 1500;
        return;
      }
      case 'close': {
        if (!isHost) return '방장만 닫을 수 있습니다';
        if (this.handLive()) {
          r.closing = true;
          this.addLog('방장이 테이블을 닫습니다. 이번 핸드 후 종료');
          return;
        }
        await this.closeTable();
        return;
      }
      case 'host': {
        if (!isHost) return '방장만 가능합니다';
        return this.hostOp(msg.op);
      }
    }
  }

  private async hostOp(op: HostOp): Promise<string | void> {
    const r = this.room!;
    const cfg = r.config;
    const now = Date.now();
    switch (op.k) {
      case 'levelUp':
      case 'levelDown':
        this.changeLevel(op.k === 'levelUp' ? 1 : -1);
        if (r.levelEndsAt) r.levelEndsAt = now + cfg.levelMinutes * 60_000;
        return;
      case 'setBlinds': {
        const sb = Math.floor(op.sb), bb = Math.floor(op.bb), ante = Math.floor(op.ante);
        if (!(sb >= 1 && bb >= sb && ante >= 0)) return '블라인드 값을 확인하세요';
        r.blinds = { sb, bb, ante };
        if (cfg.mode === 'cash') {
          cfg.sb = sb;
          cfg.bb = bb;
        }
        this.addLog(`방장: 블라인드 ${fmt(sb)}/${fmt(bb)}${ante ? ` 앤티 ${fmt(ante)}` : ''} (다음 핸드부터)`);
        return;
      }
      case 'pause': {
        if (op.value === r.paused) return;
        if (op.value) {
          r.paused = true;
          r.pausedAt = now;
          this.addLog('방장: 일시정지 (현재 핸드는 계속 진행, 타이머 정지)');
        } else {
          const shift = now - (r.pausedAt ?? now);
          r.paused = false;
          r.pausedAt = null;
          if (r.actionDeadline) r.actionDeadline += shift;
          if (r.levelEndsAt) r.levelEndsAt += shift;
          if (r.bankStartedAt) r.bankStartedAt += shift;
          if (r.nextHandAt) r.nextHandAt = Math.max(r.nextHandAt + shift, now + 1000);
          this.addLog('방장: 게임 재개');
        }
        return;
      }
      case 'setTimes': {
        const at = Math.min(120, Math.max(5, Math.floor(op.actionTime)));
        const tb = Math.min(300, Math.max(0, Math.floor(op.timeBank)));
        cfg.actionTime = at;
        cfg.timeBank = tb;
        for (const ex of Object.values(r.extras)) ex.timeBank = tb;
        this.addLog(`방장: 액션 시간 ${at}초, 타임뱅크 ${tb}초`);
        return;
      }
      case 'setBuyIn': {
        if (cfg.mode !== 'cash') return;
        const min = Math.floor(op.minBuyIn), max = Math.floor(op.maxBuyIn);
        if (!(min >= 1 && max >= min)) return '바이인 범위를 확인하세요';
        cfg.minBuyIn = min;
        cfg.maxBuyIn = max;
        this.addLog(`방장: 바이인 ${fmt(min)} ~ ${fmt(max)}`);
        return;
      }
      case 'kick': {
        if (op.userId === r.hostId) return;
        const seat = this.seatOf(op.userId);
        if (seat < 0) return;
        this.extra(op.userId).kicked = true;
        return this.leaveSeat(op.userId, true);
      }
    }
  }

  private changeLevel(dir: 1 | -1) {
    const r = this.room!;
    const cfg = r.config;
    if (cfg.mode === 'tournament') {
      r.level = Math.max(0, r.level + dir);
      const lv = cfg.levels[r.level];
      if (lv) r.blinds = { ...lv };
      else {
        const last = cfg.levels[cfg.levels.length - 1];
        const mult = 2 ** (r.level - cfg.levels.length + 1);
        r.blinds = { sb: last.sb * mult, bb: last.bb * mult, ante: last.ante * mult };
      }
    } else {
      const f = dir > 0 ? 2 : 0.5;
      const sb = Math.max(1, Math.round(r.blinds.sb * f));
      r.blinds = { sb, bb: Math.max(sb, Math.round(r.blinds.bb * f)), ante: Math.round(r.blinds.ante * f) };
      cfg.sb = r.blinds.sb;
      cfg.bb = r.blinds.bb;
    }
    const b = r.blinds;
    this.addLog(`블라인드 ${dir > 0 ? '업' : '다운'} ▶ ${cfg.mode === 'tournament' ? `Lv.${r.level + 1} ` : ''}${fmt(b.sb)}/${fmt(b.bb)}${b.ante ? ` 앤티 ${fmt(b.ante)}` : ''}${this.handLive() ? ' (다음 핸드부터)' : ''}`);
  }

  private async leaveSeat(userId: string, kicked: boolean): Promise<string | void> {
    const r = this.room!;
    const seat = this.seatOf(userId);
    const s = r.gs.seats[seat]!;
    const ex = this.extra(userId);
    if (r.config.mode === 'tournament') {
      if (r.status === 'waiting') {
        r.gs.seats[seat] = null;
        r.entrants--;
        r.prizePool -= r.config.buyIn;
        const bal = await changePoints(this.env, userId, r.config.buyIn, `토너먼트 등록 취소: ${r.config.name}`, r.id);
        if (bal !== null) this.notifyPoints(userId, bal);
        this.addLog(`${s.name} ${kicked ? '강퇴' : '등록 취소'}`);
        return;
      }
      if (r.status === 'running') {
        if (!kicked) return '토너먼트 진행 중에는 나갈 수 없습니다. 자리 비움을 사용하세요';
        ex.pendingLeave = true;
        ex.sittingOut = true;
        this.addLog(`${s.name} 강퇴 (칩 몰수)`);
        // if a hand is running, onHandEnd records it first and then removes the player
        const wasLive = this.handLive();
        if (wasLive && !s.allIn) foldOutOfTurn(r.gs, seat);
        if (!wasLive) await this.removeBusted(true);
        return;
      }
      r.gs.seats[seat] = null;
      return;
    }
    // cash
    if (this.handLive() && s.inHand && !s.folded && s.allIn) {
      // all-in players keep their stake in the pot; they leave when the hand ends
      ex.pendingLeave = true;
      this.addLog(`${s.name} ${kicked ? '강퇴' : '퇴장'} 예정 (올인 · 핸드 종료 후 정산)`);
      return;
    }
    if (this.handLive() && s.inHand && !s.folded) {
      ex.pendingLeave = true;
      if (r.gs.hand!.toAct === seat) this.doAct(seat, 'fold', 0, false);
      else foldOutOfTurn(r.gs, seat);
      this.addLog(`${s.name} ${kicked ? '강퇴' : '퇴장'} (핸드 종료 후 정산)`);
      // settlement happens in onHandEnd (after the hand is recorded), even if this fold ended the hand
      return;
    }
    if (this.handLive() && s.inHand) {
      ex.pendingLeave = true; // already folded; settle after hand
      return;
    }
    await this.cashOut(seat, kicked ? '강퇴 정산' : '캐시 아웃');
  }

  private async cashOut(seat: number, reason: string) {
    const r = this.room!;
    const s = r.gs.seats[seat]!;
    r.gs.seats[seat] = null;
    const ex = this.extra(s.userId);
    ex.pendingLeave = false;
    if (s.stack > 0) {
      const bal = await changePoints(this.env, s.userId, s.stack, `${reason}: ${r.config.name}`, r.id);
      if (bal !== null) this.notifyPoints(s.userId, bal);
    }
    this.addLog(`${s.name} 일어남 (${fmt(s.stack)} 정산)`);
  }

  private async cashOutPending() {
    const r = this.room!;
    for (const s of r.gs.seats) {
      if (s && r.extras[s.userId]?.pendingLeave) await this.cashOut(s.seat, '캐시 아웃');
    }
  }

  private doAct(seat: number, action: ActionType, amount: number, timeout: boolean): string | void {
    const r = this.room!;
    const h = r.gs.hand;
    if (!h || h.done) return '진행 중인 핸드가 없습니다';
    const s = r.gs.seats[seat]!;
    const ex = this.extra(s.userId);
    const streetBefore = h.street;
    const res = act(r.gs, seat, action, amount, timeout);
    if (!res.ok) return res.error;
    const logStreet = () => {
      if (h.street === streetBefore || h.street === 'showdown') return;
      const name = { preflop: '프리플랍', flop: '플랍', turn: '턴', river: '리버' }[h.street];
      const cards = h.street === 'flop' ? h.board.slice(0, 3) : h.board.slice(-1);
      this.addLog(`▸ ${name} ${pc(cards)}`);
    };
    if (!timeout) ex.timeouts = 0;
    if (r.usingBank && r.bankStartedAt && r.deadlineKey?.startsWith(`${h.handNo}:${seat}:`)) {
      ex.timeBank = Math.max(0, ex.timeBank - Math.ceil((Date.now() - r.bankStartedAt) / 1000));
    }
    const last = h.actions[h.actions.length - 1];
    if (last && last.seat === seat) {
      const label = { fold: '폴드', timeout: '시간초과 폴드', check: '체크', call: '콜', bet: '벳', raise: '레이즈', allin: '올인', sb: 'SB', bb: 'BB', ante: '앤티' }[last.type];
      this.addLog(`${s.name} ${label}${last.amount ? ` ${fmt(last.amount)}` : ''}${last.type === 'raise' || last.type === 'bet' ? ` (→${fmt(last.to)})` : ''}`);
    }
    if (h.done && h.street === 'showdown') this.addLog(`▸ 보드 ${pc(h.board)}`);
    else logStreet();
  }

  private onDeadline(now: number) {
    const r = this.room!;
    const h = r.gs.hand;
    if (!h || h.done || h.toAct === null) {
      r.actionDeadline = null;
      return;
    }
    const s = r.gs.seats[h.toAct]!;
    const ex = this.extra(s.userId);
    if (!r.usingBank && ex.timeBank > 0) {
      r.usingBank = true;
      r.bankStartedAt = now;
      r.actionDeadline = now + ex.timeBank * 1000;
      return;
    }
    if (r.usingBank) ex.timeBank = 0;
    ex.timeouts++;
    const l = legalActions(r.gs, h.toAct);
    this.doAct(h.toAct, l?.check ? 'check' : 'fold', 0, !l?.check);
    if (ex.timeouts >= 2 && !ex.sittingOut) {
      ex.sittingOut = true;
      this.addLog(`${s.name} 연속 시간초과로 자리 비움 처리`);
    }
  }

  /** Automatic transitions: auto-act for away players, timers, hand end, next hand. */
  private async progress() {
    const r = this.room!;
    const now = Date.now();
    let guard = 0;
    while (guard++ < 50) {
      const h = r.gs.hand;
      if (!h || h.done || h.toAct === null) break;
      const s = r.gs.seats[h.toAct]!;
      const ex = this.extra(s.userId);
      if (!(ex.sittingOut || ex.pendingLeave)) break;
      const l = legalActions(r.gs, h.toAct);
      this.doAct(h.toAct, l?.check ? 'check' : 'fold', 0, false);
    }
    const h = r.gs.hand;
    if (h && !h.done && h.toAct !== null) {
      const key = `${h.handNo}:${h.toAct}:${h.actions.length}`;
      if (key !== r.deadlineKey) {
        r.deadlineKey = key;
        r.usingBank = false;
        r.bankStartedAt = null;
        r.actionDeadline = now + r.config.actionTime * 1000;
      }
    } else {
      r.actionDeadline = null;
      r.deadlineKey = null;
      r.usingBank = false;
    }

    if (h && h.done && r.recordedHand !== h.handNo) {
      r.recordedHand = h.handNo;
      await this.onHandEnd(now);
    }

    if (r.status === 'running' && !r.paused && !this.handLive() && !r.nextHandAt) {
      if (this.dealable() >= 2) r.nextHandAt = now + 1500;
    }
  }

  private dealable(): number {
    const r = this.room!;
    let n = 0;
    for (const s of r.gs.seats) {
      if (!s || s.stack <= 0) continue;
      const ex = this.extra(s.userId);
      if (r.config.mode === 'cash' && (ex.sittingOut || ex.pendingLeave)) continue;
      n++;
    }
    return n;
  }

  private tryStartHand(now: number) {
    const r = this.room!;
    if (r.status !== 'running' || r.paused || r.closing || this.handLive()) return;
    for (const s of r.gs.seats) {
      if (!s) continue;
      const ex = this.extra(s.userId);
      s.dealIn = r.config.mode === 'tournament' ? s.stack > 0 : s.stack > 0 && !ex.sittingOut && !ex.pendingLeave;
    }
    if (eligibleCount(r.gs) < 2) return;
    r.lastResult = null;
    if (startHand(r.gs, r.blinds, secureRandom, now)) {
      const h = r.gs.hand!;
      this.addLog(`── 핸드 #${h.handNo} · ${fmt(h.sb)}/${fmt(h.bb)}${h.ante ? ` 앤티 ${fmt(h.ante)}` : ''} ──`);
    }
  }

  private async onHandEnd(now: number) {
    const r = this.room!;
    const gs = r.gs;
    const h = gs.hand!;
    r.lastResult = { pots: h.pots, at: now };
    for (const p of h.pots) {
      for (const w of p.winners) this.addLog(`🏆 ${w.name} +${fmt(w.amount)}${w.hand ? ` (${w.hand})` : ''}`);
    }
    // record history
    const players = gs.seats.filter((s) => s && s.hole.length === 2)!.map((s) => ({
      seat: s!.seat, userId: s!.userId, name: s!.name, startStack: s!.startStack, endStack: s!.stack, hole: s!.hole,
    }));
    const shown: Record<string, string[]> = {};
    for (const [seat, cards] of Object.entries(h.shown)) {
      const u = gs.seats[Number(seat)]?.userId;
      if (u) shown[u] = cards;
    }
    const id = randomId(10);
    const rec: HandRecord = {
      id, tableId: r.id, tableName: r.config.name, mode: r.config.mode, handNo: h.handNo,
      startedAt: h.startedAt, endedAt: now, sb: h.sb, bb: h.bb, ante: h.ante, dealerSeat: h.dealer,
      players, board: h.board, actions: h.actions, pots: h.pots, shown,
    };
    try {
      await this.env.DB.batch([
        this.env.DB.prepare('INSERT INTO hands (id, table_id, table_name, mode, hand_no, started_at, ended_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(id, r.id, r.config.name, r.config.mode, h.handNo, h.startedAt, now, JSON.stringify(rec)),
        ...players.map((p) =>
          this.env.DB.prepare('INSERT INTO hand_players (hand_id, user_id, seat, net, hole, ended_at) VALUES (?, ?, ?, ?, ?, ?)')
            .bind(id, p.userId, p.seat, p.endStack - p.startStack, JSON.stringify(p.hole), now),
        ),
        ...statsStatements(this.env, rec),
      ]);
    } catch (e) {
      console.error('history write failed', e);
    }

    const showdown = h.street === 'showdown';
    r.nextHandAt = now + (showdown ? 6000 : 3000);

    if (r.config.mode === 'cash') {
      await this.cashOutPending();
      for (const s of gs.seats) if (s && s.stack === 0) this.extra(s.userId).sittingOut = true;
    } else {
      await this.removeBusted(false);
    }
    if (r.closing) await this.closeTable();
  }

  private async removeBusted(_fromKick: boolean) {
    const r = this.room!;
    const gs = r.gs;
    const busted = gs.seats.filter((s) => s && (s.stack === 0 || r.extras[s.userId]?.pendingLeave)).sort((a, b) => b!.startStack - a!.startStack);
    const remaining = gs.seats.filter((s) => s && s.stack > 0 && !r.extras[s.userId]?.pendingLeave).length;
    busted.forEach((s, i) => {
      const place = remaining + 1 + i;
      r.results.push({ place, userId: s!.userId, name: s!.name, prize: 0 });
      gs.seats[s!.seat] = null;
      r.extras[s!.userId].pendingLeave = false;
      this.addLog(`💀 ${s!.name} 탈락 (${place}위)`);
    });
    if (r.status === 'running' && remaining <= 1) {
      const winner = gs.seats.find((s) => s && s.stack > 0);
      if (winner) r.results.push({ place: 1, userId: winner.userId, name: winner.name, prize: 0 });
      await this.finishTournament();
    }
  }

  private async finishTournament(byChips = false) {
    const r = this.room!;
    r.status = 'finished';
    r.nextHandAt = null;
    r.levelEndsAt = null;
    r.results.sort((a, b) => a.place - b.place);
    const pool = r.prizePool;
    if (byChips) {
      // host closed early: split pool proportionally to chips
      const alive = r.gs.seats.filter((s) => s && s.stack > 0);
      const chips = alive.reduce((a, s) => a + s!.stack, 0);
      let paid = 0;
      alive.sort((a, b) => b!.stack - a!.stack).forEach((s, i) => {
        const prize = Math.floor((pool * s!.stack) / chips);
        paid += prize;
        r.results.push({ place: i + 1, userId: s!.userId, name: s!.name, prize });
      });
      // rounding remainder goes to the chip leader (same as normal payouts: remainder to 1st)
      const first = r.results.find((x) => x.place === 1);
      if (first) first.prize += pool - paid;
      r.results.sort((a, b) => a.place - b.place);
    } else {
      const n = Math.min(r.config.payouts.length, r.entrants);
      const pcts = r.config.payouts.slice(0, n);
      const tot = pcts.reduce((a, b) => a + b, 0);
      let paid = 0;
      const prizes = pcts.map((p) => Math.floor((pool * p) / tot));
      paid = prizes.reduce((a, b) => a + b, 0);
      if (prizes.length) prizes[0] += pool - paid;
      for (const res of r.results) res.prize = prizes[res.place - 1] ?? 0;
    }
    for (const res of r.results) {
      if (res.prize > 0) {
        const bal = await changePoints(this.env, res.userId, res.prize, `토너먼트 상금 ${res.place}위: ${r.config.name}`, r.id);
        if (bal !== null) this.notifyPoints(res.userId, bal);
      }
    }
    const now = Date.now();
    if (r.results.length) {
      await this.env.DB.batch(
        r.results.map((res) =>
          this.env.DB.prepare('INSERT INTO tournament_results (table_id, table_name, user_id, place, prize, entrants, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .bind(r.id, r.config.name, res.userId, res.place, res.prize, r.entrants, now),
        ),
      );
    }
    const first = r.results.find((x) => x.place === 1);
    this.addLog(`🎉 토너먼트 종료! 우승: ${first?.name ?? '-'} (${fmt(first?.prize ?? 0)})`);
  }

  private async closeTable() {
    const r = this.room!;
    r.closing = false;
    if (r.config.mode === 'cash') {
      for (const s of r.gs.seats) if (s) await this.cashOut(s.seat, '테이블 종료 정산');
    } else if (r.status === 'waiting') {
      for (const s of r.gs.seats) {
        if (!s) continue;
        const bal = await changePoints(this.env, s.userId, r.config.buyIn, `토너먼트 취소 환불: ${r.config.name}`, r.id);
        if (bal !== null) this.notifyPoints(s.userId, bal);
        r.gs.seats[s.seat] = null;
      }
      r.prizePool = 0;
    } else if (r.status === 'running') {
      await this.finishTournament(true);
    }
    r.status = 'closed';
    r.nextHandAt = null;
    r.actionDeadline = null;
    r.levelEndsAt = null;
    this.addLog('테이블이 종료되었습니다');
  }

  // ------------------------------------------------------------------ view
  private view(userId: string): ClientState {
    const r = this.room!;
    const gs = r.gs;
    const h = gs.hand;
    const online = new Set(this.sockets().map((ws) => (ws.deserializeAttachment() as Attachment | null)?.userId));
    const winners = new Set<number>();
    if (h?.done) for (const p of h.pots) for (const w of p.winners) winners.add(w.seat);
    const seats: (ClientSeat | null)[] = gs.seats.map((s) => {
      if (!s) return null;
      const ex = this.extra(s.userId);
      const showAll = h?.done && h.shown[s.seat];
      const cards: (string | null)[] = !h || !s.inHand || s.hole.length === 0 || (s.folded && s.userId !== userId)
        ? []
        : s.userId === userId || showAll
          ? s.hole
          : [null, null];
      return {
        seat: s.seat, userId: s.userId, name: s.name, stack: s.stack, bet: h && !h.done ? s.bet : 0,
        folded: s.folded, allIn: s.allIn, inHand: !!h && s.inHand, cards, sittingOut: ex.sittingOut,
        connected: online.has(s.userId), timeBank: ex.timeBank, lastAction: s.lastAction,
        handName: h?.handNames[s.seat], winner: winners.has(s.seat),
        best: h?.done && winners.has(s.seat) && h.shown[s.seat] && h.board.length === 5 ? evaluate([...s.hole, ...h.board]).best : undefined,
        leaving: ex.pendingLeave || ex.kicked,
      };
    });
    const mySeat = this.seatOf(userId);
    const pots = h ? (h.done ? [] : h.collected) : [];
    const lv = r.config.levels;
    return {
      tableId: r.id, config: r.config, hostId: r.hostId, hostName: r.hostName, status: r.status, paused: r.paused,
      serverNow: Date.now(), handNo: gs.handNo, dealerSeat: h ? h.dealer : gs.dealer, seats,
      board: h ? h.board : [], pot: pots.reduce((a, b) => a + b, 0), pots,
      street: h && !h.done ? h.street : h?.done ? 'showdown' : null,
      toAct: h && !h.done ? h.toAct : null, actionDeadline: r.actionDeadline, usingTimeBank: r.usingBank,
      currentBet: h && !h.done ? h.currentBet : 0, blinds: r.blinds,
      handBlinds: h && !h.done ? { sb: h.sb, bb: h.bb, ante: h.ante } : null,
      me: {
        userId, seat: mySeat >= 0 ? mySeat : null,
        legal: mySeat >= 0 ? legalActions(gs, mySeat) : null,
        pendingLeave: !!r.extras[userId]?.pendingLeave,
      },
      tournament: r.config.mode === 'tournament'
        ? {
          level: r.level + 1, nextLevelAt: r.levelEndsAt,
          nextBlinds: lv[r.level + 1] ?? null, prizePool: r.prizePool, entrants: r.entrants,
          playersLeft: gs.seats.filter((s) => s && s.stack > 0).length, results: r.results,
        }
        : null,
      lastResult: r.lastResult,
      log: r.log.slice(-40),
    };
  }
}
