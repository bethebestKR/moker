import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { HandRecord, LoggedAction, Street } from '../../src/shared/types';
import { api, fmt, timeAgo } from '../api';
import { useAuth } from '../auth';
import { MiniCards, PCard } from '../components/Card';

const STREET_LABEL: Record<Street, string> = {
  preflop: '프리플랍',
  flop: '플랍',
  turn: '턴',
  river: '리버',
  showdown: '쇼다운',
};
interface StageLayout {
  w: number;
  h: number;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  boardW: number;
  betF: number;
  dealerF: number;
  /** portrait: bets sit beside the avatar (sides) or just inside the seat (top/bottom) instead of on the radius */
  sideBets?: boolean;
  /** space seats by equal arc length (tall ellipse) rather than equal angle */
  arc?: boolean;
}
/** Fixed-size design canvases; the whole stage is scaled to the container width. */
const LANDSCAPE: StageLayout = { w: 760, h: 470, cx: 380, cy: 224, rx: 300, ry: 160, boardW: 44, betF: 0.6, dealerF: 0.74 };
const PORTRAIT: StageLayout = { w: 400, h: 600, cx: 200, cy: 290, rx: 138, ry: 222, boardW: 32, betF: 0.58, dealerF: 0.72, sideBets: true, arc: true };

/** Ellipse parameter (radians, 90deg = bottom/hero) for each seat slot, clockwise from the hero. */
function seatParams(L: StageLayout, n: number): number[] {
  const base = Math.PI / 2;
  if (!L.arc) return Array.from({ length: n }, (_, k) => base + (k * 2 * Math.PI) / n);
  const N = 720;
  const cum = [0];
  for (let j = 1; j <= N; j++) {
    const a0 = base + ((j - 1) * 2 * Math.PI) / N;
    const a1 = base + (j * 2 * Math.PI) / N;
    cum.push(cum[j - 1] + Math.hypot(L.rx * (Math.cos(a1) - Math.cos(a0)), L.ry * (Math.sin(a1) - Math.sin(a0))));
  }
  const total = cum[N];
  return Array.from({ length: n }, (_, k) => {
    const target = (k * total) / n;
    let j = 0;
    while (j < N && cum[j + 1] < target) j++;
    return base + (j * 2 * Math.PI) / N;
  });
}

function ReplayStage({ children }: { children: (L: StageLayout) => React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, vh: 800 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, vh: window.innerHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  const L = box.w > 0 && box.w < 520 ? PORTRAIT : LANDSCAPE;
  // fit width; on short screens (phone landscape) also keep the table mostly within one viewport
  const k = box.w > 0 ? Math.min(box.w / L.w, 1.25, Math.max(0.8, (box.vh - 100) / L.h)) : 0;
  return (
    <div ref={ref} className="rp-fit" style={{ height: k ? L.h * k : 320 }}>
      {k > 0 && (
        <div className="rp-stage" style={{ width: L.w, height: L.h, transform: `translateX(-50%) scale(${k})` }}>
          {children(L)}
        </div>
      )}
    </div>
  );
}

function actionLabel(a: LoggedAction, allIn: boolean): string {
  const tail = allIn ? ' (올인)' : '';
  switch (a.type) {
    case 'sb':
      return `스몰 블라인드 ${fmt(a.amount)}${tail}`;
    case 'bb':
      return `빅 블라인드 ${fmt(a.amount)}${tail}`;
    case 'ante':
      return `앤티 ${fmt(a.amount)}${tail}`;
    case 'fold':
      return '폴드';
    case 'timeout':
      return '시간초과 폴드';
    case 'check':
      return '체크';
    case 'call':
      return `콜 ${fmt(a.amount)}${tail}`;
    case 'bet':
      return allIn ? `올인 ${fmt(a.to)}` : `벳 ${fmt(a.to)}`;
    case 'raise':
      return allIn ? `올인 ${fmt(a.to)}` : `레이즈 ${fmt(a.to)}`;
    case 'allin':
      return `올인 ${fmt(a.to)}`;
  }
}

function shortTag(a: LoggedAction, allIn: boolean): { text: string; cls: string } {
  if (allIn && a.type !== 'ante') return { text: '올인', cls: 'allin' };
  switch (a.type) {
    case 'fold':
    case 'timeout':
      return { text: '폴드', cls: 'fold' };
    case 'check':
      return { text: '체크', cls: 'check' };
    case 'call':
      return { text: '콜', cls: 'call' };
    case 'bet':
      return { text: '벳', cls: 'raise' };
    case 'raise':
      return { text: '레이즈', cls: 'raise' };
    case 'allin':
      return { text: '올인', cls: 'allin' };
    case 'sb':
      return { text: 'SB', cls: '' };
    case 'bb':
      return { text: 'BB', cls: '' };
    case 'ante':
      return { text: '앤티', cls: '' };
  }
}

interface SeatView {
  stack: number;
  folded: boolean;
  bet: number;
  last: LoggedAction | null;
}

/** Table state after applying actions[0..step]; step === actions.length is the final result. */
function computeState(hand: HandRecord, step: number) {
  const final = step >= hand.actions.length;
  const applied = hand.actions.slice(0, final ? hand.actions.length : step + 1);
  const street: Street = final ? 'showdown' : hand.actions[step].street;
  const seats = new Map<number, SeatView>();
  for (const p of hand.players) seats.set(p.seat, { stack: p.startStack, folded: false, bet: 0, last: null });
  let committed = 0;
  for (const a of applied) {
    const s = seats.get(a.seat);
    if (!s) continue;
    s.stack -= a.amount;
    committed += a.amount;
    if (a.type === 'fold' || a.type === 'timeout') s.folded = true;
    if (a.street === street && a.type !== 'ante') {
      s.bet = a.to;
      s.last = a;
    } else if (a.street === street) {
      s.last = a;
    }
  }
  let bets = 0;
  for (const s of seats.values()) bets += s.bet;
  if (final) {
    for (const p of hand.players) {
      const s = seats.get(p.seat)!;
      s.stack = p.endStack;
      s.bet = 0;
      s.last = null;
    }
  }
  const potTotal = hand.pots.reduce((a, p) => a + p.amount, 0);
  const pot = final ? potTotal : committed - bets;
  const boardCount = final
    ? hand.board.length
    : street === 'preflop'
      ? 0
      : street === 'flop'
        ? 3
        : street === 'turn'
          ? 4
          : 5;
  return { final, street, seats, pot, boardCount: Math.min(boardCount, hand.board.length) };
}

export default function HandReplay() {
  const { id } = useParams();
  const nav = useNavigate();
  const { me } = useAuth();
  const [hand, setHand] = useState<HandRecord | null>(null);
  const [error, setError] = useState('');
  const [step, setStep] = useState(0);
  const [auto, setAuto] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    setHand(null);
    setError('');
    api<{ hand: HandRecord }>(`/history/${id}`)
      .then((r) => {
        if (!alive) return;
        setHand(r.hand);
        setStep(0);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [id]);

  const last = hand ? hand.actions.length : 0;
  const go = useCallback((s: number) => setStep(Math.max(0, Math.min(last, s))), [last]);

  // auto play
  useEffect(() => {
    if (!auto || !hand) return;
    if (step >= last) {
      setAuto(false);
      return;
    }
    const t = setTimeout(() => setStep((s) => Math.min(last, s + 1)), 1000);
    return () => clearTimeout(t);
  }, [auto, step, last, hand]);

  // keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setAuto(false);
        setStep((s) => Math.max(0, s - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setAuto(false);
        setStep((s) => Math.min(last, s + 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [last]);

  // keep the current step visible in the action list
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('.ai.cur');
    const box = listRef.current;
    if (!el || !box) return;
    const top = el.offsetTop - box.offsetTop;
    if (top < box.scrollTop) box.scrollTop = top - 30;
    else if (top + el.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top + el.offsetHeight - box.clientHeight + 10;
  }, [step, hand]);

  const state = useMemo(() => (hand ? computeState(hand, step) : null), [hand, step]);

  // stack remaining after each action (for "올인" labels)
  const allInAfter = useMemo(() => {
    if (!hand) return [] as boolean[];
    const st = new Map(hand.players.map((p) => [p.seat, p.startStack]));
    return hand.actions.map((a) => {
      const left = (st.get(a.seat) ?? 0) - a.amount;
      st.set(a.seat, left);
      return a.amount > 0 && left <= 0;
    });
  }, [hand]);

  if (error) {
    return (
      <div className="page">
        <button className="btn btn-sm btn-ghost" onClick={() => nav('/history')}>
          ← 핸드 기록
        </button>
        <div className="empty" style={{ marginTop: 16 }}>
          <b>핸드를 불러오지 못했습니다</b>
          {error}
        </div>
      </div>
    );
  }
  if (!hand || !state) {
    return (
      <div className="page">
        <div className="empty">불러오는 중…</div>
      </div>
    );
  }

  const players = [...hand.players].sort((a, b) => a.seat - b.seat);
  const n = players.length;
  const heroIdx = Math.max(0, players.findIndex((p) => p.userId === me?.id));
  const hero = players[heroIdx];
  const heroNet = hero ? hero.endStack - hero.startStack : 0;
  const winners = new Map<string, { amount: number; hand?: string }>();
  for (const pot of hand.pots)
    for (const w of pot.winners) {
      const cur = winners.get(w.userId);
      winners.set(w.userId, { amount: (cur?.amount ?? 0) + w.amount, hand: cur?.hand ?? w.hand });
    }

  // group actions by street for the list
  const groups: { street: Street; items: { a: LoggedAction; i: number }[] }[] = [];
  hand.actions.forEach((a, i) => {
    let g = groups[groups.length - 1];
    if (!g || g.street !== a.street) {
      g = { street: a.street, items: [] };
      groups.push(g);
    }
    g.items.push({ a, i });
  });
  const streetBoard = (s: Street) =>
    s === 'flop' ? hand.board.slice(0, 3) : s === 'turn' ? hand.board.slice(3, 4) : s === 'river' ? hand.board.slice(4, 5) : [];
  const cls = (i: number) => (i === step ? 'cur' : i < step ? 'past' : 'future');
  const curAction = state.final ? null : hand.actions[step];

  return (
    <div className="page">
      <div className="page-head rp-head">
        <button className="btn btn-sm btn-ghost" onClick={() => nav('/history')}>
          ← 핸드 기록
        </button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1>
            {hand.tableName} <span style={{ color: 'var(--muted)', fontWeight: 700 }}>#{hand.handNo}</span>
          </h1>
          <p>
            {hand.mode === 'tournament' ? '토너먼트' : '캐시'} · 블라인드 {fmt(hand.sb)}/{fmt(hand.bb)}
            {hand.ante > 0 ? ` (앤티 ${fmt(hand.ante)})` : ''} · {n}명 · {timeAgo(hand.endedAt)}
          </p>
        </div>
        {hero && (
          <div className="kpi" style={{ padding: '10px 16px' }}>
            <small>내 손익</small>
            <b className={`num ${heroNet > 0 ? 'pos' : heroNet < 0 ? 'neg' : ''}`} style={{ fontSize: 20 }}>
              {heroNet > 0 ? '+' : heroNet < 0 ? '-' : ''}
              {fmt(Math.abs(heroNet))}
              <span className="rp-unit">{hand.mode === 'tournament' ? ' 칩' : ' P'}</span>
            </b>
          </div>
        )}
      </div>

      <div className="replay">
        <div className="card-panel rp-panel">
          <ReplayStage>
            {(L) => {
              const tOf = seatParams(L, n);
              const seatT = (i: number) => tOf[(i - heroIdx + n) % n];
              const pt = (i: number, f = 1, extraDeg = 0) => {
                const ang = seatT(i) + (extraDeg * Math.PI) / 180;
                return { left: L.cx + L.rx * f * Math.cos(ang), top: L.cy + L.ry * f * Math.sin(ang) };
              };
              const betPt = (i: number) => {
                if (!L.sideBets) return pt(i, Math.sin(seatT(i)) > 0.8 ? L.betF - 0.1 : L.betF);
                const c = Math.cos(seatT(i));
                const sn = Math.sin(seatT(i));
                const p0 = pt(i);
                if (Math.abs(c) > 0.3 && Math.abs(sn) < 0.8) return { left: p0.left - Math.sign(c) * 74, top: p0.top };
                return { left: p0.left, top: sn > 0 ? p0.top - (i === heroIdx ? 86 : 74) : p0.top + 66 };
              };
              const dealerPt = (i: number) => {
                if (!L.sideBets) return pt(i, L.dealerF, n > 2 ? Math.min(20, 360 / n / 3) : 18);
                const c = Math.cos(seatT(i));
                const sn = Math.sin(seatT(i));
                const p0 = pt(i);
                const side = sn > 0.8 ? (c < -0.05 ? -1 : 1) : Math.abs(c) > 0.3 ? -Math.sign(c) : 1;
                return { left: p0.left + side * 62, top: p0.top + (sn > 0.8 ? -30 : 30) };
              };
              return (
                <>
                  <div className="rp-felt" style={{ left: L.cx - L.rx, top: L.cy - L.ry, width: L.rx * 2, height: L.ry * 2 }} />
                  <div className="rp-pot" style={{ left: L.cx, top: L.cy - L.boardW * 0.7 - 30 }}>
                    {state.pot > 0 && (
                      <div className="pot-pill num">
                        <span className="chip g" />팟 {fmt(state.pot)}
                      </div>
                    )}
                    <div className="rp-street">{state.final ? '결과' : STREET_LABEL[state.street]}</div>
                  </div>
                  <div className="rp-board" style={{ left: L.cx, top: L.cy }}>
                    {Array.from({ length: 5 }, (_, i) =>
                      i < state.boardCount ? <PCard key={i} card={hand.board[i]} w={L.boardW} /> : <PCard key={i} w={L.boardW} />,
                    )}
                  </div>

                  {players.map((p, i) => {
                    const s = state.seats.get(p.seat)!;
                    const isHero = i === heroIdx;
                    const win = state.final ? winners.get(p.userId) : undefined;
                    const cards: (string | null)[] = p.hole.length > 0 ? p.hole : s.folded ? [] : [null, null];
                    const tag = s.last ? shortTag(s.last, allInAfter[hand.actions.indexOf(s.last)] ?? false) : null;
                    const acting = curAction?.seat === p.seat;
                    return (
                      <div
                        key={p.seat}
                        className={`rp-seat ${isHero ? 'me' : ''} ${s.folded ? 'folded' : ''} ${win ? 'winner' : ''} ${acting ? 'acting' : ''}`}
                        style={pt(i)}
                      >
                        {cards.length > 0 && (
                          <div className="rp-cards" style={s.folded && !isHero ? { opacity: 0.35 } : undefined}>
                            {cards.map((c, k) => (
                              <PCard key={k} card={c} w={isHero ? 40 : 30} />
                            ))}
                          </div>
                        )}
                        <div className="rp-avatar">
                          {p.name.slice(0, 1).toUpperCase()}
                          {tag && <span className={`action-tag ${tag.cls}`}>{tag.text}</span>}
                        </div>
                        <div className="rp-plate">
                          <div className="nm">{p.name}</div>
                          <div className="st num">{fmt(Math.max(0, s.stack))}</div>
                        </div>
                        {win && (
                          <div className="rp-win">
                            +{fmt(win.amount)}
                            {win.hand ? ` · ${win.hand}` : ''}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {players.map((p, i) => {
                    const s = state.seats.get(p.seat)!;
                    if (s.bet <= 0) return null;
                    return (
                      <div key={`b${p.seat}-${s.bet}`} className="rp-bet num" style={betPt(i)}>
                        <span className="chip" />
                        {fmt(s.bet)}
                      </div>
                    );
                  })}

                  {players.map((p, i) =>
                    p.seat === hand.dealerSeat ? (
                      <div key="dealer" className="dealer-btn rp-dealer" style={dealerPt(i)}>
                        D
                      </div>
                    ) : null,
                  )}
                </>
              );
            }}
          </ReplayStage>

          <div className="replay-ctrl">
            <button className="btn btn-sm" title="처음" onClick={() => { setAuto(false); go(0); }} disabled={step === 0}>
              ⏮
            </button>
            <button className="btn btn-sm" title="이전" onClick={() => { setAuto(false); go(step - 1); }} disabled={step === 0}>
              ◀
            </button>
            <button
              className={`btn btn-sm ${auto ? 'btn-primary' : ''}`}
              style={{ minWidth: 92 }}
              onClick={() => {
                if (!auto && step >= last) setStep(0);
                setAuto((a) => !a);
              }}
            >
              {auto ? '❚❚ 일시정지' : '▶ 자동 재생'}
            </button>
            <button className="btn btn-sm" title="다음" onClick={() => { setAuto(false); go(step + 1); }} disabled={step >= last}>
              ▶
            </button>
            <button className="btn btn-sm" title="마지막" onClick={() => { setAuto(false); go(last); }} disabled={step >= last}>
              ⏭
            </button>
          </div>
          <div style={{ textAlign: 'center', marginTop: 8, color: 'var(--muted)', fontSize: 12 }}>
            {step + 1} / {last + 1} · 키보드 ← → 로 이동
          </div>
        </div>

        <div className="card-panel">
          <div className="alist" ref={listRef}>
            {groups.map((g, gi) => (
              <div key={gi} style={{ display: 'contents' }}>
                <div className="st" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {STREET_LABEL[g.street]}
                  {streetBoard(g.street).length > 0 && <MiniCards cards={streetBoard(g.street)} />}
                </div>
                {g.items.map(({ a, i }) => (
                  <div
                    key={i}
                    className={`ai ${cls(i)}`}
                    onClick={() => {
                      setAuto(false);
                      go(i);
                    }}
                  >
                    <b style={{ minWidth: 0, flex: '0 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {a.name}
                      {a.userId === me?.id ? ' (나)' : ''}
                    </b>
                    <span className="num" style={{ marginLeft: 'auto', whiteSpace: 'nowrap' }}>
                      {actionLabel(a, allInAfter[i] ?? false)}
                    </span>
                  </div>
                ))}
              </div>
            ))}

            <div className="st" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              결과
              {hand.board.length > 0 && <MiniCards cards={hand.board} />}
            </div>
            <div
              className={`ai ${cls(last)}`}
              style={{ flexDirection: 'column', gap: 4 }}
              onClick={() => {
                setAuto(false);
                go(last);
              }}
            >
              {hand.pots.length === 0 && <span>팟 정보 없음</span>}
              {hand.pots.map((pot, pi) => (
                <div key={pi}>
                  <div style={{ fontWeight: 800 }}>
                    {pi === 0 ? '메인 팟' : `사이드 팟 ${pi}`} <span className="num">{fmt(pot.amount)}</span>
                  </div>
                  {pot.winners.map((w, wi) => (
                    <div key={wi} style={{ display: 'flex', gap: 8, paddingLeft: 8 }}>
                      <span>
                        🏆 {w.name}
                        {w.userId === me?.id ? ' (나)' : ''}
                        {w.hand ? <span style={{ color: 'var(--gold)' }}> · {w.hand}</span> : null}
                      </span>
                      <span className="num pos" style={{ marginLeft: 'auto' }}>
                        +{fmt(w.amount)}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
              {players.some((p) => p.userId !== me?.id && p.hole.length > 0) && (
                <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {players
                    .filter((p) => p.hole.length > 0)
                    .map((p) => (
                      <div key={p.seat} style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-2)' }}>
                        <MiniCards cards={p.hole} />
                        <span>{p.name}</span>
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
