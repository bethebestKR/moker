import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { DEFAULT_LEVELS, type BlindLevel, type Mode, type TableConfig } from '../../src/shared/types';
import { api, fmt, fmtShort } from '../api';
import { useAuth } from '../auth';
import { PCard } from '../components/Card';
import InstallBanner from '../components/InstallBanner';

interface TableRow {
  id: string;
  name: string;
  mode: Mode;
  host_name: string;
  config: TableConfig;
  status: string;
  players: number;
}

const STATUS: Record<string, [string, string]> = {
  running: ['진행 중', 'badge-live'],
  waiting: ['대기 중', 'badge-wait'],
  finished: ['종료', 'badge-done'],
};

export default function Lobby() {
  const { me } = useAuth();
  const nav = useNavigate();
  const [tab, setTab] = useState<Mode>('cash');
  const [tables, setTables] = useState<TableRow[] | null>(null);
  const [creating, setCreating] = useState(false);

  const load = () => api<{ tables: TableRow[] }>('/tables').then((r) => setTables(r.tables)).catch(() => setTables([]));
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);

  const list = (tables ?? []).filter((t) => t.mode === tab);

  return (
    <main className="page">
      <section className="hero">
        <h2>안녕하세요, {me?.username}님 👋</h2>
        <p>테이블을 만들고 친구들을 초대하세요. 블라인드·시간·바이인은 방장이 자유롭게 정합니다.</p>
        <div className="hero-cards">
          <PCard card="Ah" w={64} />
          <PCard card="Ad" w={64} />
        </div>
      </section>

      <InstallBanner />

      <div className="dealer-promo" onClick={() => nav('/dealer')}>
        <span className="ic">🃏</span>
        <div>
          <b>오프라인 딜러 모드</b>
          <span>모여서 칩은 직접, 셔플·딜링·카드 공개는 폰으로</span>
        </div>
        <span className="go">›</span>
      </div>

      <div className="lobby-tools">
        <div className="seg">
          <button className={tab === 'cash' ? 'on' : ''} onClick={() => setTab('cash')}>캐시 게임</button>
          <button className={tab === 'tournament' ? 'on' : ''} onClick={() => setTab('tournament')}>토너먼트</button>
        </div>
        <div className="spacer" />
        <button className="btn btn-primary" onClick={() => setCreating(true)}>＋ 테이블 만들기</button>
      </div>

      {tables === null ? null : list.length === 0 ? (
        <div className="empty">
          <b>열린 {tab === 'cash' ? '캐시 게임' : '토너먼트'}이 없습니다</b>
          첫 테이블을 만들어 보세요
        </div>
      ) : (
        <div className="table-list">
          {list.map((t) => {
            const c = t.config;
            const live = t.status === 'running' && (t.mode === 'tournament' || t.players >= 2);
            const [label, cls] = live ? STATUS.running : t.status === 'finished' ? STATUS.finished : STATUS.waiting;
            return (
              <div key={t.id} className="tcard" onClick={() => nav(`/table/${t.id}`)}>
                <div className="tcard-top">
                  <span className={`badge ${t.mode === 'cash' ? 'badge-cash' : 'badge-tour'}`}>{t.mode === 'cash' ? 'CASH' : 'TOURNEY'}</span>
                  <span className="tcard-name">{t.name}</span>
                  <span className={`badge ${cls}`}><span className="dot" />{label}</span>
                </div>
                <div className="tcard-stats">
                  {t.mode === 'cash' ? (
                    <>
                      <div className="stat"><small>블라인드</small><b className="num">{fmtShort(c.sb)}/{fmtShort(c.bb)}</b></div>
                      <div className="stat"><small>바이인</small><b className="num">{fmtShort(c.minBuyIn)}~{fmtShort(c.maxBuyIn)}</b></div>
                    </>
                  ) : (
                    <>
                      <div className="stat"><small>참가비</small><b className="num">{fmt(c.buyIn)}</b></div>
                      <div className="stat"><small>시작 스택</small><b className="num">{fmtShort(c.startingStack)}</b></div>
                    </>
                  )}
                  <div className="stat"><small>액션 시간</small><b className="num">{c.actionTime}초</b></div>
                </div>
                <div className="tcard-foot">
                  <span>방장 {t.host_name}{t.mode === 'tournament' && ` · ${c.blindMode === 'manual' ? '수동 블라인드' : `${c.levelMinutes}분 레벨`}`}</span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="seat-dots">
                      {Array.from({ length: c.maxSeats }, (_, i) => <i key={i} className={i < t.players ? 'on' : ''} />)}
                    </span>
                    <span className="num">{t.players}/{c.maxSeats}</span>
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {creating && <CreateTable mode={tab} onClose={() => setCreating(false)} onCreated={(id) => nav(`/table/${id}`)} />}
    </main>
  );
}

function NumField({ label, value, onChange, suffix, min = 0 }: { label: string; value: number; onChange: (n: number) => void; suffix?: string; min?: number }) {
  return (
    <label className="field">
      <span>{label}{suffix ? ` (${suffix})` : ''}</span>
      <input className="input num" type="number" inputMode="numeric" min={min} value={Number.isFinite(value) ? value : ''} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function CreateTable({ mode: initialMode, onClose, onCreated }: { mode: Mode; onClose: () => void; onCreated: (id: string) => void }) {
  const { me } = useAuth();
  const [mode, setMode] = useState<Mode>(initialMode);
  const defaultName = (m: Mode) => `${me?.username}의 ${m === 'cash' ? '캐시 게임' : '토너먼트'}`;
  const [name, setName] = useState(defaultName(initialMode));
  const [nameEdited, setNameEdited] = useState(false);
  const switchMode = (m: Mode) => {
    setMode(m);
    if (!nameEdited) setName(defaultName(m));
  };
  const [maxSeats, setMaxSeats] = useState(6);
  const [actionTime, setActionTime] = useState(20);
  const [timeBank, setTimeBank] = useState(30);
  const [sb, setSb] = useState(10);
  const [bb, setBb] = useState(20);
  const [minBuyIn, setMinBuyIn] = useState(800);
  const [maxBuyIn, setMaxBuyIn] = useState(2000);
  const [buyIn, setBuyIn] = useState(1000);
  const [startingStack, setStartingStack] = useState(5000);
  const [blindMode, setBlindMode] = useState<'manual' | 'timer'>('manual');
  const [levelMinutes, setLevelMinutes] = useState(10);
  const [levels, setLevels] = useState<BlindLevel[]>(DEFAULT_LEVELS.slice(0, 10));
  const [payouts, setPayouts] = useState('65, 35');
  const [showLevels, setShowLevels] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const setLevel = (i: number, k: keyof BlindLevel, v: number) => setLevels((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));

  async function create() {
    setError('');
    setBusy(true);
    try {
      const cfg: Partial<TableConfig> = {
        name, mode, maxSeats, actionTime, timeBank, sb, bb, minBuyIn, maxBuyIn,
        buyIn, startingStack, blindMode, levelMinutes, levels,
        payouts: payouts.split(/[,\s]+/).filter(Boolean).map(Number),
      };
      const r = await api<{ id: string }>('/tables', cfg);
      onCreated(r.id);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>테이블 만들기</h3>
          <button className="btn btn-ghost icon-btn" onClick={onClose} aria-label="닫기">✕</button>
        </div>
        <div className="modal-body">
          <div className="seg">
            <button className={mode === 'cash' ? 'on' : ''} onClick={() => switchMode('cash')}>캐시 게임</button>
            <button className={mode === 'tournament' ? 'on' : ''} onClick={() => switchMode('tournament')}>토너먼트</button>
          </div>
          <label className="field">
            <span>테이블 이름</span>
            <input className="input" value={name} maxLength={30} onChange={(e) => { setName(e.target.value); setNameEdited(true); }} />
          </label>
          <div className="grid3">
            <label className="field">
              <span>최대 인원</span>
              <select className="input" value={maxSeats} onChange={(e) => setMaxSeats(Number(e.target.value))}>
                {[2, 3, 4, 5, 6, 7, 8, 9].map((n) => <option key={n} value={n}>{n}명</option>)}
              </select>
            </label>
            <NumField label="액션 시간" suffix="초" value={actionTime} onChange={setActionTime} min={5} />
            <NumField label="타임뱅크" suffix="초" value={timeBank} onChange={setTimeBank} />
          </div>

          {mode === 'cash' ? (
            <>
              <div className="section-title">블라인드 & 바이인</div>
              <div className="grid2">
                <NumField label="스몰 블라인드" value={sb} onChange={(v) => { setSb(v); setBb(v * 2); setMinBuyIn(v * 80); setMaxBuyIn(v * 200); }} min={1} />
                <NumField label="빅 블라인드" value={bb} onChange={setBb} min={1} />
                <NumField label="최소 바이인" value={minBuyIn} onChange={setMinBuyIn} />
                <NumField label="최대 바이인" value={maxBuyIn} onChange={setMaxBuyIn} />
              </div>
              <p className="hint" style={{ margin: 0 }}>게임 중에도 방장 메뉴에서 블라인드 업/다운, 직접 지정, 바이인 범위 변경이 가능합니다.</p>
            </>
          ) : (
            <>
              <div className="section-title">참가비 & 스택</div>
              <div className="grid2">
                <NumField label="참가비" suffix="포인트" value={buyIn} onChange={setBuyIn} />
                <NumField label="시작 스택" value={startingStack} onChange={setStartingStack} />
              </div>
              <div className="section-title">블라인드 업</div>
              <div className="seg">
                <button className={blindMode === 'manual' ? 'on' : ''} onClick={() => setBlindMode('manual')}>방장이 수동으로</button>
                <button className={blindMode === 'timer' ? 'on' : ''} onClick={() => setBlindMode('timer')}>시간마다 자동</button>
              </div>
              {blindMode === 'timer' && <NumField label="레벨 시간" suffix="분" value={levelMinutes} onChange={setLevelMinutes} min={1} />}
              <p className="hint" style={{ margin: 0 }}>
                {blindMode === 'manual' ? '방장 메뉴의 ▲ 버튼을 누를 때 다음 레벨로 올라갑니다.' : '자동 모드에서도 방장이 언제든 수동으로 올리거나 내릴 수 있습니다.'}
              </p>
              <button className="btn btn-sm" onClick={() => setShowLevels((v) => !v)}>
                블라인드 구조 {showLevels ? '접기' : `편집 (${levels.length}레벨)`}
              </button>
              {showLevels && (
                <table className="levels-table">
                  <thead><tr><th>Lv</th><th>SB</th><th>BB</th><th>앤티</th><th /></tr></thead>
                  <tbody>
                    {levels.map((l, i) => (
                      <tr key={i}>
                        <td style={{ color: 'var(--muted)', fontWeight: 800 }}>{i + 1}</td>
                        <td><input className="input num" type="number" value={l.sb} onChange={(e) => setLevel(i, 'sb', Number(e.target.value))} /></td>
                        <td><input className="input num" type="number" value={l.bb} onChange={(e) => setLevel(i, 'bb', Number(e.target.value))} /></td>
                        <td><input className="input num" type="number" value={l.ante} onChange={(e) => setLevel(i, 'ante', Number(e.target.value))} /></td>
                        <td><button className="btn btn-sm btn-ghost" onClick={() => setLevels((ls) => ls.filter((_, j) => j !== i))} disabled={levels.length <= 1}>✕</button></td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr><td colSpan={5}>
                      <button className="btn btn-sm btn-block" onClick={() => setLevels((ls) => {
                        const l = ls[ls.length - 1];
                        return [...ls, { sb: l.sb * 2, bb: l.bb * 2, ante: l.ante * 2 }];
                      })}>＋ 레벨 추가</button>
                    </td></tr>
                  </tfoot>
                </table>
              )}
              <label className="field">
                <span>상금 분배 (%, 쉼표로 구분 · 합계 100)</span>
                <input className="input" value={payouts} onChange={(e) => setPayouts(e.target.value)} placeholder="65, 35" />
              </label>
            </>
          )}
          <div className="error-text">{error}</div>
        </div>
        <div className="modal-foot sticky">
          <button className="btn" onClick={onClose}>취소</button>
          <button className="btn btn-primary" disabled={busy} onClick={create}>만들기</button>
        </div>
      </div>
    </div>
  );
}
