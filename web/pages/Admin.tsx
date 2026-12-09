import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmt, timeAgo } from '../api';
import { useAuth } from '../auth';

interface AdminUser {
  id: string;
  username: string;
  is_admin: number | boolean;
  points: number;
  created_at: number;
}

interface LedgerRow {
  delta: number;
  balance_after: number;
  reason: string | null;
  created_at: number;
  username: string;
}

type Tab = 'users' | 'ledger';
type Flash = { kind: 'ok' | 'err'; text: string } | null;

const fmtDate = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
};

const signed = (n: number) => (n > 0 ? '+' : n < 0 ? '-' : '') + fmt(Math.abs(n));

export default function Admin() {
  const { me, refresh } = useAuth();
  const [tab, setTab] = useState<Tab>('users');
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [reason, setReason] = useState('');
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [flash, setFlash] = useState<Flash>(null);
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [newPw, setNewPw] = useState('');
  const [resetErr, setResetErr] = useState('');
  const [openRow, setOpenRow] = useState<string | null>(null);

  const show = useCallback((kind: 'ok' | 'err', text: string) => setFlash({ kind, text }), []);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 3500);
    return () => clearTimeout(t);
  }, [flash]);

  const loadUsers = useCallback(async () => {
    try {
      const { users } = await api<{ users: AdminUser[] }>('/admin/users');
      setUsers(users);
    } catch (e) {
      show('err', (e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [show]);

  const loadLedger = useCallback(async () => {
    setLedgerLoading(true);
    try {
      const { ledger } = await api<{ ledger: LedgerRow[] }>('/admin/ledger');
      setLedger(ledger);
    } catch (e) {
      show('err', (e as Error).message);
    } finally {
      setLedgerLoading(false);
    }
  }, [show]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  useEffect(() => {
    if (tab === 'ledger') loadLedger();
  }, [tab, loadLedger]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? users.filter((u) => u.username.toLowerCase().includes(q)) : users;
  }, [users, query]);

  const totalPoints = useMemo(() => users.reduce((s, u) => s + (u.points || 0), 0), [users]);
  const adminCount = useMemo(() => users.filter((u) => !!u.is_admin).length, [users]);

  const changePoints = async (u: AdminUser, delta: number) => {
    if (!Number.isFinite(delta) || delta === 0 || !Number.isInteger(delta)) {
      show('err', '금액을 확인하세요');
      return;
    }
    setBusy(u.id);
    try {
      const { points } = await api<{ points: number }>('/admin/points', { userId: u.id, delta, reason: reason.trim() });
      setUsers((list) => list.map((x) => (x.id === u.id ? { ...x, points } : x)));
      setAmounts((a) => ({ ...a, [u.id]: '' }));
      show('ok', `${u.username}님 ${delta > 0 ? '지급' : '차감'} ${fmt(Math.abs(delta))}P 완료 (잔액 ${fmt(points)}P)`);
      if (me && u.id === me.id) await refresh();
    } catch (e) {
      show('err', `${u.username}: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const applyAmount = (u: AdminUser, sign: 1 | -1) => {
    const raw = (amounts[u.id] ?? '').replace(/,/g, '').trim();
    const n = Math.trunc(Number(raw));
    if (!raw || !Number.isFinite(n) || n <= 0) {
      show('err', '금액을 입력하세요');
      return;
    }
    changePoints(u, sign * n);
  };

  const toggleRole = async (u: AdminUser) => {
    const next = !u.is_admin;
    if (!confirm(`${u.username}님을 관리자${next ? '로 지정' : '에서 해제'}할까요?`)) return;
    setBusy(u.id);
    try {
      await api('/admin/role', { userId: u.id, isAdmin: next });
      setUsers((list) => list.map((x) => (x.id === u.id ? { ...x, is_admin: next ? 1 : 0 } : x)));
      show('ok', `${u.username}님 관리자 ${next ? '지정' : '해제'} 완료`);
    } catch (e) {
      show('err', (e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const openReset = (u: AdminUser) => {
    setResetTarget(u);
    setNewPw('');
    setResetErr('');
  };

  const submitReset = async () => {
    if (!resetTarget) return;
    if (newPw.length < 4) {
      setResetErr('비밀번호는 4자 이상');
      return;
    }
    setBusy(resetTarget.id);
    try {
      await api('/admin/reset-password', { userId: resetTarget.id, password: newPw });
      show('ok', `${resetTarget.username}님 비밀번호 초기화 완료`);
      setResetTarget(null);
    } catch (e) {
      setResetErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (me && !me.isAdmin) {
    return (
      <div className="page">
        <div className="empty">
          <b>접근 권한이 없습니다</b>관리자만 볼 수 있는 페이지입니다.
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>관리자</h1>
          <p>유저 포인트 지급/차감과 계정을 관리합니다.</p>
        </div>
        <Link to="/admin/stats" className="btn btn-sm">📊 통계 대시보드</Link>
        <Link to="/admin/charts" className="btn btn-sm">🎯 프리플랍 차트</Link>
      </div>

      <div className="stats-row">
        <div className="kpi">
          <small>총 유저 수</small>
          <b className="num">{fmt(users.length)}</b>
        </div>
        <div className="kpi">
          <small>총 발행 포인트</small>
          <b className="num">{fmt(totalPoints)}</b>
        </div>
        <div className="kpi">
          <small>관리자 수</small>
          <b className="num">{fmt(adminCount)}</b>
        </div>
      </div>

      <div className="tabs">
        <div className="seg adm-seg">
          <button className={tab === 'users' ? 'on' : ''} onClick={() => setTab('users')}>
            유저 관리
          </button>
          <button className={tab === 'ledger' ? 'on' : ''} onClick={() => setTab('ledger')}>
            포인트 내역
          </button>
        </div>
      </div>

      {flash && (
        <div
          className="card-panel"
          role="status"
          style={{
            padding: '10px 14px',
            marginBottom: 12,
            fontWeight: 700,
            fontSize: 14,
            color: flash.kind === 'ok' ? '#3ee08f' : '#ff6b6e',
            borderColor: flash.kind === 'ok' ? 'rgba(62,224,143,0.35)' : 'rgba(255,107,110,0.35)',
          }}
        >
          {flash.text}
        </div>
      )}

      {tab === 'users' ? (
        <>
          <div className="row-actions" style={{ marginBottom: 12 }}>
            <input
              className="input input-sm"
              style={{ width: 200 }}
              placeholder="유저 검색"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <input
              className="input input-sm"
              style={{ flex: 1, minWidth: 180, width: 'auto' }}
              placeholder="지급/차감 사유 (선택)"
              maxLength={50}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>

          <div className="card-panel" style={{ overflowX: 'auto' }}>
            {loading ? (
              <div className="empty" style={{ border: 0 }}>
                불러오는 중...
              </div>
            ) : filtered.length === 0 ? (
              <div className="empty" style={{ border: 0 }}>
                <b>유저가 없습니다</b>
                {query ? '검색어를 바꿔보세요.' : ''}
              </div>
            ) : (
              <table className="dtable">
                <thead>
                  <tr>
                    <th>유저</th>
                    <th>포인트</th>
                    <th className="hide-m">가입일</th>
                    <th className="adm-act">포인트 조정</th>
                    <th className="adm-act">계정</th>
                    <th className="adm-toggle-cell" aria-label="관리" />
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((u) => {
                    const isMe = me?.id === u.id;
                    const rowBusy = busy === u.id;
                    const open = openRow === u.id;
                    const pointsCtl = (
                          <div className="row-actions">
                            <input
                              className="input input-sm num"
                              inputMode="numeric"
                              placeholder="금액"
                              value={amounts[u.id] ?? ''}
                              onChange={(e) => setAmounts((a) => ({ ...a, [u.id]: e.target.value.replace(/[^\d,]/g, '') }))}
                              onKeyDown={(e) => e.key === 'Enter' && applyAmount(u, 1)}
                            />
                            <button className="btn btn-sm btn-green" disabled={rowBusy} onClick={() => applyAmount(u, 1)}>
                              지급
                            </button>
                            <button className="btn btn-sm" disabled={rowBusy} onClick={() => applyAmount(u, -1)}>
                              차감
                            </button>
                            <button className="btn btn-sm btn-ghost" disabled={rowBusy} onClick={() => changePoints(u, 1000)}>
                              +1,000
                            </button>
                            <button className="btn btn-sm btn-ghost" disabled={rowBusy} onClick={() => changePoints(u, 10000)}>
                              +10,000
                            </button>
                          </div>
                    );
                    const accountCtl = (
                          <div className="row-actions">
                            <button className="btn btn-sm btn-ghost" disabled={rowBusy} onClick={() => openReset(u)}>
                              비밀번호 초기화
                            </button>
                            {!isMe && (
                              <button className="btn btn-sm btn-ghost" disabled={rowBusy} onClick={() => toggleRole(u)}>
                                {u.is_admin ? '관리자 해제' : '관리자 지정'}
                              </button>
                            )}
                          </div>
                    );
                    return (
                      <Fragment key={u.id}>
                      <tr className={open ? 'adm-open' : ''}>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <b>{u.username}</b>
                            {!!u.is_admin && <span className="badge badge-tour">관리자</span>}
                            {isMe && <span className="badge badge-wait">나</span>}
                          </div>
                        </td>
                        <td className="num" style={{ fontWeight: 800 }}>
                          {fmt(u.points)}
                        </td>
                        <td className="hide-m" style={{ color: 'var(--muted)' }}>
                          {fmtDate(u.created_at)}
                        </td>
                        <td className="adm-act">{pointsCtl}</td>
                        <td className="adm-act">{accountCtl}</td>
                        <td className="adm-toggle-cell">
                          <button className={`btn btn-sm ${open ? 'btn-primary' : 'btn-ghost'}`} aria-expanded={open} onClick={() => setOpenRow(open ? null : u.id)}>
                            관리 {open ? '▴' : '▾'}
                          </button>
                        </td>
                      </tr>
                      {open && (
                        <tr className="adm-expand">
                          <td colSpan={4}>
                            <div className="adm-expand-body">
                              <small>포인트 조정</small>
                              {pointsCtl}
                              <small>계정</small>
                              {accountCtl}
                            </div>
                          </td>
                        </tr>
                      )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </>
      ) : (
        <div className="card-panel" style={{ overflowX: 'auto' }}>
          {ledgerLoading && ledger.length === 0 ? (
            <div className="empty" style={{ border: 0 }}>
              불러오는 중...
            </div>
          ) : ledger.length === 0 ? (
            <div className="empty" style={{ border: 0 }}>
              <b>포인트 내역이 없습니다</b>
            </div>
          ) : (
            <table className="dtable">
              <thead>
                <tr>
                  <th>시간</th>
                  <th>유저</th>
                  <th>변동</th>
                  <th className="hide-m">잔액</th>
                  <th>사유</th>
                </tr>
              </thead>
              <tbody>
                {ledger.map((l, i) => (
                  <tr key={i}>
                    <td className="num" style={{ color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                      {timeAgo(l.created_at)}
                    </td>
                    <td>
                      <b>{l.username}</b>
                    </td>
                    <td className={'num ' + (l.delta >= 0 ? 'pos' : 'neg')} style={{ fontWeight: 800, whiteSpace: 'nowrap' }}>
                      {signed(l.delta)}
                    </td>
                    <td className="num hide-m">{fmt(l.balance_after)}</td>
                    <td style={{ color: 'var(--text-2)' }}>{l.reason || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {resetTarget && (
        <div className="modal-back" onClick={() => setResetTarget(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>비밀번호 초기화</h3>
              <button className="btn btn-sm btn-ghost" onClick={() => setResetTarget(null)}>
                닫기
              </button>
            </div>
            <div className="modal-body">
              <p className="hint" style={{ margin: 0 }}>
                <b>{resetTarget.username}</b>님의 비밀번호를 새로 설정합니다. 기존 로그인 세션은 모두 종료됩니다.
              </p>
              <label className="field">
                <span>새 비밀번호</span>
                <input
                  className="input"
                  type="text"
                  autoFocus
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && submitReset()}
                  placeholder="4자 이상"
                />
              </label>
              <div className="error-text">{resetErr}</div>
            </div>
            <div className="modal-foot">
              <button className="btn btn-ghost" onClick={() => setResetTarget(null)}>
                취소
              </button>
              <button className="btn btn-primary" disabled={busy === resetTarget.id} onClick={submitReset}>
                초기화
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
