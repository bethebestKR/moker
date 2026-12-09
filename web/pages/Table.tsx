import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { ClientMsg, ClientSeat, ClientState, HostOp, ServerMsg } from '../../src/shared/types';
import { fmt, fmtShort, getToken } from '../api';
import { useAuth } from '../auth';
import { PCard } from '../components/Card';

// ------------------------------------------------------------------ socket
function useTableSocket(id: string) {
  const [state, setState] = useState<ClientState | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const wsRef = useRef<WebSocket | null>(null);
  const { setPoints } = useAuth();

  useEffect(() => {
    let closed = false;
    let retry = 0;
    let ping: ReturnType<typeof setInterval>;
    let timer: ReturnType<typeof setTimeout>;
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}/api/tables/${id}/ws?token=${getToken()}`);
      wsRef.current = ws;
      ws.onopen = () => {
        retry = 0;
        setConnected(true);
        ping = setInterval(() => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'ping' })), 25000);
      };
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data) as ServerMsg;
        if (m.t === 'state') {
          setOffset(m.state.serverNow - Date.now());
          setState(m.state);
        } else if (m.t === 'error') setError(m.message);
        else if (m.t === 'points') setPoints(m.points);
      };
      ws.onclose = () => {
        clearInterval(ping);
        setConnected(false);
        if (!closed) timer = setTimeout(connect, Math.min(8000, 500 * 2 ** retry++));
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      clearInterval(ping);
      wsRef.current?.close();
    };
  }, [id, setPoints]);

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 3500);
    return () => clearTimeout(t);
  }, [error]);

  const send = useCallback((m: ClientMsg) => {
    if (wsRef.current?.readyState === 1) wsRef.current.send(JSON.stringify(m));
    else setError('서버와 연결이 끊겼습니다');
  }, []);
  return { state, connected, error, setError, send, offset };
}

function useNow(offset: number, active: boolean) {
  const [now, setNow] = useState(Date.now() + offset);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now() + offset), 200);
    return () => clearInterval(t);
  }, [offset, active]);
  return active ? now : Date.now() + offset;
}

// ------------------------------------------------------------------ geometry
// The table is laid out on a fixed design canvas (px) and scaled to fit the stage, so nothing
// overlaps at any screen size. Two canvases: landscape (wide screens) and portrait (phones).
interface Canvas {
  w: number; h: number; cx: number; cy: number;
  felt: { w: number; h: number };
  seat: [number, number]; bet: [number, number]; dealer: [number, number];
  pot: number; // y offset of pot from center
  portrait: boolean;
}
const LAND: Canvas = { w: 1120, h: 680, cx: 560, cy: 335, felt: { w: 800, h: 410 }, seat: [478, 252], bet: [300, 150], dealer: [345, 178], pot: -88, portrait: false };
const PORT: Canvas = { w: 440, h: 860, cx: 220, cy: 418, felt: { w: 296, h: 620 }, seat: [166, 330], bet: [78, 178], dealer: [112, 252], pot: -136, portrait: true };

function place(cv: Canvas, displayIdx: number, n: number) {
  const a = ((90 + (displayIdx * 360) / n) * Math.PI) / 180;
  const at = ([rx, ry]: [number, number], off = 0) => ({ left: cv.cx + rx * Math.cos(a + off), top: cv.cy + ry * Math.sin(a + off) });
  return { seat: at(cv.seat), bet: at(cv.bet), dealer: at(cv.dealer, cv.portrait ? -0.42 : -0.32) };
}

function useStage() {
  // callback ref: the stage element only mounts after the first state arrives
  const [el, ref] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  const cv = size.w / Math.max(1, size.h) < 0.9 ? PORT : LAND;
  const k = size.w ? Math.min(size.w / cv.w, size.h / cv.h, 1.3) : 0;
  return { ref, cv, k };
}

function useWide() {
  const [w, setW] = useState(() => window.innerWidth >= 1100 && window.innerHeight >= 600);
  useEffect(() => {
    const f = () => setW(window.innerWidth >= 1100 && window.innerHeight >= 600);
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, []);
  return w;
}

function useShortLandscape() {
  const q = '(orientation: landscape) and (max-height: 500px) and (pointer: coarse)';
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const f = () => setM(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, []);
  return m;
}

const px = (p: { left: number; top: number }) => ({ left: p.left, top: p.top });

// ------------------------------------------------------------------ page
export default function TablePage() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const { me } = useAuth();
  const { state: s, connected, error, setError, send, offset } = useTableSocket(id);
  const stage = useStage();
  const wide = useWide();
  const shortLand = useShortLandscape();
  const [forceLand, setForceLand] = useState(false);
  const [sitAt, setSitAt] = useState<number | null>(null);
  const [drawer, setDrawer] = useState<null | 'host' | 'log'>(null);
  const [rebuy, setRebuy] = useState(false);
  const active = !!s?.actionDeadline || !!s?.tournament?.nextLevelAt;
  const now = useNow(offset, active);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setDrawer(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!s) {
    return (
      <div className="table-screen" style={{ display: 'grid', placeItems: 'center' }}>
        <div style={{ textAlign: 'center', color: 'var(--muted)' }}>
          {connected ? '불러오는 중…' : '테이블에 연결 중…'}
          <div style={{ marginTop: 14 }}><button className="btn btn-sm" onClick={() => nav('/')}>로비로</button></div>
        </div>
      </div>
    );
  }

  const n = s.config.maxSeats;
  const mySeat = s.me.seat;
  const heroSeat = mySeat ?? 0;
  const isHost = s.hostId === me?.id;
  const meSeat = mySeat !== null ? s.seats[mySeat] : null;
  const betsTotal = s.seats.reduce((a, x) => a + (x?.bet ?? 0), 0);
  const handLive = s.street !== null && s.street !== 'showdown';
  const tour = s.tournament;
  const totalPot = s.pot + betsTotal;
  const { cv, k } = stage;
  const bestSet = new Set(s.seats.flatMap((x) => x?.best ?? []));

  let statusMsg: string | null = null;
  if (s.status === 'closed') statusMsg = '종료된 테이블입니다';
  else if (!handLive && s.board.length === 0) {
    if (s.config.mode === 'tournament' && s.status === 'waiting') statusMsg = `참가 대기 중 · ${tour?.entrants ?? 0}명 · 상금 ${fmt(tour?.prizePool ?? 0)}P`;
    else if (s.status === 'running') {
      const ready = s.seats.filter((x) => x && x.stack > 0 && !x.sittingOut).length;
      statusMsg = ready < 2 ? '플레이어를 기다리는 중 (2명 이상 필요)' : s.paused ? '일시정지됨 · 방장이 재개하면 시작합니다' : '곧 다음 핸드가 시작됩니다';
    }
  }
  const center = { left: cv.cx, top: cv.cy };

  return (
    <div className="table-screen">
      <header className="tbar">
        <button className="btn icon-btn" onClick={() => nav('/')} aria-label="로비로">←</button>
        <div className="tbar-title">
          <b>{s.config.name}</b>
          <small>
            {s.config.mode === 'cash' ? '캐시 게임' : '토너먼트'} · 방장 {s.hostName}
            {s.handNo > 0 && ` · #${s.handNo}`}
          </small>
        </div>
        {s.paused && (
          <span className="pause-badge" title={handLive ? '타이머 정지 · 이번 핸드가 끝나면 멈춥니다' : '방장이 재개하면 다음 핸드가 시작됩니다'}>
            ⏸<span className="hide-m"> 일시정지</span>
          </span>
        )}
        <BlindBox s={s} now={now} />
        <button className="btn icon-btn" onClick={() => setDrawer('log')} aria-label="내 자리 · 게임 로그" title="내 자리 · 게임 로그">☰</button>
        {isHost && (
          <button className="btn btn-gold btn-sm" onClick={() => setDrawer('host')} aria-label="방장 메뉴">
            ⚙<span className="hide-m"> 방장 메뉴</span>
          </button>
        )}
      </header>

      {!connected && <div className="conn-banner">재연결 중…</div>}

      <div className="table-stage" ref={stage.ref}>
        {k > 0 && (
          <div className={`canvas ${cv.portrait ? 'portrait' : ''}`} style={{ width: cv.w, height: cv.h, transform: `translate(-50%, -50%) scale(${k})` }}>
            <div className="felt" style={{ left: cv.cx - cv.felt.w / 2, top: cv.cy - cv.felt.h / 2, width: cv.felt.w, height: cv.felt.h }} />
            <div className="felt-logo" style={{ left: cv.cx, top: cv.cy + (cv.portrait ? 150 : 110) }}>MOKER</div>

            {(totalPot > 0 || s.pots.length > 0) && (
              <div className="pot-area" style={{ left: cv.cx, top: cv.cy + cv.pot }}>
                <div className="pot-pill num"><span className="chip g" />팟 {fmt(totalPot)}</div>
                {s.pots.length > 1 && (
                  <div className="side-pots num">
                    {s.pots.map((p, i) => <span key={i}>{i === 0 ? '메인' : `사이드${i}`} {fmtShort(p)}</span>)}
                  </div>
                )}
              </div>
            )}
            {s.lastResult && !handLive && (
              <div className="pot-area" style={{ left: cv.cx, top: cv.cy + cv.pot }}>
                {s.lastResult.pots.map((p, i) => (
                  <div key={i} className="pot-pill win num">🏆 {p.winners.map((w) => w.name).join(', ')} +{fmt(p.amount)}</div>
                ))}
              </div>
            )}

            {s.board.length > 0 ? (
              <div className="board" style={px(center)}>
                {Array.from({ length: 5 }, (_, i) => (
                  <PCard key={i + (s.board[i] ?? '')} card={s.board[i]} deal={!!s.board[i]}
                    className={bestSet.size && s.board[i] ? (bestSet.has(s.board[i]) ? 'hl' : 'dim') : ''} />
                ))}
              </div>
            ) : statusMsg ? (
              <div className="status-msg" style={px(center)}>
                {statusMsg}
                {isHost && s.config.mode === 'tournament' && s.status === 'waiting' && (
                  <div style={{ marginTop: 10 }}>
                    <button className="btn btn-primary" disabled={s.seats.filter(Boolean).length < 2} onClick={() => send({ t: 'start' })}>
                      ▶ 토너먼트 시작
                    </button>
                  </div>
                )}
              </div>
            ) : null}

            {s.seats.map((seat, i) => {
              const g = place(cv, (i - heroSeat + n) % n, n);
              return (
                <div key={i}>
                  {seat ? (
                    <Seat seat={seat} s={s} me={seat.seat === mySeat} pos={g.seat} now={now} best={bestSet} />
                  ) : (
                    <div className="seat" style={px(g.seat)}>
                      {mySeat === null && s.status !== 'closed' && (s.config.mode === 'cash' || s.status === 'waiting') ? (
                        <button className="seat-empty" onClick={() => setSitAt(i)}>앉기</button>
                      ) : (
                        <div className="seat-empty" style={{ opacity: 0.35 }} />
                      )}
                    </div>
                  )}
                  {seat && seat.bet > 0 && (
                    <div className="bet num" style={px(g.bet)}><span className="chip" />{fmtShort(seat.bet)}</div>
                  )}
                  {s.dealerSeat === i && seat && <div className="dealer-btn" style={px(g.dealer)}>D</div>}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <Dock s={s} send={send} me={meSeat} onRebuy={() => setRebuy(true)} handLive={handLive} wide={wide} />

      {sitAt !== null && <SitModal s={s} seat={sitAt} onClose={() => setSitAt(null)} send={send} />}
      {rebuy && meSeat && <RebuyModal s={s} me={meSeat} onClose={() => setRebuy(false)} send={send} />}
      {drawer && (
        <>
          <div className="drawer-back" onClick={() => setDrawer(null)} />
          <aside className="drawer">
            {drawer === 'host'
              ? <HostPanel s={s} send={send} onClose={() => setDrawer(null)} />
              : <LogPanel s={s} send={send} me={meSeat} onRebuy={() => { setDrawer(null); setRebuy(true); }} handLive={handLive} onClose={() => setDrawer(null)} />}
          </aside>
        </>
      )}
      {tour && s.status === 'finished' && <TourneyResult s={s} onLobby={() => nav('/')} />}
      {error && <div className="toast" onClick={() => setError(null)}>{error}</div>}
      {shortLand && !forceLand && (
        <div className="rotate-hint">
          <div>
            <div className="ico">📱</div>
            <h3 style={{ margin: '10px 0 6px' }}>휴대폰을 세로로 돌려주세요</h3>
            <p className="hint" style={{ margin: '0 0 16px' }}>테이블은 세로 화면에 맞춰져 있습니다</p>
            <button className="btn btn-sm" onClick={() => setForceLand(true)}>가로로 계속 보기</button>
          </div>
        </div>
      )}
    </div>
  );
}

function BlindBox({ s, now }: { s: ClientState; now: number }) {
  const b = s.handBlinds ?? s.blinds;
  const pending = s.handBlinds && (s.handBlinds.sb !== s.blinds.sb || s.handBlinds.bb !== s.blinds.bb || s.handBlinds.ante !== s.blinds.ante) ? s.blinds : null;
  const t = s.tournament;
  let next: string | null = null;
  if (t?.nextLevelAt) {
    const left = Math.max(0, t.nextLevelAt - now);
    next = `다음 레벨 ${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}`;
  } else if (t && s.config.blindMode === 'manual') next = '수동 블라인드';
  return (
    <div className="blind-box">
      <div>
        {t && <div className="lv">LV {t.level}</div>}
        <div className="bl num">{fmtShort(b.sb)}/{fmtShort(b.bb)}{b.ante ? <small> ({fmtShort(b.ante)})</small> : null}</div>
        {pending && <div className="pending num">→ {fmtShort(pending.sb)}/{fmtShort(pending.bb)} 다음 핸드</div>}
      </div>
      {next && <div className="nx">{next}{t && <><br />{t.playersLeft}/{t.entrants}명 · {fmtShort(t.prizePool)}P</>}</div>}
    </div>
  );
}

function Seat({ seat, s, me, pos, now, best }: { seat: ClientSeat; s: ClientState; me: boolean; pos: { left: number; top: number }; now: number; best: Set<string> }) {
  const acting = s.toAct === seat.seat;
  const showdown = s.street === 'showdown';
  const total = (s.usingTimeBank ? Math.max(seat.timeBank, 1) : s.config.actionTime) * 1000;
  const left = acting && s.actionDeadline ? Math.max(0, s.actionDeadline - now) : 0;
  const frac = acting ? Math.min(1, left / total) : 0;
  const C = 2 * Math.PI * 29;
  const color = s.usingTimeBank ? '#3b82f6' : frac > 0.5 ? '#1fbf75' : frac > 0.25 ? '#f6c453' : '#e5383b';
  const tagCls = seat.lastAction?.includes('폴드') ? 'fold' : seat.lastAction === '올인' ? 'allin' : seat.lastAction === '레이즈' || seat.lastAction === '벳' ? 'raise' : seat.lastAction === '콜' ? 'call' : 'check';
  const cls = ['seat', me && 'me', acting && 'acting', seat.folded && 'folded', (seat.sittingOut || !seat.connected) && 'away', seat.winner && 'winner'].filter(Boolean).join(' ');
  const away = seat.leaving ? '퇴장 예정' : !seat.connected ? '연결 끊김' : seat.sittingOut ? '자리 비움' : null;
  return (
    <div className={cls} style={px(pos)}>
      <div className="seat-cards">
        {seat.cards.map((c, i) => (
          <PCard key={`${s.handNo}-${i}-${c}`} card={c} deal
            className={seat.folded ? 'dim' : showdown && best.size && c ? (best.has(c) ? 'hl' : 'dim') : ''} />
        ))}
      </div>
      <div className="avatar-wrap">
        {seat.lastAction && !showdown && <span className={`action-tag ${tagCls}`}>{seat.lastAction}</span>}
        <div className="avatar">{seat.name.slice(0, 1).toUpperCase()}</div>
        {acting && (
          <svg className="timer-ring" viewBox="0 0 64 64">
            <circle cx="32" cy="32" r="29" stroke="rgba(255,255,255,.1)" />
            <circle cx="32" cy="32" r="29" stroke={color} strokeDasharray={C} strokeDashoffset={C * (1 - frac)} />
          </svg>
        )}
      </div>
      <div className="nameplate">
        <div className="nm">{seat.name}</div>
        <div className="st num">{seat.allIn && !showdown ? '올인' : fmt(seat.stack)}</div>
      </div>
      {seat.handName && !seat.folded && <div className="hand-name">{seat.winner ? '🏆 ' : ''}{seat.handName}</div>}
      {acting && <div className="away-tag num" style={{ color }}>{s.usingTimeBank ? '타임뱅크 ' : ''}{s.paused ? '타이머 정지' : `${Math.ceil(left / 1000)}초`}</div>}
      {!acting && away && <div className="away-tag">{away}</div>}
    </div>
  );
}

// ------------------------------------------------------------------ dock / actions
function SeatControls({ s, send, me, onRebuy, handLive }: { s: ClientState; send: (m: ClientMsg) => void; me: ClientSeat; onRebuy: () => void; handLive: boolean }) {
  if (s.status === 'finished' || s.status === 'closed') return null;
  return (
    <>
      <button className="btn btn-sm" onClick={() => send({ t: 'sitout', value: !me.sittingOut })}>
        {me.sittingOut ? '▶ 게임 복귀' : '자리 비움'}
      </button>
      {s.config.mode === 'cash' && (
        <button className="btn btn-sm" onClick={onRebuy} disabled={handLive && me.inHand && !me.folded}>칩 충전</button>
      )}
      {(s.config.mode === 'cash' || s.status === 'waiting') && (
        <button className="btn btn-sm btn-ghost" onClick={() => send({ t: 'leave' })} disabled={s.me.pendingLeave}>
          {s.me.pendingLeave ? '정산 대기…' : s.config.mode === 'cash' ? '일어나기' : '등록 취소'}
        </button>
      )}
    </>
  );
}

function Dock({ s, send, me, onRebuy, handLive, wide }: { s: ClientState; send: (m: ClientMsg) => void; me: ClientSeat | null; onRebuy: () => void; handLive: boolean; wide: boolean }) {
  const legal = s.me.legal;
  const [amount, setAmount] = useState(0);
  const [raiseOpen, setRaiseOpen] = useState(false);
  const [preFold, setPreFold] = useState(false);
  const [preCall, setPreCall] = useState<number | null>(null); // currentBet when ticked
  const toCall = legal?.call ?? 0;
  const potNow = s.pot + s.seats.reduce((a, x) => a + (x?.bet ?? 0), 0);
  const myBet = me?.bet ?? 0;
  const bb = (s.handBlinds ?? s.blinds).bb;

  useEffect(() => {
    if (legal?.raise) setAmount(legal.raise.min);
    setRaiseOpen(false);
  }, [legal?.raise?.min, s.toAct, s.handNo]);
  useEffect(() => {
    setPreFold(false);
    setPreCall(null);
  }, [s.handNo, s.street]);
  useEffect(() => {
    if (preCall !== null && preCall !== s.currentBet) setPreCall(null);
  }, [s.currentBet, preCall]);

  // pre-actions fire when it becomes my turn
  useEffect(() => {
    if (!legal) return;
    if (preFold) {
      send({ t: 'act', action: legal.check ? 'check' : 'fold' });
      setPreFold(false);
    } else if (preCall !== null && preCall === s.currentBet) {
      send({ t: 'act', action: legal.check ? 'check' : 'call' });
      setPreCall(null);
    }
  }, [legal, preFold, preCall, s.currentBet, send]);

  const presets = useMemo(() => {
    if (!legal?.raise) return [];
    const { min, max } = legal.raise;
    const clamp = (v: number) => Math.max(min, Math.min(max, Math.round(v)));
    const potRaise = (f: number) => s.currentBet + f * (potNow + toCall);
    const list: [string, number][] =
      s.street === 'preflop' && s.currentBet <= bb
        ? [['2.5BB', 2.5 * bb], ['3BB', 3 * bb], ['팟', potRaise(1)], ['올인', max]]
        : [['½팟', legal.isBet ? potNow / 2 : potRaise(0.5)], ['¾팟', legal.isBet ? potNow * 0.75 : potRaise(0.75)], ['팟', legal.isBet ? potNow : potRaise(1)], ['올인', max]];
    return list.map(([l, v]) => [l, clamp(v)] as [string, number]);
  }, [legal, s.currentBet, potNow, toCall, s.street, bb]);

  const doRaise = useCallback(() => {
    send({ t: 'act', action: 'raise', amount });
    setRaiseOpen(false);
  }, [amount, send]);

  useEffect(() => {
    if (!legal) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      if (e.key === 'f') send({ t: 'act', action: 'fold' });
      if (e.key === 'c') send({ t: 'act', action: legal.check ? 'check' : 'call' });
      if (e.key === 'r' && legal.raise) doRaise();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [legal, doRaise, send]);

  if (!me) {
    return (
      <div className="dock">
        <div className="dock-msg">
          {s.status === 'closed' ? '종료된 테이블' : s.config.mode === 'tournament' && s.status !== 'waiting' ? '관전 중' : '빈 자리를 눌러 앉으세요 · 관전 중'}
        </div>
      </div>
    );
  }

  const left = wide && <div className="dock-left"><SeatControls s={s} send={send} me={me} onRebuy={onRebuy} handLive={handLive} /></div>;

  if (legal) {
    const raiseLabel = legal.isBet ? '벳' : '레이즈';
    const shown = legal.raise ? Math.min(Math.max(amount, legal.raise.min), legal.raise.max) : 0;
    const allInRaise = legal.raise && shown >= legal.raise.max;
    const step = Math.max(1, Math.floor(bb / 2));
    const slider = legal.raise && (
      <input type="range" min={legal.raise.min} max={legal.raise.max} step={step} value={shown} onChange={(e) => setAmount(Number(e.target.value))} aria-label="베팅 금액" />
    );
    return (
      <div className="dock">
        {left}
        {!wide && raiseOpen && legal.raise && (
          <div className="raise-pop">
            <div className="presets">{presets.map(([l, v]) => <button key={l} onClick={() => setAmount(v)}>{l}</button>)}</div>
            <div className="amt">
              <button className="btn" onClick={() => setAmount(Math.max(legal.raise!.min, shown - bb))}>−</button>
              <b className="num">{fmt(shown)}</b>
              <button className="btn" onClick={() => setAmount(Math.min(legal.raise!.max, shown + bb))}>＋</button>
            </div>
            {slider}
          </div>
        )}
        <div className="dock-right my-turn-flash">
          {wide && legal.raise && (
            <div className="raise-inline">
              <div className="presets">{presets.map(([l, v]) => <button key={l} onClick={() => setAmount(v)}>{l}</button>)}</div>
              {slider}
              <input className="input input-sm num" type="number" value={amount} onChange={(e) => setAmount(Number(e.target.value))} aria-label="베팅 금액 입력" />
            </div>
          )}
          <div className="act-buttons">
            <button className="act-btn act-fold" onClick={() => send({ t: 'act', action: 'fold' })}>폴드</button>
            {legal.check ? (
              <button className="act-btn act-call" onClick={() => send({ t: 'act', action: 'check' })}>체크</button>
            ) : (
              <button className="act-btn act-call" onClick={() => send({ t: 'act', action: 'call' })}>
                {toCall >= me.stack ? '올인' : '콜'}<small className="num">{fmt(toCall)}</small>
              </button>
            )}
            {legal.raise && (
              wide || raiseOpen ? (
                <button className="act-btn act-raise" onClick={doRaise}>
                  {allInRaise ? '올인' : raiseLabel}<small className="num">{fmt(shown)}</small>
                </button>
              ) : (
                <button className="act-btn act-raise" onClick={() => setRaiseOpen(true)}>
                  {raiseLabel} ▲<small className="num">{fmt(legal.raise.min)}+</small>
                </button>
              )
            )}
          </div>
        </div>
      </div>
    );
  }

  const inHandWaiting = handLive && me.inHand && !me.folded && !me.allIn;
  const facing = s.currentBet - myBet;
  return (
    <div className="dock">
      {left}
      <div className="dock-right">
        {inHandWaiting ? (
          <div className="pre-actions">
            <label><input type="checkbox" checked={preFold} onChange={(e) => { setPreFold(e.target.checked); if (e.target.checked) setPreCall(null); }} />체크/폴드</label>
            <label>
              <input type="checkbox" checked={preCall !== null} onChange={(e) => { setPreCall(e.target.checked ? s.currentBet : null); if (e.target.checked) setPreFold(false); }} />
              {facing > 0 ? <>콜 <span className="num">{fmt(Math.min(facing, me.stack))}</span></> : '체크'}
            </label>
          </div>
        ) : me.stack === 0 && s.config.mode === 'cash' && s.status !== 'closed' ? (
          <button className="btn btn-gold btn-lg" onClick={onRebuy}>칩을 모두 잃었습니다 · 충전하기</button>
        ) : !wide ? (
          <div className="dock-msg">{me.sittingOut ? '자리 비움 중 · ☰ 메뉴에서 복귀' : handLive ? '다음 핸드를 기다리는 중' : ''}</div>
        ) : null}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ modals
function SitModal({ s, seat, onClose, send }: { s: ClientState; seat: number; onClose: () => void; send: (m: ClientMsg) => void }) {
  const { me } = useAuth();
  const c = s.config;
  const points = me?.points ?? 0;
  const max = Math.min(c.maxBuyIn, points);
  const [buyIn, setBuyIn] = useState(Math.min(Math.max(c.minBuyIn, Math.round((c.minBuyIn + c.maxBuyIn) / 2)), max));
  const cash = c.mode === 'cash';
  const enough = cash ? points >= c.minBuyIn : points >= c.buyIn;
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 420 }}>
        <div className="modal-head"><h3>{cash ? '바이인' : '토너먼트 참가'}</h3></div>
        <div className="modal-body">
          <div className="toggle"><span>보유 포인트</span><b className="num">{fmt(points)} P</b></div>
          {cash ? (
            enough ? (
              <>
                <div style={{ textAlign: 'center', fontSize: 30, fontWeight: 900 }} className="num">{fmt(buyIn)}</div>
                <div className="slider-row">
                  <span className="hint num">{fmtShort(c.minBuyIn)}</span>
                  <input type="range" min={c.minBuyIn} max={max} step={c.bb} value={buyIn} onChange={(e) => setBuyIn(Number(e.target.value))} />
                  <span className="hint num">{fmtShort(max)}</span>
                </div>
                <p className="hint" style={{ margin: 0 }}>{(buyIn / c.bb).toFixed(0)}BB · 일어날 때 남은 칩은 포인트로 돌려받습니다</p>
              </>
            ) : <p className="error-text">최소 바이인 {fmt(c.minBuyIn)}P가 필요합니다. 관리자에게 포인트를 요청하세요.</p>
          ) : (
            <>
              <div className="grid2">
                <div className="stat"><small>참가비</small><b className="num">{fmt(c.buyIn)} P</b></div>
                <div className="stat"><small>시작 스택</small><b className="num">{fmt(c.startingStack)}</b></div>
              </div>
              <p className="hint" style={{ margin: 0 }}>상금 분배: {c.payouts.map((p, i) => `${i + 1}위 ${p}%`).join(' · ')}<br />시작 전에는 등록 취소 시 환불됩니다.</p>
              {!enough && <p className="error-text">포인트가 부족합니다.</p>}
            </>
          )}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>취소</button>
          <button className="btn btn-primary" disabled={!enough} onClick={() => { send({ t: 'sit', seat, buyIn: cash ? buyIn : undefined }); onClose(); }}>
            {cash ? '앉기' : `${fmt(c.buyIn)}P로 참가`}
          </button>
        </div>
      </div>
    </div>
  );
}

function RebuyModal({ s, me: seat, onClose, send }: { s: ClientState; me: ClientSeat; onClose: () => void; send: (m: ClientMsg) => void }) {
  const { me } = useAuth();
  const room = s.config.maxBuyIn - seat.stack;
  const max = Math.min(room, me?.points ?? 0);
  const [amt, setAmt] = useState(max);
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 400 }}>
        <div className="modal-head"><h3>칩 충전</h3></div>
        <div className="modal-body">
          <div className="toggle"><span>현재 스택 / 최대</span><b className="num">{fmt(seat.stack)} / {fmt(s.config.maxBuyIn)}</b></div>
          {max > 0 ? (
            <>
              <div style={{ textAlign: 'center', fontSize: 28, fontWeight: 900 }} className="num">+{fmt(amt)}</div>
              <input type="range" min={1} max={max} value={amt} onChange={(e) => setAmt(Number(e.target.value))} style={{ accentColor: 'var(--gold)' }} />
            </>
          ) : <p className="error-text">{room <= 0 ? '이미 최대 바이인입니다' : '포인트가 부족합니다'}</p>}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>취소</button>
          <button className="btn btn-gold" disabled={max <= 0 || amt <= 0} onClick={() => { send({ t: 'rebuy', amount: amt }); onClose(); }}>충전</button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ host panel
function HostPanel({ s, send, onClose }: { s: ClientState; send: (m: ClientMsg) => void; onClose: () => void }) {
  const host = (op: HostOp) => send({ t: 'host', op });
  const [sb, setSb] = useState(s.blinds.sb);
  const [bb, setBb] = useState(s.blinds.bb);
  const [ante, setAnte] = useState(s.blinds.ante);
  const [at, setAt] = useState(s.config.actionTime);
  const [tb, setTb] = useState(s.config.timeBank);
  const [minB, setMinB] = useState(s.config.minBuyIn);
  const [maxB, setMaxB] = useState(s.config.maxBuyIn);
  const [confirmClose, setConfirmClose] = useState(false);
  useEffect(() => {
    setSb(s.blinds.sb);
    setBb(s.blinds.bb);
    setAnte(s.blinds.ante);
  }, [s.blinds.sb, s.blinds.bb, s.blinds.ante]);
  const t = s.tournament;
  const nextLv = t ? s.config.levels[t.level] : null;
  const prevLv = t && t.level >= 2 ? s.config.levels[t.level - 2] : null;
  const players = s.seats.filter((x): x is ClientSeat => !!x);

  return (
    <>
      <div className="drawer-head"><h3>⚙ 방장 메뉴</h3><button className="btn btn-ghost icon-btn" onClick={onClose} aria-label="닫기">✕</button></div>
      <div className="drawer-body">

      {s.config.mode === 'tournament' && s.status === 'waiting' && (
        <button className="btn btn-primary btn-lg" disabled={players.length < 2} onClick={() => { send({ t: 'start' }); onClose(); }}>▶ 토너먼트 시작 ({players.length}명)</button>
      )}

      <div className="host-block">
        <h4>블라인드 {t ? `· 레벨 ${t.level}` : ''}</h4>
        <div className="big-blind-ctrl">
          <button className="btn" onClick={() => host({ k: 'levelDown' })} disabled={!!t && t.level <= 1}>▼<small>다운</small></button>
          <div className="cur">
            <b className="num">{fmt(s.blinds.sb)} / {fmt(s.blinds.bb)}</b>
            <small>
              {s.blinds.ante ? `앤티 ${fmt(s.blinds.ante)} · ` : ''}
              {t ? (nextLv ? `다음 ${fmtShort(nextLv.sb)}/${fmtShort(nextLv.bb)}` : '다음: 2배') : '업 = 2배 · 다운 = ½'}
            </small>
          </div>
          <button className="btn btn-primary" onClick={() => host({ k: 'levelUp' })}>▲<small>업</small></button>
        </div>
        {prevLv && <span className="hint">이전 레벨 {fmtShort(prevLv.sb)}/{fmtShort(prevLv.bb)}</span>}
        <div className="grid3">
          <label className="field"><span>SB</span><input className="input input-sm num" type="number" value={sb} onChange={(e) => { setSb(+e.target.value); setBb(+e.target.value * 2); }} /></label>
          <label className="field"><span>BB</span><input className="input input-sm num" type="number" value={bb} onChange={(e) => setBb(+e.target.value)} /></label>
          <label className="field"><span>앤티</span><input className="input input-sm num" type="number" value={ante} onChange={(e) => setAnte(+e.target.value)} /></label>
        </div>
        <button className="btn btn-sm" onClick={() => host({ k: 'setBlinds', sb, bb, ante })}>직접 지정한 블라인드 적용</button>
        <span className="hint">변경은 다음 핸드부터 적용됩니다</span>
      </div>

      <div className="host-block">
        <h4>진행</h4>
        <button className={`btn ${s.paused ? 'btn-green' : ''}`} onClick={() => host({ k: 'pause', value: !s.paused })}>
          {s.paused ? '▶ 게임 재개' : '⏸ 일시정지 (이번 핸드 후 멈춤)'}
        </button>
        <div className="grid2">
          <label className="field"><span>액션 시간(초)</span><input className="input input-sm num" type="number" value={at} onChange={(e) => setAt(+e.target.value)} /></label>
          <label className="field"><span>타임뱅크(초)</span><input className="input input-sm num" type="number" value={tb} onChange={(e) => setTb(+e.target.value)} /></label>
        </div>
        <button className="btn btn-sm" onClick={() => host({ k: 'setTimes', actionTime: at, timeBank: tb })}>시간 적용</button>
      </div>

      {s.config.mode === 'cash' && (
        <div className="host-block">
          <h4>바이인 범위</h4>
          <div className="grid2">
            <label className="field"><span>최소</span><input className="input input-sm num" type="number" value={minB} onChange={(e) => setMinB(+e.target.value)} /></label>
            <label className="field"><span>최대</span><input className="input input-sm num" type="number" value={maxB} onChange={(e) => setMaxB(+e.target.value)} /></label>
          </div>
          <button className="btn btn-sm" onClick={() => host({ k: 'setBuyIn', minBuyIn: minB, maxBuyIn: maxB })}>바이인 적용</button>
        </div>
      )}

      <div className="host-block">
        <h4>플레이어 ({players.length})</h4>
        <div className="plist">
          {players.map((p) => (
            <div key={p.userId} className="plist-row">
              <span>{p.name}{p.userId === s.hostId && ' 👑'}<small className="hint num"> · {fmt(p.stack)}{p.leaving ? ' · 퇴장 예정' : p.sittingOut ? ' · 자리비움' : ''}</small></span>
              {p.userId !== s.hostId && (
                <button className="btn btn-sm btn-ghost" disabled={p.leaving} onClick={() => host({ k: 'kick', userId: p.userId })}>{p.leaving ? '처리 중' : '강퇴'}</button>
              )}
            </div>
          ))}
          {players.length === 0 && <span className="hint">아직 아무도 앉지 않았습니다</span>}
        </div>
      </div>

      <div className="host-block">
        <h4>테이블 종료</h4>
        <span className="hint">
          {s.config.mode === 'cash' ? '모든 플레이어의 칩이 포인트로 정산됩니다.' : s.status === 'waiting' ? '참가비가 모두 환불됩니다.' : '진행 중이면 남은 칩 비율대로 상금을 나눕니다.'}
        </span>
        {confirmClose ? (
          <div className="grid2">
            <button className="btn btn-sm" onClick={() => setConfirmClose(false)}>취소</button>
            <button className="btn btn-sm btn-primary" onClick={() => { send({ t: 'close' }); setConfirmClose(false); }}>정말 종료</button>
          </div>
        ) : (
          <button className="btn btn-sm" disabled={s.status === 'closed'} onClick={() => setConfirmClose(true)}>테이블 닫기</button>
        )}
      </div>
      </div>
    </>
  );
}

function LogPanel({ s, send, me, onRebuy, handLive, onClose }: { s: ClientState; send: (m: ClientMsg) => void; me: ClientSeat | null; onRebuy: () => void; handLive: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // scroll only the log box (not the drawer), so the seat controls above stay visible
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    const raf = requestAnimationFrame(() => (el.scrollTop = el.scrollHeight)); // after layout/fonts settle
    return () => cancelAnimationFrame(raf);
    // the server sends the last 40 lines, so length stops changing; key on the newest line too
  }, [s.log.length, s.log[s.log.length - 1]]);
  return (
    <>
      <div className="drawer-head"><h3>내 자리 · 로그</h3><button className="btn btn-ghost icon-btn" onClick={onClose} aria-label="닫기">✕</button></div>
      <div className="drawer-body">
        {me && s.status !== 'finished' && s.status !== 'closed' && (
          <div className="host-block">
            <h4>내 자리 · 스택 {fmt(me.stack)}</h4>
            <div className="seat-actions"><SeatControls s={s} send={send} me={me} onRebuy={onRebuy} handLive={handLive} /></div>
          </div>
        )}
        <div className="host-block">
          <h4>게임 로그</h4>
          <div className="log log-box" ref={ref}>
            {s.log.map((l, i) => <div key={i} className={l.startsWith('──') ? 'sep' : l.startsWith('▸') ? 'street' : ''}>{l}</div>)}
          </div>
        </div>
        <span className="hint">지난 핸드의 전체 기록은 로비 → 핸드 기록에서 볼 수 있습니다.</span>
      </div>
    </>
  );
}

function TourneyResult({ s, onLobby }: { s: ClientState; onLobby: () => void }) {
  const [hide, setHide] = useState(false);
  if (hide) return null;
  const res = [...(s.tournament?.results ?? [])].sort((a, b) => a.place - b.place);
  return (
    <div className="overlay-card">
      <div style={{ fontSize: 40 }}>🏆</div>
      <h2>토너먼트 종료</h2>
      <p className="hint" style={{ margin: 0 }}>참가 {s.tournament?.entrants}명 · 총 상금 {fmt(s.tournament?.prizePool ?? 0)}P</p>
      <div className="podium">
        {res.map((r) => (
          <div key={r.userId + r.place}>
            <span className="pl">{r.place}위</span>
            <span>{r.name}</span>
            <b className={`num ${r.prize > 0 ? 'pos' : ''}`}>{r.prize > 0 ? `+${fmt(r.prize)}P` : '-'}</b>
          </div>
        ))}
      </div>
      <div className="grid2">
        <button className="btn" onClick={() => setHide(true)}>테이블 보기</button>
        <button className="btn btn-primary" onClick={onLobby}>로비로</button>
      </div>
    </div>
  );
}
