import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, fmt, timeAgo } from '../api';
import { MiniCards } from '../components/Card';

interface HandSummary {
  id: string;
  net: number;
  hole: string[];
  endedAt: number;
  tableName: string;
  mode: 'cash' | 'tournament';
  handNo: number;
  board: string[];
  players: number;
  sb: number;
  bb: number;
  pot: number;
  won: boolean;
}

interface Stats {
  hands: number;
  net: number;
  wins: number;
  cashHands?: number;
  tourneyHands?: number;
}

type Filter = 'all' | 'cash' | 'tournament';
const PAGE = 50;

const signed = (n: number) => (n > 0 ? '+' : n < 0 ? '-' : '') + fmt(Math.abs(n));
const tone = (n: number) => (n > 0 ? 'pos' : n < 0 ? 'neg' : '');

export default function History() {
  const nav = useNavigate();
  const [hands, setHands] = useState<HandSummary[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [recentNet, setRecentNet] = useState(0);

  const load = useCallback(async (before?: number) => {
    const q = before ? `?before=${before}` : '';
    const r = await api<{ hands: HandSummary[]; stats: Stats }>(`/history${q}`);
    setStats(r.stats);
    setHasMore(r.hands.length >= PAGE);
    return r.hands;
  }, []);

  useEffect(() => {
    let alive = true;
    load()
      .then((h) => {
        if (!alive) return;
        setHands(h);
        // points only: tournament nets are chips and must not be mixed in
        setRecentNet(h.slice(0, PAGE).reduce((a, x) => a + (x.mode === 'cash' ? x.net : 0), 0));
      })
      .catch((e: Error) => alive && setError(e.message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [load]);

  const loadMore = async () => {
    const last = hands[hands.length - 1];
    if (!last) return;
    setMore(true);
    try {
      const h = await load(last.endedAt);
      setHands((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...h.filter((x) => !seen.has(x.id))];
      });
    } catch (e) {
      setError((e as Error).message);
    }
    setMore(false);
  };

  const shown = useMemo(() => (filter === 'all' ? hands : hands.filter((h) => h.mode === filter)), [hands, filter]);
  const winRate = stats && stats.hands > 0 ? Math.round(((stats.wins ?? 0) / stats.hands) * 1000) / 10 : 0;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>핸드 기록</h1>
          <p>내가 플레이한 핸드를 다시 보고 복기해 보세요.</p>
        </div>
      </div>

      <div className="stats-row">
        <div className="kpi">
          <small>총 핸드 수</small>
          <b className="num">{fmt(stats?.hands ?? 0)}</b>
          {stats && stats.cashHands !== undefined && (
            <span className="kpi-sub">
              캐시 {fmt(stats.cashHands)} · 토너먼트 {fmt(stats.tourneyHands ?? 0)}
            </span>
          )}
        </div>
        <div className="kpi">
          <small>캐시 누적 손익 (P)</small>
          <b className={`num ${tone(stats?.net ?? 0)}`}>
            {signed(stats?.net ?? 0)}
            <span className="unit"> P</span>
          </b>
          <span className="kpi-sub">토너먼트 칩 제외</span>
        </div>
        <div className="kpi">
          <small>승률</small>
          <b className="num">{winRate}%</b>
        </div>
        <div className="kpi">
          <small>최근 50핸드 손익 (캐시)</small>
          <b className={`num ${tone(recentNet)}`}>
            {signed(recentNet)}
            <span className="unit"> P</span>
          </b>
        </div>
      </div>

      <div className="tabs">
        <div className="seg" style={{ width: 'min(100%, 360px)' }}>
          {(
            [
              ['all', '전체'],
              ['cash', '캐시'],
              ['tournament', '토너먼트'],
            ] as [Filter, string][]
          ).map(([k, label]) => (
            <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="empty">
          <b>불러오지 못했습니다</b>
          {error}
        </div>
      )}

      {loading ? (
        <div className="empty">불러오는 중…</div>
      ) : shown.length === 0 && !error ? (
        <div className="empty">
          <b>아직 플레이한 핸드가 없습니다</b>
          {filter === 'all' ? '테이블에 앉아 첫 핸드를 플레이해 보세요.' : '이 모드로 플레이한 핸드가 없습니다.'}
        </div>
      ) : (
        <div className="hlist">
          {shown.map((h) => (
            <div
              key={h.id}
              className="hrow"
              role="button"
              tabIndex={0}
              onClick={() => nav(`/history/${h.id}`)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') nav(`/history/${h.id}`);
              }}
            >
              <span className="tm" style={{ color: 'var(--muted)', fontSize: 13 }}>
                {timeAgo(h.endedAt)}
              </span>
              <div className="meta">
                <b>{h.tableName}</b>
                <small>
                  #{h.handNo} · {fmt(h.sb)}/{fmt(h.bb)}
                  {h.mode === 'tournament' ? ' · 토너먼트' : ''} · {h.players}명 · 팟 {fmt(h.pot)}
                </small>
              </div>
              <span className="hc">
                <MiniCards cards={h.hole.length ? h.hole : [null, null]} />
              </span>
              <span className="bd">{h.board.length > 0 ? <MiniCards cards={h.board} /> : <span style={{ color: 'var(--muted)', fontSize: 12 }}>보드 없음</span>}</span>
              {h.mode === 'tournament' ? (
                <span className={`net num chips ${tone(h.net)}`} title="토너먼트 칩 (포인트 아님)">
                  {signed(h.net)}
                  <span className="unit"> 칩</span>
                </span>
              ) : (
                <span className={`net num ${tone(h.net)}`}>
                  {signed(h.net)}
                  <span className="unit"> P</span>
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      {!loading && hasMore && hands.length > 0 && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 16 }}>
          <button className="btn btn-ghost" onClick={loadMore} disabled={more}>
            {more ? '불러오는 중…' : '더 보기'}
          </button>
        </div>
      )}
    </div>
  );
}
