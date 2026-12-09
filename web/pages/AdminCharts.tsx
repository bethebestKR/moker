import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { positionNames } from '../../src/shared/pushfold';
import {
  GAME_LABEL, PF_ACTION_LABEL, PF_SCENARIO_INFO, chartTitle, parseRange, rangeText, toPercent, validateChart,
  type PfAction, type PfChart, type PfGame, type PfScenario,
} from '../../src/shared/preflop';
import { PfGrid, PfLegend, usePfCharts } from '../components/PfGrid';

interface ActRow {
  a: Exclude<PfAction, 'fold'>;
  size: string;
  text: string;
}
interface Form {
  game: PfGame;
  players: number;
  stack: string;
  ante: string;
  scenario: PfScenario;
  hero: string;
  villain: string;
  openSize: string;
  threeBetSize: string;
  source: string;
  solver: boolean;
  acts: ActRow[];
}

const defaultActs = (s: PfScenario): ActRow[] =>
  s === 'rfi'
    ? [{ a: 'raise', size: '2.5', text: '' }]
    : s === 'vsOpen'
      ? [{ a: '3bet', size: '8', text: '' }, { a: 'call', size: '', text: '' }]
      : [{ a: '4bet', size: '22', text: '' }, { a: 'call', size: '', text: '' }];

const EMPTY: Form = {
  game: 'cash', players: 6, stack: '100', ante: '0', scenario: 'vsOpen', hero: 'BTN', villain: 'CO', openSize: '2.5', threeBetSize: '8',
  source: '', solver: true, acts: defaultActs('vsOpen'),
};

function build(f: Form): { chart?: PfChart; error?: string } {
  try {
    const actions = f.acts
      .filter((r) => r.text.trim())
      .map((r) => ({ a: r.a, ...(r.size ? { size: Number(r.size) } : {}), f: toPercent(parseRange(r.text)) }));
    const chart: PfChart = {
      id: `${f.game}-${f.players}-${f.scenario}-${f.hero}${f.scenario === 'rfi' ? '' : '-' + f.villain}-${f.stack}${Number(f.ante) ? '-a' : ''}`.replace(/\+/g, 'p'),
      game: f.game, players: f.players, stack: Number(f.stack), ante: Number(f.ante), scenario: f.scenario, hero: f.hero,
      ...(f.scenario === 'rfi' ? {} : { villain: f.villain, openSize: Number(f.openSize) }),
      ...(f.scenario === 'vs3bet' ? { threeBetSize: Number(f.threeBetSize) } : {}),
      actions, source: f.source.trim(), solver: f.solver,
    };
    const e = validateChart(chart);
    return e ? { error: e, chart } : { chart };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

const fromChart = (c: PfChart): Form => ({
  game: c.game, players: c.players, stack: String(c.stack), ante: String(c.ante), scenario: c.scenario, hero: c.hero, villain: c.villain ?? '',
  openSize: String(c.openSize ?? ''), threeBetSize: String(c.threeBetSize ?? ''), source: c.source, solver: c.solver,
  acts: c.actions.map((a) => ({ a: a.a, size: a.size ? String(a.size) : '', text: rangeText(a.f) })),
});

export default function AdminCharts() {
  const { charts, reload } = usePfCharts();
  const [f, setF] = useState<Form>(EMPTY);
  const [msg, setMsg] = useState('');
  const [bulk, setBulk] = useState('');
  const [busy, setBusy] = useState(false);
  const built = useMemo(() => build(f), [f]);
  const names = positionNames(f.players);
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  const imported = (charts ?? []).filter((c) => !c.id.startsWith('ref-'));

  const save = async (list: PfChart[]) => {
    setBusy(true);
    setMsg('');
    try {
      for (let i = 0; i < list.length; i += 20) await api('/admin/charts', { charts: list.slice(i, i + 20) });
      setMsg(`✅ ${list.length}개 저장했습니다`);
      reload();
    } catch (e) {
      setMsg(`❌ ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const del = async (id: string) => {
    await api(`/admin/charts/${encodeURIComponent(id)}`, undefined, 'DELETE');
    reload();
  };
  const importBulk = () => {
    try {
      const arr = JSON.parse(bulk) as PfChart[];
      if (!Array.isArray(arr)) throw new Error('JSON 배열이어야 합니다');
      for (const c of arr) {
        const e = validateChart(c);
        if (e) throw new Error(`${c?.id ?? '?'}: ${e}`);
      }
      save(arr);
    } catch (e) {
      setMsg(`❌ ${(e as Error).message}`);
    }
  };
  const exportAll = () => setBulk(JSON.stringify(imported, null, 1));

  return (
    <div className="page admin-charts">
      <div className="page-head">
        <div>
          <h1>프리플랍 차트 관리</h1>
          <p className="muted">
            솔버(GTO Wizard·PioSolver 등)에서 내보낸 범위를 붙여 넣으면 공부 페이지의 차트와 문제에 바로 쓰입니다.
            본인이 이용 권한을 가진 데이터만 넣어 주세요. <Link to="/admin">← 관리자</Link>
          </p>
        </div>
      </div>

      <div className="ac-grid">
        <section className="card ac-form">
          <h3>차트 입력</h3>
          <div className="seg">
            {(['cash', 'mtt'] as const).map((g) => (
              <button key={g} className={f.game === g ? 'on' : ''} onClick={() => set({ game: g, ante: g === 'mtt' && f.ante === '0' ? '0.125' : g === 'cash' ? '0' : f.ante, stack: g === 'mtt' && f.stack === '100' ? '40' : g === 'cash' && f.stack === '40' ? '100' : f.stack })}>{GAME_LABEL[g]}</button>
            ))}
          </div>
          <div className="ac-row">
            <label className="field"><span>인원</span>
              <select className="input input-sm" value={f.players} onChange={(e) => {
                const p = Number(e.target.value); const n = positionNames(p);
                set({ players: p, hero: n.includes(f.hero) ? f.hero : n[n.length - 3] ?? n[0]!, villain: n.includes(f.villain) ? f.villain : n[0]! });
              }}>
                {[2, 3, 4, 5, 6, 7, 8, 9].map((n) => <option key={n} value={n}>{n === 2 ? '헤즈업' : `${n}명`}</option>)}
              </select>
            </label>
            <label className="field"><span>스택(BB)</span><input className="input input-sm" value={f.stack} onChange={(e) => set({ stack: e.target.value })} /></label>
            <label className="field"><span>앤티(BB)</span><input className="input input-sm" value={f.ante} onChange={(e) => set({ ante: e.target.value })} /></label>
          </div>
          <div className="seg">
            {(Object.keys(PF_SCENARIO_INFO) as PfScenario[]).map((s) => (
              <button key={s} className={f.scenario === s ? 'on' : ''} onClick={() => set({ scenario: s, acts: defaultActs(s) })}>{PF_SCENARIO_INFO[s].label}</button>
            ))}
          </div>
          <div className="ac-row">
            <label className="field"><span>내 자리</span>
              <select className="input input-sm" value={f.hero} onChange={(e) => set({ hero: e.target.value })}>
                {names.map((n) => <option key={n}>{n}</option>)}
              </select>
            </label>
            {f.scenario !== 'rfi' && (
              <label className="field"><span>{f.scenario === 'vsOpen' ? '오픈한 자리' : '3벳한 자리'}</span>
                <select className="input input-sm" value={f.villain} onChange={(e) => set({ villain: e.target.value })}>
                  {names.map((n) => <option key={n}>{n}</option>)}
                </select>
              </label>
            )}
            {f.scenario !== 'rfi' && (
              <label className="field"><span>오픈 크기</span><input className="input input-sm" value={f.openSize} onChange={(e) => set({ openSize: e.target.value })} /></label>
            )}
            {f.scenario === 'vs3bet' && (
              <label className="field"><span>3벳 크기</span><input className="input input-sm" value={f.threeBetSize} onChange={(e) => set({ threeBetSize: e.target.value })} /></label>
            )}
          </div>

          {f.acts.map((r, i) => (
            <div key={i} className="ac-act">
              <div className="ac-row">
                <select className="input input-sm" value={r.a} onChange={(e) => set({ acts: f.acts.map((x, k) => (k === i ? { ...x, a: e.target.value as ActRow['a'] } : x)) })}>
                  {(['raise', '3bet', '4bet', 'call', 'limp', 'check', 'allin'] as const).map((a) => <option key={a} value={a}>{PF_ACTION_LABEL[a]}</option>)}
                </select>
                <input className="input input-sm" placeholder="크기(BB)" value={r.size} onChange={(e) => set({ acts: f.acts.map((x, k) => (k === i ? { ...x, size: e.target.value } : x)) })} />
                <button className="btn btn-sm" onClick={() => set({ acts: f.acts.filter((_, k) => k !== i) })}>삭제</button>
              </div>
              <textarea className="input" rows={3} placeholder="AA:1,AKs:0.5,AKo:0.25 … 또는 22+, A2s+ … (콤보 AhKh:1 도 가능)"
                value={r.text} onChange={(e) => set({ acts: f.acts.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)) })} />
            </div>
          ))}
          <button className="btn btn-sm" onClick={() => set({ acts: [...f.acts, { a: 'call', size: '', text: '' }] })} disabled={f.acts.length >= 5}>+ 액션 추가</button>
          <p className="muted ac-hint">폴드는 따로 넣지 않습니다. 각 핸드에서 나머지 비율이 폴드가 됩니다.</p>
          <div className="ac-row">
            <label className="field" style={{ flex: 1 }}><span>출처 (화면에 표시)</span>
              <input className="input input-sm" placeholder="예: GTO Wizard, 6max 100BB NL500 general" value={f.source} onChange={(e) => set({ source: e.target.value })} />
            </label>
            <label className="ac-check"><input type="checkbox" checked={f.solver} onChange={(e) => set({ solver: e.target.checked })} /> 솔버 결과</label>
          </div>
          {built.error && <div className="ac-err">{built.error}</div>}
          <div className="ac-row">
            <button className="btn btn-primary" disabled={!!built.error || busy} onClick={() => built.chart && save([built.chart])}>저장</button>
            <button className="btn" onClick={() => setF(EMPTY)}>새로 입력</button>
            {msg && <span className="ac-msg">{msg}</span>}
          </div>
        </section>

        <section className="card ac-preview">
          <h3>미리보기 {built.chart ? `· ${chartTitle(built.chart)}` : ''}</h3>
          {built.chart && built.chart.actions.length > 0 ? (
            <>
              <PfLegend chart={built.chart} />
              <PfGrid chart={built.chart} />
            </>
          ) : (
            <p className="muted">범위를 붙여 넣으면 여기에 표시됩니다.</p>
          )}
        </section>
      </div>

      <section className="card">
        <h3>저장된 차트 ({imported.length})</h3>
        {imported.length === 0 ? (
          <p className="muted">아직 없습니다. 지금은 참고용 6링 오픈 범위만 쓰이고 있습니다.</p>
        ) : (
          <ul className="ac-list">
            {imported.map((c) => (
              <li key={c.id}>
                <span><b>{chartTitle(c)}</b> <em>{c.solver ? '솔버' : '참고'} · {c.source}</em></span>
                <button className="btn btn-sm" onClick={() => { setF(fromChart(c)); window.scrollTo({ top: 0 }); }}>수정</button>
                <button className="btn btn-sm btn-danger" onClick={() => del(c.id)}>삭제</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <h3>JSON 한꺼번에 가져오기 / 내보내기</h3>
        <p className="muted">여러 차트를 한 번에 옮기거나 백업할 때 씁니다. 형식은 내보내기 결과와 같습니다.</p>
        <textarea className="input" rows={6} value={bulk} onChange={(e) => setBulk(e.target.value)} placeholder='[{"id":"6-vsOpen-BTN-CO-100", ...}]' />
        <div className="ac-row">
          <button className="btn btn-primary" disabled={!bulk.trim() || busy} onClick={importBulk}>가져오기</button>
          <button className="btn" onClick={exportAll}>전체 내보내기</button>
        </div>
      </section>
    </div>
  );
}
