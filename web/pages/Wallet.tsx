import { useEffect, useState } from 'react';
import { api, fmt, timeAgo } from '../api';
import { useAuth } from '../auth';

interface LedgerRow {
  delta: number;
  balance_after: number;
  reason: string | null;
  created_at: number;
}

interface TourneyRow {
  table_name: string;
  place: number;
  prize: number;
  entrants: number;
  created_at: number;
}

interface Stats {
  hands: number | null;
  net: number | null;
  wins: number | null;
  cashHands?: number | null;
  tourneyHands?: number | null;
}

const signed = (n: number) => (n > 0 ? '+' : n < 0 ? '-' : '') + fmt(Math.abs(n));
const tone = (n: number) => (n > 0 ? 'pos' : n < 0 ? 'neg' : '');

export default function Wallet() {
  const { me, refresh } = useAuth();
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [tourneys, setTourneys] = useState<TourneyRow[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState('');

  const [oldPw, setOldPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [pwErr, setPwErr] = useState('');
  const [pwOk, setPwOk] = useState('');
  const [pwBusy, setPwBusy] = useState(false);

  useEffect(() => {
    refresh();
    api<{ ledger: LedgerRow[]; tournaments: TourneyRow[] }>('/ledger')
      .then((d) => {
        setLedger(d.ledger ?? []);
        setTourneys(d.tournaments ?? []);
      })
      .catch((e: Error) => setLoadErr(e.message))
      .finally(() => setLoading(false));
    api<{ stats?: Stats }>('/history')
      .then((d) => d.stats && setStats(d.stats))
      .catch(() => {});
  }, [refresh]);

  const changePw = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwErr('');
    setPwOk('');
    if (!oldPw) return setPwErr('현재 비밀번호를 입력하세요');
    if (newPw.length < 4) return setPwErr('새 비밀번호는 4자 이상');
    if (newPw !== confirmPw) return setPwErr('새 비밀번호가 일치하지 않습니다');
    setPwBusy(true);
    try {
      await api('/password', { oldPassword: oldPw, newPassword: newPw });
      setPwOk('비밀번호가 변경되었습니다');
      setOldPw('');
      setNewPw('');
      setConfirmPw('');
    } catch (err) {
      setPwErr((err as Error).message);
    } finally {
      setPwBusy(false);
    }
  };

  // Tournament profit in points = prizes - entry fees (+ refunds). The ledger endpoint returns only the most
  // recent rows, so when it is truncated only count prizes inside the same time window.
  const LEDGER_LIMIT = 100;
  const since = ledger.length >= LEDGER_LIMIT ? Math.min(...ledger.map((l) => l.created_at)) : 0;
  const tourneyFees = ledger.reduce((sum, l) => {
    const r = l.reason ?? '';
    if (r.startsWith('토너먼트 참가비')) return sum - l.delta; // delta is negative
    if (r.startsWith('토너먼트 등록 취소') || r.startsWith('토너먼트 취소 환불')) return sum - l.delta; // refund (positive)
    return sum;
  }, 0);
  const totalPrize = tourneys.filter((t) => t.created_at >= since).reduce((s, t) => s + (t.prize || 0), 0);
  const tourneyNet = totalPrize - tourneyFees;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>내 지갑</h1>
          <p>포인트 잔액과 변동 내역, 토너먼트 성적을 확인하세요.</p>
        </div>
      </div>

      <div
        className="card-panel"
        style={{
          padding: '24px 24px 20px',
          marginBottom: 18,
          background: 'linear-gradient(135deg, rgba(246,196,83,0.14), rgba(246,196,83,0.02) 60%), var(--panel)',
        }}
      >
        <div style={{ color: 'var(--muted)', fontWeight: 700, fontSize: 13 }}>보유 포인트</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 8 }}>
          <span className="coin" style={{ width: 38, height: 38, fontSize: 18 }}>
            P
          </span>
          <span className="num" style={{ fontSize: 40, fontWeight: 900, letterSpacing: '-0.02em' }}>
            {me ? fmt(me.points) : '-'}
          </span>
        </div>
        <p className="hint" style={{ margin: '12px 0 0' }}>
          포인트는 관리자에게 요청하세요. 캐시 게임 바이인과 토너먼트 참가비로 사용됩니다.
        </p>
      </div>

      {stats && (
        <div className="stats-row">
          <div className="kpi">
            <small>플레이한 핸드</small>
            <b className="num">{fmt(stats.hands ?? 0)}</b>
            {stats.cashHands != null && (
              <span className="kpi-sub">
                캐시 {fmt(stats.cashHands)} · 토너먼트 {fmt(stats.tourneyHands ?? 0)}
              </span>
            )}
          </div>
          <div className="kpi">
            <small>승리 핸드</small>
            <b className="num">{fmt(stats.wins ?? 0)}</b>
          </div>
          <div className="kpi">
            <small>캐시 누적 손익 (P)</small>
            <b className={'num ' + tone(stats.net ?? 0)}>
              {signed(stats.net ?? 0)}
              <span className="unit"> P</span>
            </b>
            <span className="kpi-sub">캐시 게임 핸드 합계</span>
          </div>
          <div className="kpi">
            <small>토너먼트 수익 (P)</small>
            <b className={'num ' + tone(tourneyNet)}>
              {signed(tourneyNet)}
              <span className="unit"> P</span>
            </b>
            <span className="kpi-sub" title={since ? '포인트 내역 최근 100건 기간 기준' : undefined}>
              상금 {fmt(totalPrize)} − 참가비 {fmt(tourneyFees)}
              {since ? ' (최근)' : ''}
            </span>
          </div>
        </div>
      )}

      {loadErr && <div className="error-text" style={{ marginBottom: 12 }}>{loadErr}</div>}

      <h2 style={{ fontSize: 18, fontWeight: 800, margin: '8px 0 10px' }}>포인트 내역</h2>
      <div className="card-panel" style={{ overflowX: 'auto', marginBottom: 22 }}>
        {loading ? (
          <div className="empty" style={{ border: 0 }}>
            불러오는 중...
          </div>
        ) : ledger.length === 0 ? (
          <div className="empty" style={{ border: 0 }}>
            <b>아직 포인트 내역이 없습니다</b>관리자에게 포인트를 요청해 게임을 시작하세요.
          </div>
        ) : (
          <table className="dtable">
            <thead>
              <tr>
                <th>시간</th>
                <th>사유</th>
                <th>변동</th>
                <th className="hide-m">잔액</th>
              </tr>
            </thead>
            <tbody>
              {ledger.map((l, i) => (
                <tr key={i}>
                  <td className="num" style={{ color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                    {timeAgo(l.created_at)}
                  </td>
                  <td style={{ color: 'var(--text-2)' }}>{l.reason || '-'}</td>
                  <td className={'num ' + (l.delta >= 0 ? 'pos' : 'neg')} style={{ fontWeight: 800, whiteSpace: 'nowrap' }}>
                    {signed(l.delta)}
                  </td>
                  <td className="num hide-m">{fmt(l.balance_after)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <h2 style={{ fontSize: 18, fontWeight: 800, margin: '8px 0 10px' }}>토너먼트 결과</h2>
      <div className="card-panel" style={{ overflowX: 'auto', marginBottom: 22 }}>
        {loading ? (
          <div className="empty" style={{ border: 0 }}>
            불러오는 중...
          </div>
        ) : tourneys.length === 0 ? (
          <div className="empty" style={{ border: 0 }}>
            <b>참가한 토너먼트가 없습니다</b>로비에서 토너먼트에 참가해 보세요.
          </div>
        ) : (
          <table className="dtable">
            <thead>
              <tr>
                <th>테이블</th>
                <th>순위</th>
                <th>상금</th>
                <th className="hide-m">일시</th>
              </tr>
            </thead>
            <tbody>
              {tourneys.map((t, i) => (
                <tr key={i}>
                  <td>
                    <span className="badge badge-tour" style={{ marginRight: 6 }}>
                      토너
                    </span>
                    <b>{t.table_name}</b>
                  </td>
                  <td className="num">
                    <b style={t.place === 1 ? { color: 'var(--gold)' } : undefined}>{t.place}위</b>
                    <span style={{ color: 'var(--muted)' }}> / {t.entrants}명</span>
                  </td>
                  <td className={'num ' + (t.prize > 0 ? 'pos' : '')} style={{ fontWeight: 800 }}>
                    {t.prize > 0 ? '+' + fmt(t.prize) : '-'}
                  </td>
                  <td className="num hide-m" style={{ color: 'var(--muted)' }}>
                    {timeAgo(t.created_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <h2 style={{ fontSize: 18, fontWeight: 800, margin: '8px 0 10px' }}>비밀번호 변경</h2>
      <form className="card-panel" style={{ padding: 20, maxWidth: 520, display: 'flex', flexDirection: 'column', gap: 12 }} onSubmit={changePw}>
        <label className="field">
          <span>현재 비밀번호</span>
          <input className="input" type="password" autoComplete="current-password" value={oldPw} onChange={(e) => setOldPw(e.target.value)} />
        </label>
        <div className="grid2">
          <label className="field">
            <span>새 비밀번호</span>
            <input className="input" type="password" autoComplete="new-password" value={newPw} onChange={(e) => setNewPw(e.target.value)} />
          </label>
          <label className="field">
            <span>새 비밀번호 확인</span>
            <input className="input" type="password" autoComplete="new-password" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} />
          </label>
        </div>
        {pwOk ? (
          <div className="pos" style={{ fontSize: 13, fontWeight: 700, minHeight: 18 }}>
            {pwOk}
          </div>
        ) : (
          <div className="error-text">{pwErr}</div>
        )}
        <div>
          <button className="btn btn-primary" type="submit" disabled={pwBusy}>
            {pwBusy ? '변경 중...' : '비밀번호 변경'}
          </button>
        </div>
      </form>
    </div>
  );
}
