import { DurableObject } from 'cloudflare:workers';
import {
  deal, dealerView, fold, newDealerRoom, nextStreet, reveal, sit, stand,
  type DealerMsg, type DealerServerMsg, type DealerState,
} from '../src/shared/dealer';
import type { Env } from './util';

/** close the room after this long with nobody connected */
export const DEALER_IDLE_MS = 10 * 60_000;

interface Attachment {
  userId: string;
  name: string;
}

/** Offline dealer mode room: one Durable Object per room. No chips, no points. */
export class DealerRoom extends DurableObject<Env> {
  private room: DealerState | null = null;
  private lastDbSync = '';

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.room = (await ctx.storage.get<DealerState>('room')) ?? null;
    });
  }

  async init(id: string, name: string, hostId: string, hostName: string) {
    if (this.room) return;
    this.room = newDealerRoom(id, name, hostId, hostName);
    await this.ctx.storage.put('room', this.room);
    await this.markEmpty();
  }

  private async markEmpty() {
    await this.ctx.storage.put('emptySince', Date.now());
    await this.ctx.storage.setAlarm(Date.now() + this.idleMs());
  }

  private idleMs() {
    return Number(this.env.IDLE_CLOSE_MS) || DEALER_IDLE_MS;
  }

  private openSockets(exclude?: WebSocket) {
    return this.ctx.getWebSockets().filter((w) => w !== exclude && w.readyState === WebSocket.OPEN);
  }

  async alarm() {
    const r = this.room;
    if (!r || r.closed) return;
    const since = await this.ctx.storage.get<number>('emptySince');
    if (!since || this.openSockets().length) return;
    if (Date.now() < since + this.idleMs()) {
      await this.ctx.storage.setAlarm(since + this.idleMs());
      return;
    }
    r.closed = true;
    await this.ctx.storage.put('room', r);
    await this.syncLobby();
  }

  async fetch(req: Request): Promise<Response> {
    const userId = req.headers.get('x-user-id');
    const name = decodeURIComponent(req.headers.get('x-user-name') ?? '');
    if (!userId || !this.room) return new Response('room not ready', { status: 404 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [userId]);
    pair[1].serializeAttachment({ userId, name } satisfies Attachment);
    await this.ctx.storage.delete('emptySince');
    await this.ctx.storage.deleteAlarm();
    this.broadcast();
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const r = this.room;
    if (!r) return;
    const att = ws.deserializeAttachment() as Attachment;
    let m: DealerMsg;
    try {
      m = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    } catch {
      return;
    }
    if (m.t === 'ping') return this.send(ws, { t: 'pong' });
    if (r.closed) return this.send(ws, { t: 'error', message: '종료된 방입니다' });
    let error: string | null = null;
    switch (m.t) {
      case 'sit': error = sit(r, att.userId, att.name, Number(m.seat)); break;
      case 'stand': error = stand(r, att.userId); break;
      case 'deal': error = deal(r); break;
      case 'street': error = nextStreet(r); break;
      case 'fold': error = fold(r, att.userId); break;
      case 'reveal': error = reveal(r, att.userId); break;
      case 'close':
        if (att.userId !== r.hostId) error = '방장만 방을 닫을 수 있습니다';
        else r.closed = true;
        break;
      default: return;
    }
    if (error) return this.send(ws, { t: 'error', message: error });
    await this.ctx.storage.put('room', r);
    this.broadcast();
    await this.syncLobby();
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

  private async onDisconnect(ws: WebSocket) {
    if (this.room && !this.room.closed && this.openSockets(ws).length === 0) await this.markEmpty();
    this.broadcast();
  }

  private send(ws: WebSocket, m: DealerServerMsg) {
    try {
      ws.send(JSON.stringify(m));
    } catch {}
  }

  private broadcast() {
    const r = this.room;
    if (!r) return;
    const sockets = this.ctx.getWebSockets();
    const online = new Set<string>();
    for (const ws of sockets) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a) online.add(a.userId);
    }
    const seated = new Set(r.seats.filter(Boolean).map((p) => p!.userId));
    const watchers = [...online].filter((u) => !seated.has(u)).length;
    const cache = new Map<string, string>();
    for (const ws of sockets) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (!a) continue;
      let s = cache.get(a.userId);
      if (!s) {
        s = JSON.stringify({ t: 'state', state: dealerView(r, a.userId, online, watchers) } satisfies DealerServerMsg);
        cache.set(a.userId, s);
      }
      try {
        ws.send(s);
      } catch {}
    }
  }

  private async syncLobby() {
    const r = this.room!;
    const players = r.seats.filter(Boolean).length;
    const status = r.closed ? 'closed' : 'running';
    const key = `${status}:${players}`;
    if (key === this.lastDbSync) return;
    this.lastDbSync = key;
    await this.env.DB.prepare('UPDATE game_tables SET status = ?, players = ? WHERE id = ?').bind(status, players, r.id).run();
  }
}
