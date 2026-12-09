import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { STREET_NAMES, type DealerMsg, type DealerServerMsg, type DealerView } from '../../src/shared/dealer';
import { api, getToken, timeAgo } from '../api';
import { useAuth } from '../auth';
import { PCard } from '../components/Card';

// ------------------------------------------------------------------ home: create / join

interface RoomRow {
  id: string;
  name: string;
  host_name: string;
  players: number;
  created_at: number;
}

export function DealerHome() {
  const { me } = useAuth();
  const nav = useNavigate();
  const [rooms, setRooms] = useState<RoomRow[] | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const load = () => api<{ rooms: RoomRow[] }>('/dealer').then((r) => setRooms(r.rooms)).catch(() => setRooms([]));
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);

  async function create() {
    setBusy(true);
    setError('');
    try {
      const r = await api<{ id: string }>('/dealer', { name: name.trim() || `${me?.username}의 딜러 방` });
      nav(`/dealer/${r.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="page dealer-home">
      <section className="hero">
        <h2>오프라인 딜러 모드</h2>
        <p>실제로 모여서 칩과 베팅은 직접 하고, 셔플·딜링·카드 공개만 폰으로 합니다. 각자 폰에 카드 2장이 오고, 테이블 가운데 둔 폰에서 플랍·턴·리버를 엽니다.</p>
        <div className="hero-cards">
          <PCard card={null} w={56} />
          <PCard card={null} w={56} />
        </div>
      </section>

      <div className="dealer-create panel-box">
        <b>새 방 만들기</b>
        <input className="input" placeholder={`${me?.username}의 딜러 방`} value={name} maxLength={30} onChange={(e) => setName(e.target.value)} />
        <button className="btn btn-primary btn-lg btn-block" disabled={busy} onClick={create}>방 만들기</button>
        <div className="dealer-join">
          <input className="input" placeholder="방 코드 (예: 1a2b3c4d)" value={code} onChange={(e) => setCode(e.target.value.trim().toLowerCase())} />
          <button className="btn" disabled={!/^[a-f0-9]{8}$/.test(code)} onClick={() => nav(`/dealer/${code}`)}>입장</button>
        </div>
        {error && <div className="error-text">{error}</div>}
      </div>

      <h3 className="dealer-h3">열린 딜러 방</h3>
      {rooms === null ? null : rooms.length === 0 ? (
        <div className="empty"><b>열린 방이 없습니다</b>위에서 방을 만들어 보세요</div>
      ) : (
        <div className="table-list">
          {rooms.map((r) => (
            <div key={r.id} className="tcard" onClick={() => nav(`/dealer/${r.id}`)}>
              <div className="tcard-top">
                <span className="badge badge-wait">DEALER</span>
                <span className="tcard-name">{r.name}</span>
              </div>
              <div className="dealer-meta">
                방장 {r.host_name} · {r.players}명 앉음 · {timeAgo(r.created_at)}
              </div>
            </div>
          ))}
        </div>
      )}
    </main>
  );
}

// ------------------------------------------------------------------ room

function useDealerSocket(id: string) {
  const [state, setState] = useState<DealerView | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    let closed = false;
    let retry = 0;
    let ping: ReturnType<typeof setInterval>;
    let timer: ReturnType<typeof setTimeout>;
    let opened = false;
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}/api/dealer/${id}/ws?token=${getToken()}`);
      wsRef.current = ws;
      ws.onopen = () => {
        opened = true;
        retry = 0;
        setConnected(true);
        ping = setInterval(() => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'ping' })), 25000);
      };
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data) as DealerServerMsg;
        if (m.t === 'state') setState(m.state);
        else if (m.t === 'error') setError(m.message);
      };
      ws.onclose = () => {
        clearInterval(ping);
        setConnected(false);
        if (!opened && retry >= 2) return setGone(true);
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
  }, [id]);

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 3000);
    return () => clearTimeout(t);
  }, [error]);

  const send = useCallback((m: DealerMsg) => {
    if (wsRef.current?.readyState === 1) wsRef.current.send(JSON.stringify(m));
    else setError('서버와 연결이 끊겼습니다');
  }, []);
  return { state, connected, error, gone, send };
}

/** keep the screen awake while the room is open (board phone lies on the table) */
function useWakeLock() {
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const req = async () => {
      try {
        lock = await (navigator as any).wakeLock?.request('screen');
      } catch {}
    };
    req();
    const onVis = () => document.visibilityState === 'visible' && req();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      lock?.release().catch(() => {});
    };
  }, []);
}

const buzz = (ms: number | number[]) => {
  try {
    navigator.vibrate?.(ms);
  } catch {}
};

export function DealerRoomPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const { me } = useAuth();
  const { state: s, connected, error, gone, send } = useDealerSocket(id);
  useWakeLock();
  const board = params.get('view') === 'board';

  if (gone) {
    return (
      <div className="dealer-screen center">
        <p>방을 찾을 수 없습니다</p>
        <Link className="btn" to="/dealer">딜러 모드로</Link>
      </div>
    );
  }
  if (!s || !me) return <div className="dealer-screen center"><p>연결 중…</p></div>;

  const setView = (v: 'board' | 'player') => setParams(v === 'board' ? { view: 'board' } : {}, { replace: true });

  return (
    <div className="dealer-screen">
      <header className="dealer-top">
        <Link to="/dealer" className="btn btn-sm btn-ghost" aria-label="나가기">←</Link>
        <div className="dealer-title">
          <b>{s.name}</b>
          <span>코드 {s.id}{s.handNo ? ` · ${s.handNo}번째 핸드` : ''}</span>
        </div>
        {!connected && <span className="dealer-offline">재연결 중</span>}
        <div className="seg dealer-tabs">
          <button className={!board ? 'on' : ''} onClick={() => setView('player')}>내 카드</button>
          <button className={board ? 'on' : ''} onClick={() => setView('board')}>보드</button>
        </div>
      </header>
      {s.closed ? (
        <div className="dealer-screen center"><p>방장이 방을 닫았습니다</p><Link className="btn" to="/dealer">나가기</Link></div>
      ) : board ? (
        <BoardView s={s} send={send} meId={me.id} />
      ) : (
        <PlayerView s={s} send={send} />
      )}
      {error && <div className="toast">{error}</div>}
      <ConfirmHost />
    </div>
  );
}

// ------------------------------------------------------------------ player phone

function SeatPicker({ s, send }: { s: DealerView; send: (m: DealerMsg) => void }) {
  return (
    <div className="dealer-pick">
      <p>앉을 자리를 고르세요. 실제 테이블에 앉은 순서(시계 방향)대로 고르면 딜러 버튼이 맞게 돕니다.</p>
      <div className="dealer-seat-grid">
        {s.seats.map((p, i) => (
          <button key={i} className={`dealer-seat-btn ${p ? 'taken' : ''}`} disabled={!!p} onClick={() => send({ t: 'sit', seat: i })}>
            <span className="n">{i + 1}</span>
            <span>{p ? p.name : '빈 자리'}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function PlayerView({ s, send }: { s: DealerView; send: (m: DealerMsg) => void }) {
  const [show, setShow] = useState(false);
  const handNo = s.handNo;
  useEffect(() => {
    setShow(false);
    if (handNo) buzz(60);
  }, [handNo]);

  if (s.mySeat < 0) return <SeatPicker s={s} send={send} />;

  const cards = s.myCards;
  const isButton = s.dealerSeat === s.mySeat && s.handNo > 0;
  const res = s.result;
  const iWon = !!res && res.winners.includes(s.seats[s.mySeat]!.userId);

  return (
    <div className="dealer-player">
      <div className="dealer-mini-board">
        {[0, 1, 2, 3, 4].map((i) => <PCard key={i} card={s.board[i] ?? undefined} w={38} />)}
        <span className="street">{s.handNo ? STREET_NAMES[s.street] : '대기 중'}</span>
      </div>

      <div className="dealer-seatline">
        {s.seats[s.mySeat]!.name} · {s.mySeat + 1}번 자리
        {isButton && <span className="dbtn">D</span>}
      </div>

      {!cards ? (
        <div className="dealer-wait">
          {s.handNo ? '이번 핸드가 끝나면 다음 핸드부터 카드를 받습니다' : '보드 화면에서 "카드 나눠주기"를 누르면 카드가 옵니다'}
        </div>
      ) : (
        <button
          key={handNo}
          className={`dealer-hole ${s.myFolded ? 'folded' : ''}`}
          onClick={() => !s.myFolded && setShow((v) => !v)}
          aria-label={show ? '카드 숨기기' : '카드 보기'}
        >
          {cards.map((c, i) => (
            <span key={i} className="hole-wrap" style={{ animationDelay: `${i * 0.12}s` }}>
              <PCard card={show || s.myRevealed ? c : null} w={132} deal />
            </span>
          ))}
          <span className="hint">
            {s.myFolded ? '폴드했습니다' : s.myRevealed ? '모두에게 공개됨' : show ? '탭해서 숨기기' : '탭해서 카드 보기'}
          </span>
        </button>
      )}

      {res && cards && (
        <div className={`dealer-result ${iWon ? 'win' : ''}`}>
          {res.byFold ? (iWon ? '🏆 나머지가 모두 폴드했습니다' : '핸드 종료') : iWon ? `🏆 승리 · ${res.hands[s.seats[s.mySeat]!.userId]?.name ?? ''}` : res.winners.length ? '핸드 종료' : '카드를 공개해 승자를 가리세요'}
        </div>
      )}

      <div className="dealer-actions">
        {cards && !s.myFolded && !s.myRevealed && (
          <>
            <button className="btn btn-lg" onClick={() => confirmThen('폴드할까요? 카드를 다시 볼 수 없습니다.', () => send({ t: 'fold' }))}>폴드</button>
            <button className="btn btn-gold btn-lg" disabled={s.street < 3 && !resolvedByFold(s)} onClick={() => send({ t: 'reveal' })}>
              {s.street < 3 ? '리버 후 공개 가능' : '카드 공개 (쇼다운)'}
            </button>
          </>
        )}
        <button className="btn btn-ghost btn-sm" onClick={() => confirmThen('자리에서 일어날까요?', () => send({ t: 'stand' }))}>일어나기</button>
      </div>
    </div>
  );
}

const resolvedByFold = (s: DealerView) => !!s.result?.byFold;

// lightweight in-page confirm (no blocking browser dialogs)
let confirmHandler: ((msg: string, ok: () => void) => void) | null = null;
function confirmThen(msg: string, ok: () => void) {
  if (confirmHandler) confirmHandler(msg, ok);
  else ok();
}
export function ConfirmHost() {
  const [q, setQ] = useState<{ msg: string; ok: () => void } | null>(null);
  useEffect(() => {
    confirmHandler = (msg, ok) => setQ({ msg, ok });
    return () => {
      confirmHandler = null;
    };
  }, []);
  if (!q) return null;
  return (
    <div className="modal-back" onClick={() => setQ(null)}>
      <div className="modal dealer-confirm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-body"><b>{q.msg}</b></div>
        <div className="modal-foot">
          <button className="btn" onClick={() => setQ(null)}>취소</button>
          <button className="btn btn-primary" onClick={() => { q.ok(); setQ(null); }}>확인</button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ board phone

function BoardView({ s, send, meId }: { s: DealerView; send: (m: DealerMsg) => void; meId: string }) {
  const res = s.result;
  const dealt = s.handNo > 0;
  const seated = s.seats.filter(Boolean).length;
  const handDone = !!res && (res.byFold || s.street === 3);
  const best = new Set(res && !res.byFold ? res.winners.flatMap((u) => res.hands[u]?.best ?? []) : []);
  const [copied, setCopied] = useState(false);

  const share = async () => {
    const url = `${location.origin}/dealer/${s.id}`;
    try {
      if ((navigator as any).share) await (navigator as any).share({ title: s.name, url });
      else {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }
    } catch {}
  };

  let primary: { label: string; msg: DealerMsg; disabled?: boolean };
  if (!dealt || s.street === 3 || res?.byFold) primary = { label: dealt ? '다음 핸드 딜링' : '카드 나눠주기', msg: { t: 'deal' }, disabled: seated < 2 };
  else primary = { label: `${STREET_NAMES[s.street + 1]} 열기`, msg: { t: 'street' } };

  return (
    <div className="dealer-board">
      <div className="dealer-felt">
        <div className="dealer-board-cards">
          {[0, 1, 2, 3, 4].map((i) => (
            <PCard key={`${s.handNo}-${i}`} card={s.board[i] ?? undefined} w={58} deal={!!s.board[i]} className={best.size ? (best.has(s.board[i]!) ? 'hl' : 'dim') : ''} />
          ))}
        </div>
        <div className="dealer-street">{dealt ? STREET_NAMES[s.street] : seated < 2 ? '2명 이상 앉으면 시작할 수 있어요' : '준비 완료'}</div>
        {res && (
          <div className="dealer-winner">
            {res.byFold
              ? `🏆 ${nameOf(s, res.winners[0]!)} · 나머지 폴드`
              : res.winners.length
                ? `🏆 ${res.winners.map((u) => nameOf(s, u)).join(', ')} · ${res.hands[res.winners[0]!]!.name}${res.winners.length > 1 ? ' (스플릿)' : ''}`
                : '각자 폰에서 카드를 공개하세요'}
          </div>
        )}
      </div>

      <button
        className={`btn btn-lg btn-block ${handDone || !dealt ? 'btn-primary' : 'btn-green'} dealer-primary`}
        disabled={primary.disabled}
        onClick={() => {
          buzz(30);
          send(primary.msg);
        }}
      >
        {primary.label}
      </button>
      {dealt && !handDone && s.street < 3 && (
        <button className="btn btn-sm btn-ghost dealer-redeal" onClick={() => confirmThen('이번 핸드를 버리고 새로 딜링할까요?', () => send({ t: 'deal' }))}>
          이번 핸드 버리고 새로 딜링
        </button>
      )}

      <div className="dealer-seats">
        {s.seats.map((p, i) =>
          p ? (
            <div key={i} className={`dealer-seat ${p.folded ? 'folded' : ''} ${res?.winners.includes(p.userId) ? 'win' : ''}`}>
              <div className="who">
                <span className="n">{i + 1}</span>
                <b>{p.name}</b>
                {s.dealerSeat === i && dealt && <span className="dbtn">D</span>}
                {!p.online && <span className="off">오프라인</span>}
              </div>
              <div className="what">
                {p.cards ? (
                  <>
                    {p.cards.map((c) => <PCard key={c} card={c} w={30} className={best.size ? (best.has(c) ? 'hl' : 'dim') : ''} />)}
                    {res?.hands[p.userId] && <span className="hn">{res.hands[p.userId]!.name}</span>}
                  </>
                ) : p.folded ? (
                  <span className="muted">폴드</span>
                ) : p.inHand ? (
                  <span className="muted">카드 받음</span>
                ) : (
                  <span className="muted">대기</span>
                )}
              </div>
            </div>
          ) : null,
        )}
        {seated === 0 && <div className="empty"><b>아직 아무도 앉지 않았습니다</b>각자 폰에서 이 방에 들어와 "내 카드" 탭에서 자리를 고르세요</div>}
      </div>

      <div className="rotate-tip">📱 폰을 가로로 돌리면 카드가 더 크게 보여요</div>

      <div className="dealer-foot">
        <button className="btn btn-sm" onClick={share}>{copied ? '링크 복사됨' : '초대 링크 공유'}</button>
        {s.watchers > 0 && <span className="muted">보는 사람 {s.watchers}</span>}
        <div className="spacer" />
        {s.hostId === meId && (
          <button className="btn btn-sm btn-ghost" onClick={() => confirmThen('방을 닫을까요? 모두 나가게 됩니다.', () => send({ t: 'close' }))}>방 닫기</button>
        )}
      </div>
    </div>
  );
}

const nameOf = (s: DealerView, u: string) => s.seats.find((p) => p?.userId === u)?.name ?? '?';
