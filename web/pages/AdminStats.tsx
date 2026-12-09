import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, fmt, fmtShort, timeAgo } from '../api';
import { MiniCards, PCard } from '../components/Card';
import {
  Columns,
  divColor,
  Empty,
  HBars,
  inkFor,
  Meters,
  ORDINAL5,
  Panel,
  pct,
  safeDiv,
  ScaleLegend,
  SegBar,
  seqColor,
  SERIES,
  Tip,
  TipProvider,
  useTipProps,
} from '../components/charts';
import type { AdminStats as Stats } from '../../src/shared/stats';
import { startingGrid } from '../../src/shared/stats';
import { CATEGORY_NAMES } from '../../src/shared/cards';

/* ------------------------------------------------------------------ constants */
const RANKS_DESC = ['A', 'K', 'Q', 'J', 'T', '9', '8', '7', '6', '5', '4', '3', '2'];
const SUITS = ['s', 'h', 'd', 'c'] as const;
const SUIT_GLYPH: Record<string, string> = { s: '♠', h: '♥', d: '♦', c: '♣' };
const SUIT_NAME: Record<string, string> = {
  s: '스페이드',
  h: '하트',
  d: '다이아',
  c: '클럽',
};
const rankLabel = (r: string) => (r === 'T' ? '10' : r);
const STREET_NAME: Record<string, string> = {
  preflop: '프리플랍',
  flop: '플랍',
  turn: '턴',
  river: '리버',
  showdown: '쇼다운',
};
const STREETS = ['preflop', 'flop', 'turn', 'river', 'showdown'] as const;
const ACTION_TYPES = ['fold', 'check', 'call', 'bet', 'raise', 'allin', 'timeout'] as const;
const ACTION_NAME: Record<string, string> = {
  fold: '폴드',
  check: '체크',
  call: '콜',
  bet: '벳',
  raise: '레이즈',
  allin: '올인',
  timeout: '타임아웃',
  other: '기타',
};
const FORCED = new Set(['sb', 'bb', 'ante']);
const MIN_SAMPLE = 3;
const STATUS_NAME: Record<string, string> = {
  waiting: '대기',
  running: '진행 중',
  finished: '종료',
  closed: '닫힘',
};

const signed = (n: number) => (n > 0 ? '+' : n < 0 ? '-' : '') + fmt(Math.abs(n));
/** big blinds, e.g. "+1.25 BB" — starting-hand results are normalised to BB so cash and tournament hands are comparable */
const bbFmt = (n: number, digits = 2) => {
  const r = Number(n.toFixed(digits));
  return (r > 0 ? '+' : r < 0 ? '-' : '') + Math.abs(r).toLocaleString('ko-KR', { minimumFractionDigits: digits, maximumFractionDigits: digits }) + ' BB';
};
const pnCls = (n: number) => (n > 0 ? 'pos' : n < 0 ? 'neg' : '');
const fmtDateTime = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const kstDay = (t: number) => new Date(t + 9 * 3600_000).toISOString().slice(0, 10);

function SuitGlyph({ s }: { s: string }) {
  return <span className={`suit-g ${s}`}>{SUIT_GLYPH[s]}</span>;
}
function CardName({ card }: { card: string }) {
  return (
    <>
      {rankLabel(card[0])}
      <SuitGlyph s={card[1]} />
    </>
  );
}

/* ------------------------------------------------------------------ page */
export default function AdminStats() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [rebuild, setRebuild] = useState<{
    done: number;
    remaining: number;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      setStats(await api<Stats>('/admin/stats'));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const runRebuild = async () => {
    let done = 0;
    setRebuild({ done: 0, remaining: stats?.pendingRebuild ?? 0 });
    try {
      for (let i = 0; i < 1000; i++) {
        const r = await api<{ processed: number; remaining: number }>('/admin/stats/rebuild', {});
        done += r.processed;
        setRebuild({ done, remaining: r.remaining });
        if (r.remaining <= 0 || r.processed <= 0) break;
      }
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setRebuild(null);
    }
  };

  return (
    <TipProvider>
      <div className="page admin-stats">
        <div className="page-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <h1>통계 대시보드</h1>
            <p>{stats ? `기준 시각 ${fmtDateTime(stats.generatedAt)}` : '전체 게임 데이터를 모아 봅니다'}</p>
          </div>
          <Link to="/admin" className="btn btn-sm btn-ghost">
            관리자 홈
          </Link>
          <button className="btn btn-sm" onClick={load} disabled={loading}>
            {loading ? '불러오는 중…' : '새로고침'}
          </button>
        </div>

        {err && <div className="as-banner err">{err}</div>}

        {stats && stats.pendingRebuild > 0 && (
          <div className="as-banner">
            <div>
              <b>집계되지 않은 핸드 {fmt(rebuild ? rebuild.remaining : stats.pendingRebuild)}개</b>
              <span className="hint"> 이전 데이터의 통계 컬럼이 비어 있어 일부 수치가 빠져 있습니다.</span>
              {rebuild && <span className="hint"> · {fmt(rebuild.done)}개 처리됨</span>}
            </div>
            <button className="btn btn-sm btn-gold" onClick={runRebuild} disabled={!!rebuild}>
              {rebuild ? '재집계 중…' : '통계 재집계'}
            </button>
          </div>
        )}

        {!stats && loading && <div className="empty">불러오는 중…</div>}
        {stats && (
          <div className={`as-body ${loading ? 'refetch' : ''}`}>
            <Overview s={stats} />
            <h2 className="as-h2">카드</h2>
            <CardSection s={stats} />
            <h2 className="as-h2">스타팅 핸드</h2>
            <StartingSection s={stats} />
            <h2 className="as-h2">족보 · 진행</h2>
            <div className="as-grid2">
              <CategoryPanel s={stats} />
              <EndStreetPanel s={stats} />
            </div>
            <div className="as-grid2">
              <ActionsPanel s={stats} />
              <BoardPanel s={stats} />
            </div>
            <h2 className="as-h2">시간대</h2>
            <TimePanels s={stats} />
            <h2 className="as-h2">플레이어</h2>
            <Leaderboard s={stats} />
            <h2 className="as-h2">팟 · 테이블</h2>
            <BiggestPots s={stats} />
            <TablesPanel s={stats} />
          </div>
        )}
      </div>
    </TipProvider>
  );
}

/* ------------------------------------------------------------------ 1. overview */
function Overview({ s }: { s: Stats }) {
  const o = s.overview;
  const tiles: { label: string; value: string; sub?: string; cls?: string }[] = [
    {
      label: '총 팟 규모',
      value: fmtShort(o.totalPot),
      sub: fmt(o.totalPot),
    },
    { label: '평균 팟', value: fmtShort(Math.round(o.avgPot || 0)) },
    { label: '최대 팟', value: fmtShort(o.maxPot) },
    {
      label: '쇼다운 비율',
      value: o.hands ? ((o.showdownRate || 0) * 100).toFixed(1) + '%' : '–',
    },
    {
      label: '평균 인원',
      value: o.hands ? (o.avgPlayers || 0).toFixed(1) + '명' : '–',
    },
    {
      label: '활성 플레이어',
      value: `${fmt(o.activePlayers)} / ${fmt(o.users)}`,
      sub: `전체 유저 중 ${pct(o.activePlayers, o.users, 0)}`,
    },
    {
      label: '테이블 (열린/전체)',
      value: `${fmt(o.openTables)} / ${fmt(o.tables)}`,
    },
    { label: '완료 토너먼트', value: fmt(o.tournaments) },
    {
      label: '유통 포인트',
      value: fmtShort(o.pointsInCirculation),
      sub: fmt(o.pointsInCirculation),
    },
    {
      label: '관리자 지급',
      value: (o.pointsGranted > 0 ? '+' : '') + fmtShort(o.pointsGranted),
      cls: o.pointsGranted > 0 ? 'pos' : '',
    },
    {
      label: '관리자 회수',
      value: (o.pointsRevoked > 0 ? '-' : '') + fmtShort(Math.abs(o.pointsRevoked)),
      cls: o.pointsRevoked > 0 ? 'neg' : '',
    },
  ];
  const cash = s.byMode.find((m) => m.mode === 'cash') ?? {
    hands: 0,
    totalPot: 0,
  };
  const tour = s.byMode.find((m) => m.mode === 'tournament') ?? {
    hands: 0,
    totalPot: 0,
  };
  return (
    <>
      <div className="as-hero-row">
        <div className="as-hero card-panel">
          <small>총 핸드</small>
          <b>{fmt(o.hands)}</b>
          <span className="hint">
            캐시 {fmt(cash.hands)} · 토너먼트 {fmt(tour.hands)}
          </span>
        </div>
        <Panel title="모드별 비중" sub="캐시 vs 토너먼트" className="as-mode">
          <div className="as-mode-rows">
            <div>
              <small className="hint">핸드 수</small>
              <SegBar
                parts={[
                  {
                    key: 'c',
                    label: '캐시',
                    value: cash.hands,
                    color: SERIES[0],
                  },
                  {
                    key: 't',
                    label: '토너먼트',
                    value: tour.hands,
                    color: SERIES[1],
                  },
                ]}
                legendValues
              />
            </div>
            <div>
              <small className="hint">팟 규모</small>
              <SegBar
                parts={[
                  {
                    key: 'c',
                    label: '캐시',
                    value: cash.totalPot,
                    color: SERIES[0],
                  },
                  {
                    key: 't',
                    label: '토너먼트',
                    value: tour.totalPot,
                    color: SERIES[1],
                  },
                ]}
                legendValues
              />
            </div>
          </div>
        </Panel>
      </div>
      <div className="as-kpis">
        {tiles.map((t) => (
          <div className="kpi" key={t.label} title={t.sub}>
            <small>{t.label}</small>
            <b className={t.cls}>{t.value}</b>
            {t.sub && <span className="hint">{t.sub}</span>}
          </div>
        ))}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ 2. cards */
type CardMetric = 'appear' | 'hole' | 'board' | 'winning' | 'winRate';
const CARD_METRICS: { k: CardMetric; label: string }[] = [
  { k: 'appear', label: '등장 횟수' },
  { k: 'hole', label: '홀카드' },
  { k: 'board', label: '보드' },
  { k: 'winning', label: '승리 기여' },
  { k: 'winRate', label: '승리 비율' },
];

function CardSection({ s }: { s: Stats }) {
  const [metric, setMetric] = useState<CardMetric>('appear');
  const [sel, setSel] = useState<string | null>(null);
  const tipProps = useTipProps();

  const byCard = useMemo(() => {
    const m = new Map<string, { hole: number; board: number; winning: number }>();
    for (const c of s.cards) m.set(c.card, c);
    return m;
  }, [s.cards]);
  const get = (card: string) => byCard.get(card) ?? { hole: 0, board: 0, winning: 0 };
  const val = (card: string, k: CardMetric = metric) => {
    const c = get(card);
    if (k === 'appear') return c.hole + c.board;
    if (k === 'winRate') return safeDiv(c.winning, c.hole + c.board);
    return c[k];
  };
  const isRate = metric === 'winRate';
  const all = RANKS_DESC.flatMap((r) => SUITS.map((su) => r + su));
  const vals = all.map((c) => val(c));
  const max = Math.max(0, ...vals);
  const min = Math.min(...vals);
  const show = (v: number) => (isRate ? (v * 100).toFixed(1) + '%' : fmt(v));
  const totalAppear = s.cards.reduce((a, c) => a + c.hole + c.board, 0);

  const cardTip = (card: string) => () => {
    const c = get(card);
    return (
      <Tip
        title={
          <>
            <CardName card={card} /> {SUIT_NAME[card[1]]}
          </>
        }
        rows={[
          { label: '등장 (홀+보드)', value: fmt(c.hole + c.board) },
          { label: '홀카드', value: fmt(c.hole) },
          { label: '보드', value: fmt(c.board) },
          { label: '승리 기여', value: fmt(c.winning) },
          { label: '승리 비율', value: pct(c.winning, c.hole + c.board) },
        ]}
      />
    );
  };

  const top = (k: CardMetric) =>
    [...all]
      .map((c) => ({ c, v: val(c, k) }))
      .filter((x) => x.v > 0)
      .sort((a, b) => b.v - a.v)
      .slice(0, 5);

  const suitRows = SUITS.map((su) => {
    const v = RANKS_DESC.reduce((a, r) => a + val(r + su, 'appear'), 0);
    const w = RANKS_DESC.reduce((a, r) => a + get(r + su).winning, 0);
    return { su, v, w };
  });
  const rankRows = RANKS_DESC.map((r) => ({
    r,
    v: SUITS.reduce((a, su) => a + val(r + su, 'appear'), 0),
    w: SUITS.reduce((a, su) => a + get(r + su).winning, 0),
  }));
  const selC = sel ? get(sel) : null;

  if (totalAppear === 0)
    return (
      <Panel title="카드 등장 히트맵">
        <Empty text="아직 집계된 카드가 없습니다" />
      </Panel>
    );

  return (
    <>
      <Panel
        title="카드 히트맵"
        sub={isRate ? '승리 비율 = 쇼다운 승자의 베스트 5장에 포함된 횟수 ÷ 등장 횟수' : '52장 × 지표 · 색이 밝을수록 큰 값'}
        right={
          <div className="seg seg-sm">
            {CARD_METRICS.map((m) => (
              <button key={m.k} className={metric === m.k ? 'on' : ''} onClick={() => setMetric(m.k)}>
                {m.label}
              </button>
            ))}
          </div>
        }
      >
        <div className="sh-wrap card-wrap">
          <div className="heat-scroll">
            <div className="cardheat">
              <span />
              {RANKS_DESC.map((r) => (
                <span key={r} className="heat-ax">
                  {rankLabel(r)}
                </span>
              ))}
              {SUITS.map((su) => (
                <FragmentRow key={su}>
                  <span className="heat-ax">
                    <SuitGlyph s={su} />
                  </span>
                  {RANKS_DESC.map((r) => {
                    const card = r + su;
                    const v = val(card);
                    const t = max > min ? (v - min) / (max - min) : max > 0 ? 1 : 0;
                    const fill = v > 0 || (isRate && get(card).hole + get(card).board > 0) ? seqColor(t) : 'var(--panel-2)';
                    return (
                      <button
                        key={card}
                        className={`heat-cell ${sel === card ? 'sel' : ''}`}
                        style={{
                          background: fill,
                          color: inkFor(fill.startsWith('#') ? fill : '#1b2340'),
                        }}
                        onClick={() => setSel(sel === card ? null : card)}
                        aria-label={`${card} ${show(v)}`}
                        {...tipProps(cardTip(card))}
                      >
                        <span className="heat-card">
                          {rankLabel(r)}
                          {SUIT_GLYPH[su]}
                        </span>
                      </button>
                    );
                  })}
                </FragmentRow>
              ))}
            </div>
          </div>
          <div className="heat-foot">
            <ScaleLegend min={show(min)} max={show(max)} />
            {sel && selC ? (
              <div className="heat-detail">
                <PCard card={sel} w={34} />
                <div>
                  <b>
                    등장 {fmt(selC.hole + selC.board)} · 승리 기여 {fmt(selC.winning)} ({pct(selC.winning, selC.hole + selC.board)})
                  </b>
                  <span className="hint">
                    홀카드 {fmt(selC.hole)} · 보드 {fmt(selC.board)}
                  </span>
                </div>
              </div>
            ) : (
              <span className="hint">셀을 눌러 상세 보기</span>
            )}
          </div>
        </div>
      </Panel>

      <div className="as-grid2">
        <Panel title="TOP 5 가장 많이 나온 카드" sub="홀카드 + 보드 합계">
          <TopCards
            rows={top('appear').map((x) => ({
              c: x.c,
              main: fmt(x.v),
              sub: `홀 ${fmt(get(x.c).hole)} · 보드 ${fmt(get(x.c).board)}`,
            }))}
          />
        </Panel>
        <Panel title="TOP 5 승리 기여 카드" sub="쇼다운 승자의 베스트 5장에 포함된 횟수">
          <TopCards
            rows={top('winning').map((x) => ({
              c: x.c,
              main: fmt(x.v),
              sub: `승리 비율 ${pct(get(x.c).winning, get(x.c).hole + get(x.c).board)}`,
            }))}
          />
        </Panel>
      </div>

      <div className="as-grid2">
        <Panel title="무늬별 등장" sub="오른쪽 열 = 승리 기여 비율">
          <HBars
            extraHead="승리 비율"
            rows={suitRows.map((x) => ({
              key: x.su,
              label: (
                <>
                  <SuitGlyph s={x.su} /> {SUIT_NAME[x.su]}
                </>
              ),
              value: x.v,
              display: fmt(x.v),
              extra: pct(x.w, x.v),
              tip: () => (
                <Tip
                  title={SUIT_NAME[x.su]}
                  rows={[
                    { label: '등장', value: fmt(x.v) },
                    { label: '전체 대비', value: pct(x.v, totalAppear) },
                    { label: '승리 기여', value: fmt(x.w) },
                  ]}
                />
              ),
            }))}
          />
        </Panel>
        <Panel title="숫자별 등장" sub="A → 2 · 막대에 마우스를 올리면 승리 기여가 보입니다">
          <Columns
            height={150}
            data={rankRows.map((x) => ({
              key: x.r,
              value: x.v,
              label: rankLabel(x.r),
              tip: () => (
                <Tip
                  title={rankLabel(x.r)}
                  rows={[
                    { label: '등장', value: fmt(x.v) },
                    { label: '전체 대비', value: pct(x.v, totalAppear) },
                    { label: '승리 기여', value: fmt(x.w) },
                    { label: '승리 비율', value: pct(x.w, x.v) },
                  ]}
                />
              ),
            }))}
          />
        </Panel>
      </div>

      <details className="card-panel viz-table-view">
        <summary>카드 52장 전체 표 보기</summary>
        <div className="table-scroll">
          <table className="dtable compact">
            <thead>
              <tr>
                <th>카드</th>
                <th className="r">등장</th>
                <th className="r">홀카드</th>
                <th className="r">보드</th>
                <th className="r">승리 기여</th>
                <th className="r">승리 비율</th>
              </tr>
            </thead>
            <tbody>
              {all.map((c) => {
                const x = get(c);
                return (
                  <tr key={c}>
                    <td>
                      <CardName card={c} />
                    </td>
                    <td className="r num">{fmt(x.hole + x.board)}</td>
                    <td className="r num">{fmt(x.hole)}</td>
                    <td className="r num">{fmt(x.board)}</td>
                    <td className="r num">{fmt(x.winning)}</td>
                    <td className="r num">{pct(x.winning, x.hole + x.board)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}

function FragmentRow({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

function TopCards({ rows }: { rows: { c: string; main: string; sub: string }[] }) {
  if (!rows.length) return <Empty />;
  return (
    <ol className="topcards">
      {rows.map((r, i) => (
        <li key={r.c}>
          <span className="rank-no">{i + 1}</span>
          <PCard card={r.c} w={34} />
          <div className="tc-meta">
            <b className="num">{r.main}</b>
            <span className="hint">{r.sub}</span>
          </div>
        </li>
      ))}
    </ol>
  );
}

/* ------------------------------------------------------------------ 3. starting hands */
type ShMetric = 'dealt' | 'winRate' | 'avgNet' | 'vpip' | 'sdWin';
const SH_METRICS: { k: ShMetric; label: string }[] = [
  { k: 'dealt', label: '받은 횟수' },
  { k: 'winRate', label: '승률' },
  { k: 'avgNet', label: '평균 손익 (BB)' },
  { k: 'vpip', label: 'VPIP률' },
  { k: 'sdWin', label: '쇼다운 승률' },
];
type ShRow = Stats['startingHands'][number];
const EMPTY_SH = (cls: string): ShRow => ({
  cls,
  dealt: 0,
  won: 0,
  net: 0,
  vpip: 0,
  showdowns: 0,
  sdWins: 0,
});

function StartingSection({ s }: { s: Stats }) {
  const [metric, setMetric] = useState<ShMetric>('dealt');
  const [sel, setSel] = useState<string | null>(null);
  const tipProps = useTipProps();
  const grid = useMemo(() => startingGrid(), []);
  const map = useMemo(() => new Map(s.startingHands.map((h) => [h.cls, h])), [s.startingHands]);
  const get = (cls: string) => map.get(cls) ?? EMPTY_SH(cls);
  const denom = (h: ShRow) => (metric === 'sdWin' ? h.showdowns : h.dealt);
  const val = (h: ShRow): number | null => {
    if (metric === 'dealt') return h.dealt;
    if (denom(h) <= 0) return null;
    if (metric === 'winRate') return h.won / h.dealt;
    if (metric === 'avgNet') return h.net / h.dealt;
    if (metric === 'vpip') return h.vpip / h.dealt;
    return h.sdWins / h.showdowns;
  };
  const isRate = metric === 'winRate' || metric === 'vpip' || metric === 'sdWin';
  const showV = (v: number | null) => (v === null ? '–' : isRate ? (v * 100).toFixed(1) + '%' : metric === 'avgNet' ? bbFmt(v) : fmt(v));
  const vals = grid
    .flat()
    .map((c) => val(get(c)))
    .filter((v): v is number => v !== null);
  const max = Math.max(0, ...vals);
  const maxAbs = Math.max(0, ...vals.map(Math.abs));
  const totalDealt = s.startingHands.reduce((a, h) => a + h.dealt, 0);

  const color = (h: ShRow) => {
    const v = val(h);
    if (v === null || (metric === 'dealt' && v === 0)) return null;
    if (metric === 'avgNet') return divColor(maxAbs > 0 ? v / maxAbs : 0);
    if (isRate) return seqColor(v); // rates on an absolute 0–100% scale
    return seqColor(max > 0 ? v / max : 0);
  };

  const shTip = (h: ShRow) => () => (
    <Tip
      title={
        <>
          {h.cls}
          {h.dealt < MIN_SAMPLE && h.dealt > 0 ? ' · 표본 적음' : ''}
        </>
      }
      rows={[
        { label: '받은 횟수', value: fmt(h.dealt) },
        { label: '승률', value: pct(h.won, h.dealt) },
        { label: '총 손익', value: bbFmt(h.net, 1) },
        {
          label: '평균 손익',
          value: h.dealt ? bbFmt(h.net / h.dealt) : '–',
        },
        { label: 'VPIP', value: pct(h.vpip, h.dealt) },
        {
          label: '쇼다운 승률',
          value: `${pct(h.sdWins, h.showdowns)} (${h.sdWins}/${h.showdowns})`,
        },
      ]}
    />
  );

  const ranked = s.startingHands.filter((h) => h.dealt >= MIN_SAMPLE);
  const best = [...ranked]
    .sort((a, b) => b.net / b.dealt - a.net / a.dealt)
    .filter((h) => h.net > 0)
    .slice(0, 10);
  const worst = [...ranked]
    .sort((a, b) => a.net / a.dealt - b.net / b.dealt)
    .filter((h) => h.net < 0)
    .slice(0, 10);
  const selH = sel ? get(sel) : null;

  if (totalDealt === 0)
    return (
      <Panel title="스타팅 핸드 그리드">
        <Empty text="아직 집계된 스타팅 핸드가 없습니다" />
      </Panel>
    );

  return (
    <>
      <Panel
        title="스타팅 핸드 그리드"
        sub="우상단 = 수딧(s), 좌하단 = 오프수딧(o), 대각선 = 페어"
        right={
          <div className="seg seg-sm">
            {SH_METRICS.map((m) => (
              <button key={m.k} className={metric === m.k ? 'on' : ''} onClick={() => setMetric(m.k)}>
                {m.label}
              </button>
            ))}
          </div>
        }
      >
        <div className="sh-wrap">
          <div className="heat-scroll">
            <div className="shgrid">
              {grid.flat().map((cls) => {
                const h = get(cls);
                const fill = color(h);
                const low = h.dealt > 0 && h.dealt < MIN_SAMPLE && metric !== 'dealt';
                return (
                  <button
                    key={cls}
                    className={`sh-cell ${sel === cls ? 'sel' : ''} ${low ? 'low' : ''} ${fill ? '' : 'none'}`}
                    style={fill ? { background: fill, color: inkFor(fill) } : undefined}
                    onClick={() => setSel(sel === cls ? null : cls)}
                    aria-label={`${cls} ${showV(val(h))}`}
                    {...tipProps(shTip(h))}
                  >
                    {cls}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="sh-side">
            {metric === 'avgNet' ? (
              <ScaleLegend min={bbFmt(-maxAbs)} max={bbFmt(maxAbs)} diverging />
            ) : isRate ? (
              <ScaleLegend min="0%" max="100%" />
            ) : (
              <ScaleLegend min="0" max={fmt(max)} />
            )}
            <p className="hint">
              흐린 셀 = 표본 {MIN_SAMPLE}회 미만
              {metric === 'avgNet' ? ' · 파랑 = 이익, 빨강 = 손실 · 손익은 빅블라인드(BB) 단위로 캐시·토너먼트 합산' : ''}
            </p>
            {selH ? (
              <div className="sh-detail">
                <div className="sh-detail-head">
                  <b>{selH.cls}</b>
                  <span className="hint">전체 핸드의 {pct(selH.dealt, totalDealt)}</span>
                </div>
                <dl>
                  <dt>받은 횟수</dt>
                  <dd className="num">{fmt(selH.dealt)}</dd>
                  <dt>승리</dt>
                  <dd className="num">
                    {fmt(selH.won)} ({pct(selH.won, selH.dealt)})
                  </dd>
                  <dt>총 손익</dt>
                  <dd className={`num ${pnCls(selH.net)}`}>{bbFmt(selH.net, 1)}</dd>
                  <dt>평균 손익</dt>
                  <dd className={`num ${pnCls(selH.net)}`}>{selH.dealt ? bbFmt(selH.net / selH.dealt) : '–'}</dd>
                  <dt>VPIP</dt>
                  <dd className="num">{pct(selH.vpip, selH.dealt)}</dd>
                  <dt>쇼다운</dt>
                  <dd className="num">
                    {fmt(selH.showdowns)}회 · 승 {pct(selH.sdWins, selH.showdowns)}
                  </dd>
                </dl>
              </div>
            ) : (
              <p className="hint">셀을 눌러 상세 보기</p>
            )}
          </div>
        </div>
      </Panel>

      <div className="as-grid2">
        <Panel title="가장 많이 번 핸드 TOP 10" sub={`핸드당 평균 손익(BB) · ${MIN_SAMPLE}회 이상 받은 핸드만`}>
          <ShRank rows={best} />
        </Panel>
        <Panel title="가장 많이 잃은 핸드 TOP 10" sub={`핸드당 평균 손익(BB) · ${MIN_SAMPLE}회 이상 받은 핸드만`}>
          <ShRank rows={worst} />
        </Panel>
      </div>
    </>
  );
}

function ShRank({ rows }: { rows: ShRow[] }) {
  if (!rows.length) return <Empty text={`표본이 ${MIN_SAMPLE}회 이상인 핸드가 아직 없습니다`} />;
  return (
    <div className="table-scroll">
      <table className="dtable compact">
        <thead>
          <tr>
            <th>핸드</th>
            <th className="r">평균 (BB)</th>
            <th className="r">총 (BB)</th>
            <th className="r">횟수</th>
            <th className="r">승률</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((h) => (
            <tr key={h.cls}>
              <td>
                <b>{h.cls}</b>
              </td>
              <td className={`r num ${pnCls(h.net)}`}>{bbFmt(h.net / h.dealt)}</td>
              <td className={`r num ${pnCls(h.net)}`}>{bbFmt(h.net, 1)}</td>
              <td className="r num">{fmt(h.dealt)}</td>
              <td className="r num">{pct(h.won, h.dealt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------------ 4. categories */
function CategoryPanel({ s }: { s: Stats }) {
  const byCat = new Map(s.categories.map((c) => [c.category, c]));
  const rows = CATEGORY_NAMES.map((name, i) => ({
    name,
    i,
    ...(byCat.get(i) ?? { showdowns: 0, wins: 0 }),
  })).reverse();
  const total = rows.reduce((a, r) => a + r.showdowns, 0);
  return (
    <Panel title="족보별 쇼다운" sub="쇼다운에서 공개된 족보 빈도 · 오른쪽 열 = 해당 족보로 이긴 비율">
      {total === 0 ? (
        <Empty text="쇼다운 기록이 없습니다" />
      ) : (
        <HBars
          extraHead="승률"
          rows={rows.map((r) => ({
            key: String(r.i),
            label: r.name,
            value: r.showdowns,
            display: fmt(r.showdowns),
            extra: pct(r.wins, r.showdowns, 0),
            tip: () => (
              <Tip
                title={r.name}
                rows={[
                  { label: '쇼다운', value: fmt(r.showdowns) },
                  { label: '전체 쇼다운 대비', value: pct(r.showdowns, total) },
                  { label: '승리', value: fmt(r.wins) },
                  { label: '승률', value: pct(r.wins, r.showdowns) },
                ]}
              />
            ),
          }))}
        />
      )}
    </Panel>
  );
}

/* ------------------------------------------------------------------ 5. hand progress */
function EndStreetPanel({ s }: { s: Stats }) {
  const by = new Map(s.endStreets.map((e) => [e.street, e.n]));
  const total = s.endStreets.reduce((a, e) => a + e.n, 0);
  return (
    <Panel title="핸드 종료 시점" sub="어느 스트리트에서 핸드가 끝났는지">
      {total === 0 ? (
        <Empty />
      ) : (
        <>
          <SegBar
            parts={STREETS.map((st, i) => ({
              key: st,
              label: STREET_NAME[st],
              value: by.get(st) ?? 0,
              color: ORDINAL5[i],
            }))}
            legendValues
          />
          <div className="mt12">
            <Meters
              rows={[
                {
                  key: 'flop',
                  label: '플랍까지 간 핸드',
                  n: total - (by.get('preflop') ?? 0),
                  d: total,
                  note: '핸드',
                },
                {
                  key: 'river',
                  label: '리버 이후까지 간 핸드',
                  n: (by.get('river') ?? 0) + (by.get('showdown') ?? 0),
                  d: total,
                  note: '핸드',
                },
                {
                  key: 'sd',
                  label: '쇼다운',
                  n: by.get('showdown') ?? 0,
                  d: total,
                  note: '핸드',
                },
              ]}
            />
          </div>
        </>
      )}
    </Panel>
  );
}

function ActionsPanel({ s }: { s: Stats }) {
  const tipProps = useTipProps();
  const streets = ['preflop', 'flop', 'turn', 'river'] as const;
  const types = [...ACTION_TYPES, 'other'] as const;
  const matrix = streets.map((st) => {
    const row: Record<string, number> = {};
    for (const t of types) row[t] = 0;
    for (const a of s.actions) {
      if (a.street !== st || FORCED.has(a.type)) continue;
      const k = (ACTION_TYPES as readonly string[]).includes(a.type) ? a.type : 'other';
      row[k] += a.n;
    }
    const total = types.reduce((x, t) => x + row[t], 0);
    return { st, row, total };
  });
  const usedTypes = types.filter((t) => matrix.some((m) => m.row[t] > 0));
  const colorOf = (t: string) => SERIES[types.indexOf(t as (typeof types)[number])];
  const grand = matrix.reduce((a, m) => a + m.total, 0);
  return (
    <Panel title="스트리트별 액션 분포" sub="블라인드·앤티 같은 강제 베팅 제외 · 각 막대 = 해당 스트리트 100%">
      {grand === 0 ? (
        <Empty />
      ) : (
        <>
          <div className="act-rows">
            {matrix.map((m) => (
              <div className="act-row" key={m.st}>
                <span className="act-label">
                  {STREET_NAME[m.st]}
                  <em className="num">{fmtShort(m.total)}</em>
                </span>
                {m.total === 0 ? (
                  <span className="hint">기록 없음</span>
                ) : (
                  <div className="segbar">
                    {usedTypes
                      .filter((t) => m.row[t] > 0)
                      .map((t) => {
                        const share = m.row[t] / m.total;
                        const c = colorOf(t);
                        return (
                          <div
                            key={t}
                            className="seg-block"
                            style={{
                              flexGrow: m.row[t],
                              background: c,
                              color: inkFor(c),
                            }}
                            {...tipProps(() => (
                              <Tip
                                title={`${STREET_NAME[m.st]} · ${ACTION_NAME[t]}`}
                                rows={[
                                  {
                                    label: '비율',
                                    value: pct(m.row[t], m.total),
                                    color: c,
                                  },
                                  { label: '횟수', value: fmt(m.row[t]) },
                                ]}
                              />
                            ))}
                          >
                            {share >= 0.12 && <span>{Math.round(share * 100)}%</span>}
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="viz-legend">
            {usedTypes.map((t) => (
              <span key={t}>
                <i style={{ background: colorOf(t) }} />
                {ACTION_NAME[t]}
              </span>
            ))}
          </div>
          <details className="viz-table-view inner">
            <summary>표로 보기</summary>
            <div className="table-scroll">
              <table className="dtable compact">
                <thead>
                  <tr>
                    <th>스트리트</th>
                    {usedTypes.map((t) => (
                      <th className="r" key={t}>
                        {ACTION_NAME[t]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrix.map((m) => (
                    <tr key={m.st}>
                      <td>{STREET_NAME[m.st]}</td>
                      {usedTypes.map((t) => (
                        <td className="r num" key={t}>
                          {fmt(m.row[t])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </Panel>
  );
}

function BoardPanel({ s }: { s: Stats }) {
  const b = s.boards;
  return (
    <Panel title="보드 텍스처" sub={`플랍이 펼쳐진 핸드 ${fmt(b.flops)}개 기준`}>
      {b.flops === 0 ? (
        <Empty text="플랍까지 간 핸드가 없습니다" />
      ) : (
        <>
          <Meters
            rows={[
              {
                key: 'p',
                label: '페어 플랍',
                n: b.pairedFlops,
                d: b.flops,
                note: '플랍',
              },
            ]}
          />
          <div className="mt12">
            <small className="hint">무늬 구성</small>
            <SegBar
              parts={[
                {
                  key: 'm',
                  label: '모노톤 (1무늬)',
                  value: b.monotone,
                  color: ORDINAL5[0],
                },
                {
                  key: 't',
                  label: '투톤 (2무늬)',
                  value: b.twoTone,
                  color: ORDINAL5[2],
                },
                {
                  key: 'r',
                  label: '레인보우 (3무늬)',
                  value: b.rainbow,
                  color: ORDINAL5[4],
                },
              ]}
              legendValues
            />
          </div>
          <p className="hint mt12">이론값: 페어 플랍 ≈ 17%, 모노톤 ≈ 5%, 투톤 ≈ 55%, 레인보우 ≈ 40%</p>
        </>
      )}
    </Panel>
  );
}

/* ------------------------------------------------------------------ 6. time */
function TimePanels({ s }: { s: Stats }) {
  const [dm, setDm] = useState<'hands' | 'pot'>('hands');
  const byDay = new Map(s.daily.map((d) => [d.day, d]));
  const today = s.generatedAt || Date.now();
  const days = Array.from({ length: 30 }, (_, i) => kstDay(today - (29 - i) * 86400_000));
  const daily = days.map((day) => byDay.get(day) ?? { day, hands: 0, pot: 0 });
  const totalDaily = daily.reduce((a, d) => a + d.hands, 0);
  const byHour = new Map(s.hourly.map((h) => [h.hour, h.hands]));
  const hourly = Array.from({ length: 24 }, (_, h) => ({
    hour: h,
    hands: byHour.get(h) ?? 0,
  }));
  const totalHourly = hourly.reduce((a, h) => a + h.hands, 0);
  const peak = hourly.reduce((a, h) => (h.hands > a.hands ? h : a), hourly[0]);
  return (
    <div className="as-grid2 wide-left">
      <Panel
        title="일별 추이 (최근 30일)"
        sub={totalDaily ? `30일 합계 ${fmt(totalDaily)}핸드 · 하루 평균 ${(totalDaily / 30).toFixed(1)}` : undefined}
        right={
          <div className="seg seg-sm">
            <button className={dm === 'hands' ? 'on' : ''} onClick={() => setDm('hands')}>
              핸드 수
            </button>
            <button className={dm === 'pot' ? 'on' : ''} onClick={() => setDm('pot')}>
              팟 규모
            </button>
          </div>
        }
      >
        {totalDaily === 0 ? (
          <Empty text="최근 30일간 핸드가 없습니다" />
        ) : (
          <Columns
            data={daily.map((d, i) => ({
              key: d.day,
              value: dm === 'hands' ? d.hands : d.pot,
              label: d.day.slice(5).replace('-', '/'),
              showLabel: i % 5 === 4 || i === 0,
              accent: i === daily.length - 1,
              tip: () => (
                <Tip
                  title={d.day}
                  rows={[
                    { label: '핸드', value: fmt(d.hands) },
                    { label: '팟 합계', value: fmt(d.pot) },
                    {
                      label: '평균 팟',
                      value: d.hands ? fmt(Math.round(d.pot / d.hands)) : '–',
                    },
                  ]}
                />
              ),
            }))}
          />
        )}
      </Panel>
      <Panel title="시간대별 활동 (KST)" sub={totalHourly ? `가장 활발한 시간 ${peak.hour}시 · ${fmt(peak.hands)}핸드` : undefined}>
        {totalHourly === 0 ? (
          <Empty />
        ) : (
          <Columns
            data={hourly.map((h) => ({
              key: String(h.hour),
              value: h.hands,
              label: String(h.hour),
              showLabel: h.hour % 6 === 0,
              tip: () => (
                <Tip
                  title={`${h.hour}시 ~ ${h.hour + 1}시`}
                  rows={[
                    { label: '핸드', value: fmt(h.hands) },
                    { label: '비중', value: pct(h.hands, totalHourly) },
                  ]}
                />
              ),
            }))}
          />
        )}
      </Panel>
    </div>
  );
}

/* ------------------------------------------------------------------ 7. leaderboard */
type P = Stats['players'][number];
type ColKey =
  | 'username'
  | 'points'
  | 'hands'
  | 'net'
  | 'winRate'
  | 'vpip'
  | 'pfr'
  | 'flop'
  | 'wtsd'
  | 'sdWin'
  | 'biggestWin'
  | 'biggestLoss'
  | 'tourneys'
  | 'tourneyWins'
  | 'itm'
  | 'prizes';
const COLS: {
  k: ColKey;
  label: string;
  title?: string;
  get: (p: P) => number | string;
  show: (p: P) => ReactNode;
  cls?: (p: P) => string;
}[] = [
  {
    k: 'username',
    label: '유저',
    get: (p) => p.username.toLowerCase(),
    show: (p) => <b>{p.username}</b>,
  },
  {
    k: 'points',
    label: '포인트',
    get: (p) => p.points,
    show: (p) => fmt(p.points),
  },
  { k: 'hands', label: '핸드', get: (p) => p.hands, show: (p) => fmt(p.hands) },
  {
    k: 'net',
    label: '캐시 손익',
    title: '캐시 게임 손익(포인트) · 토너먼트 칩 제외',
    get: (p) => p.net,
    show: (p) => signed(p.net),
    cls: (p) => pnCls(p.net),
  },
  {
    k: 'winRate',
    label: '승률',
    title: '이익을 낸 핸드 ÷ 참여 핸드',
    get: (p) => safeDiv(p.wins, p.hands),
    show: (p) => pct(p.wins, p.hands),
  },
  {
    k: 'vpip',
    label: 'VPIP',
    title: '프리플랍 자발적 참여율',
    get: (p) => safeDiv(p.vpip, p.hands),
    show: (p) => pct(p.vpip, p.hands),
  },
  {
    k: 'pfr',
    label: 'PFR',
    title: '프리플랍 레이즈율',
    get: (p) => safeDiv(p.pfr, p.hands),
    show: (p) => pct(p.pfr, p.hands),
  },
  {
    k: 'flop',
    label: '플랍 진행',
    title: '플랍을 본 비율',
    get: (p) => safeDiv(p.sawFlop, p.hands),
    show: (p) => pct(p.sawFlop, p.hands),
  },
  {
    k: 'wtsd',
    label: '쇼다운',
    title: '플랍을 본 핸드 중 쇼다운까지 간 비율 (WTSD)',
    get: (p) => safeDiv(p.showdowns, p.sawFlop),
    show: (p) => pct(p.showdowns, p.sawFlop),
  },
  {
    k: 'sdWin',
    label: '쇼다운 승률',
    title: '쇼다운에서 이긴 비율 (W$SD)',
    get: (p) => safeDiv(p.sdWins, p.showdowns),
    show: (p) => pct(p.sdWins, p.showdowns),
  },
  {
    k: 'biggestWin',
    label: '최대 승(캐시)',
    title: '캐시 게임 한 핸드 최대 이익(포인트)',
    get: (p) => p.biggestWin,
    show: (p) => (p.biggestWin > 0 ? '+' + fmt(p.biggestWin) : '–'),
    cls: (p) => (p.biggestWin > 0 ? 'pos' : ''),
  },
  {
    k: 'biggestLoss',
    label: '최대 패(캐시)',
    title: '캐시 게임 한 핸드 최대 손실(포인트)',
    get: (p) => -Math.abs(p.biggestLoss),
    show: (p) => (p.biggestLoss ? '-' + fmt(Math.abs(p.biggestLoss)) : '–'),
    cls: (p) => (p.biggestLoss ? 'neg' : ''),
  },
  {
    k: 'tourneys',
    label: '토너',
    get: (p) => p.tourneys,
    show: (p) => fmt(p.tourneys),
  },
  {
    k: 'tourneyWins',
    label: '우승',
    get: (p) => p.tourneyWins,
    show: (p) => fmt(p.tourneyWins),
  },
  { k: 'itm', label: '입상', get: (p) => p.itm, show: (p) => fmt(p.itm) },
  {
    k: 'prizes',
    label: '상금',
    get: (p) => p.prizes,
    show: (p) => fmt(p.prizes),
  },
];

function Leaderboard({ s }: { s: Stats }) {
  const [sort, setSort] = useState<{ k: ColKey; dir: 1 | -1 }>({
    k: 'net',
    dir: -1,
  });
  const col = COLS.find((c) => c.k === sort.k)!;
  const rows = [...s.players].sort((a, b) => {
    const x = col.get(a);
    const y = col.get(b);
    return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
  });
  const click = (k: ColKey) => setSort((cur) => (cur.k === k ? { k, dir: cur.dir === 1 ? -1 : 1 } : { k, dir: k === 'username' ? 1 : -1 }));
  return (
    <Panel title="플레이어 리더보드" sub="열 제목을 눌러 정렬 · 비율 위에 마우스를 올리면 정의가 보입니다 · 손익·최대 승/패는 캐시 게임 포인트 기준(토너먼트 칩 제외)">
      {!rows.length ? (
        <Empty text="플레이어 기록이 없습니다" />
      ) : (
        <div className="table-scroll">
          <table className="dtable compact lb">
            <thead>
              <tr>
                <th className="r idx">#</th>
                {COLS.map((c) => (
                  <th
                    key={c.k}
                    className={`${c.k === 'username' ? 'sticky' : 'r'} sortable ${sort.k === c.k ? 'on' : ''}`}
                    title={c.title}
                    aria-sort={sort.k === c.k ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
                  >
                    <button onClick={() => click(c.k)}>
                      {c.label}
                      <i>{sort.k === c.k ? (sort.dir === 1 ? '▲' : '▼') : ''}</i>
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((p, i) => (
                <tr key={p.userId}>
                  <td className="r num muted">{i + 1}</td>
                  {COLS.map((c) => (
                    <td key={c.k} className={`${c.k === 'username' ? 'sticky' : 'r num'} ${c.cls?.(p) ?? ''}`}>
                      {c.show(p)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

/* ------------------------------------------------------------------ 8. pots & tables */
function BiggestPots({ s }: { s: Stats }) {
  return (
    <Panel title="최대 팟 TOP 10">
      {!s.biggestPots.length ? (
        <Empty />
      ) : (
        <div className="table-scroll">
          <table className="dtable compact">
            <thead>
              <tr>
                <th className="r idx">#</th>
                <th className="r">팟</th>
                <th>보드</th>
                <th>승자</th>
                <th>테이블</th>
                <th>시각</th>
              </tr>
            </thead>
            <tbody>
              {s.biggestPots.map((p, i) => (
                <tr key={p.handId}>
                  <td className="r num muted">{i + 1}</td>
                  <td className="r num">
                    <Link to={`/history/${p.handId}`} className="gold-link">
                      {fmt(p.pot)}
                    </Link>
                  </td>
                  <td>{p.board.length ? <MiniCards cards={p.board} /> : <span className="hint">보드 없음</span>}</td>
                  <td className="nowrap">{p.winners || '–'}</td>
                  <td className="nowrap">
                    {p.tableName} <span className="hint">#{p.handNo}</span>
                  </td>
                  <td className="nowrap hint">{timeAgo(p.endedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function TablesPanel({ s }: { s: Stats }) {
  const rows = [...s.tables].sort((a, b) => b.hands - a.hands);
  const statusBadge = (st: string) =>
    st === 'running' || st === 'playing' ? 'badge-live' : st === 'finished' || st === 'closed' || st === 'done' ? 'badge-done' : 'badge-wait';
  return (
    <Panel title="테이블별 요약" sub="핸드 수 순">
      {!rows.length ? (
        <Empty text="테이블이 없습니다" />
      ) : (
        <div className="table-scroll">
          <table className="dtable compact">
            <thead>
              <tr>
                <th>테이블</th>
                <th>모드</th>
                <th>호스트</th>
                <th>상태</th>
                <th className="r">핸드</th>
                <th className="r">총 팟</th>
                <th className="r">평균 팟</th>
                <th>생성</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id}>
                  <td className="nowrap">
                    <b>{t.name}</b>
                  </td>
                  <td>
                    <span className={`badge ${t.mode === 'tournament' ? 'badge-tour' : 'badge-cash'}`}>{t.mode === 'tournament' ? '토너' : '캐시'}</span>
                  </td>
                  <td className="nowrap">{t.hostName}</td>
                  <td>
                    <span className={`badge ${statusBadge(t.status)}`}>{STATUS_NAME[t.status] ?? t.status}</span>
                  </td>
                  <td className="r num">{fmt(t.hands)}</td>
                  <td className="r num">{fmt(t.totalPot)}</td>
                  <td className="r num">{t.hands ? fmt(Math.round(t.totalPot / t.hands)) : '–'}</td>
                  <td className="nowrap hint">{timeAgo(t.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
