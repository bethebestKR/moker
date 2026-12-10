// 100bb-style preflop study: open / vs open / vs 3-bet questions and charts with per-action frequencies.
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { PCard } from '../components/Card';
import { PfGrid, PfLegend, usePfCharts } from '../components/PfGrid';
import {
  GAME_LABEL, KIND_LABEL, PF_SCENARIO_INFO, chartKind, chartTitle, generatePfQuiz, pfVerdict,
  type PfChart, type PfFilter, type PfGame, type PfKind, type PfQuiz, type PfScenario,
} from '../../src/shared/preflop';
import { LEVEL_INFO } from '../../src/shared/quiz';
import { ACTION_COLOR } from '../components/PfGrid';
import { ProblemBar, useNumbered } from './studyProblems';

const KIND_NOTE: Record<PfKind, string> = {
  solver: '',
  summary: ' — 솔버 결과를 50% 단위로 단순화한 무료 차트입니다. 레이크가 높은 온라인 게임(5%) 기준이라 레이크 없는 홈게임보다 콜이 좁고 3벳·폴드가 많습니다.',
  model: ' — 직접 계산한 근사 모델입니다(플랍 이후를 에퀴티 실현율로 단순화). 상용 솔버와 다를 수 있습니다. 부정확한 걸로 알려진 상황(토너먼트 BB 디펜스, BTN 대 CO의 55~99)은 퀴즈에 내지 않습니다.',
  ref: ' — 솔버 결과가 아닌 공개 참고 차트입니다.',
};

const fmtBB = (x: number) => (Math.round(x * 10) / 10).toString();

export function pfSituation(q: PfQuiz): string {
  const t = q.players === 2 ? '헤즈업' : `${q.players}명 테이블`;
  if (q.scenario === 'rfi') {
    const before = q.seats.filter((s) => s.state === 'folded').length;
    return `${t} · ${before ? `앞의 ${before}명 모두 폴드` : '첫 번째 액션'} · ${q.hero}에서 내 차례`;
  }
  const v = q.seats.find((s) => s.pos === q.villain)!;
  if (q.scenario === 'vsOpen') return `${t} · ${q.villain}가 ${fmtBB(v.bet)}BB 오픈 · ${q.hero}에서 내 차례`;
  const me = q.seats.find((s) => s.pos === q.hero)!;
  return `${t} · 내가 ${q.hero}에서 ${fmtBB(me.bet)}BB 오픈 → ${q.villain}가 ${fmtBB(v.bet)}BB로 3벳`;
}

const VERDICT = {
  best: { icon: '✅', text: '정답' },
  ok: { icon: '🟡', text: '부분 정답' },
  mistake: { icon: '❌', text: '오답' },
};

export function PfQuizCard({ quiz: q, answer, chart }: { quiz: PfQuiz; answer: string | null; chart?: PfChart }) {
  const P = q.seats.length;
  const heroIdx = q.seats.findIndex((s) => s.state === 'hero');
  const v = answer ? pfVerdict(q, answer) : null;
  const bestOpt = q.options.find((o) => o.key === q.best)!;
  return (
    <div className="quiz-card">
      <div className="quiz-badges">
        <span className={`qb game-${q.game ?? 'cash'}`}>{GAME_LABEL[q.game ?? 'cash']}</span>
        <span className="qb type">{PF_SCENARIO_INFO[q.scenario].label}</span>
        <span className={`qb lv-${q.level}`}>{LEVEL_INFO[q.level].label}</span>
        <span className={`qb kind-${q.kind ?? (q.solver ? 'solver' : 'ref')}`}>{KIND_LABEL[q.kind ?? (q.solver ? 'solver' : 'ref')]}</span>
        <span className="qb">{q.stack}BB</span>
      </div>
      <div className="quiz-sit">{pfSituation(q)}</div>
      <div className="quiz-meta">
        <span>유효 스택 <b>{q.stack}BB</b></span>
        <span>블라인드 0.5 / 1{q.ante ? ` · 앤티 ${q.ante}` : ''}</span>
      </div>
      <div className="quiz-table">
        <div className="quiz-felt">
          <div className="quiz-pot">팟 {fmtBB(q.pot)}BB</div>
          <div className="quiz-hero-cards">{q.hole.map((c) => <PCard key={c} card={c} w={54} />)}</div>
        </div>
        {q.seats.map((s, i) => {
          const k = (i - heroIdx + P) % P;
          const ang = Math.PI / 2 + (k * 2 * Math.PI) / P;
          const x = 50 + 44 * Math.cos(ang);
          const y = 50 + 41 * Math.sin(ang);
          const cls = s.state === 'hero' ? 'qs-hero' : s.state === 'folded' ? 'qs-folded' : s.state === 'waiting' ? '' : 'qs-shove';
          return (
            <div key={s.pos} className={`quiz-seat ${cls}`} style={{ left: `${x}%`, top: `${y}%` }}>
              <b>{s.pos}</b>
              <span>{s.bet ? `${fmtBB(s.bet)}BB` : `${q.stack}BB`}</span>
              {s.state === 'open' && <i className="st st-shove">오픈</i>}
              {s.state === '3bet' && <i className="st st-shove">3벳</i>}
              {s.state === 'folded' && <i className="st">폴드</i>}
              {s.state === 'hero' && <i className="st st-me">나</i>}
            </div>
          );
        })}
      </div>

      {answer && v && (
        <div className={`quiz-result ${v === 'mistake' ? 'bad' : 'ok'}`}>
          <div className="verdict">
            {VERDICT[v].icon} {VERDICT[v].text} · GTO 최다 선택: <b>{bestOpt.label}</b>
          </div>
          <div className="gto-freq">
            {q.options.map((o) => {
              const f = q.freqs[o.key] ?? 0;
              return (
                <div key={o.key} className={`gf gf3 ${o.key === answer ? 'mine' : ''}`}>
                  <span className="gf-l">{o.label}{o.key === answer ? ' (내 선택)' : ''}</span>
                  <span className="gf-bar"><i style={{ width: `${Math.round(f * 100)}%`, background: ACTION_COLOR[o.a] }} /></span>
                  <span className="gf-v">{Math.round(f * 100)}%</span>
                </div>
              );
            })}
          </div>
          <p>
            {v === 'best'
              ? `${q.cls}는 이 상황에서 ${bestOpt.label}이(가) 가장 많이 쓰이는 선택입니다.`
              : v === 'ok'
                ? `GTO도 ${q.cls}로 이 선택을 ${Math.round((q.freqs[answer] ?? 0) * 100)}% 섞어 씁니다. 다만 더 자주 쓰는 선택은 ${bestOpt.label}입니다.`
                : `GTO는 ${q.cls}로 이 선택을 ${Math.round((q.freqs[answer] ?? 0) * 100)}%만 씁니다. 주로 ${bestOpt.label}입니다.`}
          </p>
          <p className="muted">출처: {q.source}{KIND_NOTE[q.kind ?? (q.solver ? 'solver' : 'ref')]}</p>
          {chart && (
            <>
              <PfLegend chart={chart} />
              <PfGrid chart={chart} highlight={q.cls} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

interface Score { n: number; ok: number; streak: number; best: number }
const load = <T,>(k: string, d: T): T => {
  try {
    return JSON.parse(localStorage.getItem(k) ?? '') as T;
  } catch {
    return d;
  }
};

export function PreflopPlay({ retry, clearRetry }: { retry: PfQuiz | null; clearRetry: () => void }) {
  const { charts } = usePfCharts();
  const [filter, setFilter] = useState<PfFilter>(() => load('moker_pf_filter', {}));
  const [showFilter, setShowFilter] = useState(false);
  const [quiz, setQuiz] = useState<PfQuiz | null>(retry);
  useNumbered('preflop', quiz, setQuiz);
  const [answer, setAnswer] = useState<string | null>(null);
  const [score, setScore] = useState<Score>(() => load('moker_pf_score', { n: 0, ok: 0, streak: 0, best: 0 }));
  const [msg, setMsg] = useState('');

  const make = (f: PfFilter) => {
    if (!charts) return;
    try {
      setQuiz(generatePfQuiz(charts, Math.random, f));
      setMsg('');
    } catch (e) {
      setMsg((e as Error).message + ' — 조건을 바꿔 보세요');
      setQuiz(generatePfQuiz(charts));
    }
    setAnswer(null);
  };
  useEffect(() => {
    if (retry) {
      setQuiz(retry);
      setAnswer(null);
    } else if (charts && !quiz) make(filter);
  }, [charts, retry]); // eslint-disable-line react-hooks/exhaustive-deps

  const players = useMemo(() => [...new Set((charts ?? []).map((c) => c.players))].sort((a, b) => a - b), [charts]);
  const hasSolver = (charts ?? []).some((c) => c.solver || chartKind(c) === 'model');
  const kinds = [...new Set((charts ?? []).map(chartKind))] as PfKind[];
  const stacks = [...new Set((charts ?? []).filter((c) => !filter.games?.length || filter.games.includes(c.game)).map((c) => c.stack))].sort((a, b) => a - b);
  if (!charts || !quiz) return <div className="empty">불러오는 중…</div>;
  const chart = charts.find((c) => c.id === quiz.chartId);

  const choose = (key: string) => {
    if (answer) return;
    setAnswer(key);
    const ok = pfVerdict(quiz, key) === 'best';
    const s = { n: score.n + 1, ok: score.ok + (ok ? 1 : 0), streak: ok ? score.streak + 1 : 0, best: score.best };
    s.best = Math.max(s.best, s.streak);
    setScore(s);
    localStorage.setItem('moker_pf_score', JSON.stringify(s));
    try {
      navigator.vibrate?.(ok ? 20 : [40, 60, 40]);
    } catch {}
    api('/study/attempts', { quiz, answer: key }).catch(() => {});
  };
  const change = (f: PfFilter) => {
    setFilter(f);
    localStorage.setItem('moker_pf_filter', JSON.stringify(f));
    clearRetry();
    make(f);
  };
  const tog = <T,>(arr: T[] | undefined, v: T) => (arr?.includes(v) ? arr.filter((x) => x !== v) : [...(arr ?? []), v]);

  return (
    <div className="quiz">
      <div className="quiz-score">
        <span>정답률 <b>{score.n ? Math.round((score.ok / score.n) * 100) : 0}%</b> ({score.ok}/{score.n})</span>
        <span>연속 <b>{score.streak}</b></span>
        <span>최고 연속 <b>{score.best}</b></span>
        {retry && quiz === retry && <span className="retry-tag">다시 풀기</span>}
        <button className="btn btn-sm qf-toggle" onClick={() => setShowFilter((v) => !v)}>⚙ 문제 설정</button>
      </div>
      {showFilter && (
        <div className="quiz-filter">
          <div className="qf-row">
            <span className="qf-title">게임</span>
            <button className={`pill-btn ${!filter.games?.length ? 'on' : ''}`} onClick={() => change({ ...filter, games: [] })}>전체</button>
            {(['cash', 'mtt'] as const).map((g) => (
              <button key={g} className={`pill-btn ${filter.games?.includes(g) ? 'on' : ''}`} onClick={() => change({ ...filter, games: tog(filter.games, g) })}>{GAME_LABEL[g]}</button>
            ))}
          </div>
          <div className="qf-row">
            <span className="qf-title">상황</span>
            <button className={`pill-btn ${!filter.scenarios?.length ? 'on' : ''}`} onClick={() => change({ ...filter, scenarios: [] })}>전체</button>
            {(Object.keys(PF_SCENARIO_INFO) as PfScenario[]).map((s) => (
              <button key={s} className={`pill-btn ${filter.scenarios?.includes(s) ? 'on' : ''}`} onClick={() => change({ ...filter, scenarios: tog(filter.scenarios, s) })}>
                {PF_SCENARIO_INFO[s].label}
              </button>
            ))}
          </div>
          <div className="qf-row">
            <span className="qf-title">인원</span>
            <button className={`pill-btn ${!filter.players?.length ? 'on' : ''}`} onClick={() => change({ ...filter, players: [] })}>전체</button>
            {players.map((p) => (
              <button key={p} className={`pill-btn ${filter.players?.includes(p) ? 'on' : ''}`} onClick={() => change({ ...filter, players: tog(filter.players, p) })}>
                {p === 2 ? '헤즈업' : `${p}링`}
              </button>
            ))}
          </div>
          {stacks.length > 1 && (
            <div className="qf-row">
              <span className="qf-title">스택</span>
              <button className={`pill-btn ${!filter.stacks?.length ? 'on' : ''}`} onClick={() => change({ ...filter, stacks: [] })}>전체</button>
              {stacks.map((st) => (
                <button key={st} className={`pill-btn ${filter.stacks?.includes(st) ? 'on' : ''}`} onClick={() => change({ ...filter, stacks: tog(filter.stacks, st) })}>{st}BB</button>
              ))}
            </div>
          )}
          <div className="qf-row">
            <span className="qf-title">차트</span>
            <button className={`pill-btn ${!filter.kinds?.length ? 'on' : ''}`} onClick={() => change({ ...filter, kinds: [] })}>기본</button>
            {kinds.map((k) => (
              <button key={k} className={`pill-btn ${filter.kinds?.includes(k) ? 'on' : ''}`} onClick={() => change({ ...filter, kinds: tog(filter.kinds, k) })}>{KIND_LABEL[k]}</button>
            ))}
          </div>
        </div>
      )}
      {msg && <div className="pf-msg">{msg}</div>}
      {!hasSolver && (
        <div className="pf-msg">
          지금은 공개 참고 차트(캐시 6링)만 있습니다. 관리자가 솔버 차트를 넣으면 문제가 늘어납니다.
        </div>
      )}
      <ProblemBar no={(quiz as { no?: number }).no} answered={!!answer} label={`프리플랍 · ${PF_SCENARIO_INFO[quiz.scenario].label}`} />
      <PfQuizCard quiz={quiz} answer={answer} chart={chart} />
      {!answer ? (
        <div className="quiz-options">
          {quiz.options.map((o) => (
            <button key={o.key} className="btn btn-lg pf-opt" style={{ borderColor: ACTION_COLOR[o.a] }} onClick={() => choose(o.key)}>
              {o.label}
            </button>
          ))}
        </div>
      ) : (
        <button className="btn btn-lg btn-block btn-primary quiz-next" onClick={() => { clearRetry(); make(filter); window.scrollTo({ top: 0 }); }}>
          다음 문제 →
        </button>
      )}
    </div>
  );
}

export function PreflopChartView() {
  const { charts } = usePfCharts();
  const [game, setGame] = useState<PfGame>('cash');
  const [players, setPlayers] = useState(6);
  const [scenario, setScenario] = useState<PfScenario>('rfi');
  const [id, setId] = useState<string | null>(null);
  const [kind, setKind] = useState<PfKind | null>(null);
  const [stack, setStack] = useState<number | null>(null);
  if (!charts) return <div className="empty">불러오는 중…</div>;
  const inGame = charts.filter((c) => c.game === game);
  const kinds = (['solver', 'summary', 'model', 'ref'] as PfKind[]).filter((k) => inGame.some((c) => chartKind(c) === k));
  const k = kind && kinds.includes(kind) ? kind : kinds.find((x) => inGame.some((c) => chartKind(c) === x && c.scenario === scenario)) ?? kinds[0];
  const ofKind = inGame.filter((c) => chartKind(c) === k);
  const sizes = [...new Set(ofKind.map((c) => c.players))].sort((a, b) => a - b);
  const pl = sizes.includes(players) ? players : sizes[0];
  const stacks = [...new Set(ofKind.filter((c) => c.players === pl).map((c) => c.stack))].sort((a, b) => a - b);
  const st = stack !== null && stacks.includes(stack) ? stack : stacks.includes(game === 'cash' ? 100 : 40) ? (game === 'cash' ? 100 : 40) : stacks[0];
  const list = ofKind.filter((c) => c.players === pl && c.stack === st && c.scenario === scenario);
  const chart = list.find((c) => c.id === id) ?? list[0];
  return (
    <div className="chartview">
      <div className="seg">
        {(['cash', 'mtt'] as const).map((g) => (
          <button key={g} className={g === game ? 'on' : ''} onClick={() => { setGame(g); setId(null); }}>{GAME_LABEL[g]}</button>
        ))}
      </div>
      {kinds.length > 1 && (
        <div className="cv-pos">
          <span>차트</span>
          {kinds.map((x) => (
            <button key={x} className={`pill-btn ${x === k ? 'on' : ''}`} onClick={() => { setKind(x); setId(null); }}>{KIND_LABEL[x]}</button>
          ))}
        </div>
      )}
      <div className="cv-pos">
        <span>인원</span>
        {sizes.map((p) => (
          <button key={p} className={`pill-btn ${p === pl ? 'on' : ''}`} onClick={() => { setPlayers(p); setId(null); }}>{p === 2 ? '헤즈업' : `${p}링`}</button>
        ))}
      </div>
      {stacks.length > 1 && (
        <div className="cv-pos">
          <span>스택</span>
          {stacks.map((x) => (
            <button key={x} className={`pill-btn ${x === st ? 'on' : ''}`} onClick={() => { setStack(x); setId(null); }}>{x}BB</button>
          ))}
        </div>
      )}
      <div className="seg">
        {(Object.keys(PF_SCENARIO_INFO) as PfScenario[]).map((s) => (
          <button key={s} className={s === scenario ? 'on' : ''} onClick={() => { setScenario(s); setId(null); }}>{PF_SCENARIO_INFO[s].short}</button>
        ))}
      </div>
      {list.length === 0 ? (
        <div className="empty">
          <b>아직 이 상황의 차트가 없습니다</b>관리자 → 🎯 프리플랍 차트에서 솔버 범위를 넣으면 여기에 보입니다.
        </div>
      ) : (
        <>
          <div className="cv-pos pf-spots">
            <span>상황</span>
            {list.map((c) => (
              <button key={c.id} className={`pill-btn ${c.id === chart!.id ? 'on' : ''}`} onClick={() => setId(c.id)}>
                {c.scenario === 'rfi' ? c.hero : c.scenario === 'vsOpen' ? `${c.villain} 오픈 → ${c.hero}` : `${c.hero} 오픈 ← ${c.villain} 3벳`}
              </button>
            ))}
          </div>
          <div className="cv-sum">{chartTitle(chart!)}</div>
          <PfLegend chart={chart!} />
          <PfGrid chart={chart!} />
          <p className="muted cv-note">
            각 칸은 그 핸드를 어떤 액션으로 몇 % 플레이하는지 색 띠로 보여줍니다(폴드는 오른쪽 어두운 부분). 칸을 누르면 정확한 비율이 나옵니다.
            <br />출처: {chart!.source}{KIND_NOTE[chartKind(chart!)]}{chart!.note ? ` (${chart!.note})` : ''}
          </p>
        </>
      )}
    </div>
  );
}
