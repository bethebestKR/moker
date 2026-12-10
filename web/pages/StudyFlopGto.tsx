// Flop GTO: solver-computed strategies (postflop-solver, offline) for a fixed set of flops.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { PCard } from '../components/Card';
import { LEVEL_INFO, type QuizLevel } from '../../src/shared/quiz';
import {
  FLOP_NODE_INFO, flopGtoVerdict, generateFlopGtoQuiz,
  type FlopGtoData, type FlopGtoFilter, type FlopGtoIndex, type FlopGtoQuiz, type FlopNodeKind,
} from '../../src/shared/flopGto';
import { ProblemBar, useNumbered } from './studyProblems';

const COLOR: Record<string, string> = {
  fold: '#3b4566', check: '#22b46e', call: '#22b46e', bet: '#e5484d', raise: '#a855f7', allin: '#f59e0b',
};
const colorOf = (a: string, key: string) => (a === 'bet' && key === 'bet33' ? '#f2994a' : COLOR[a] ?? '#888');
const f1 = (x: number) => (Math.round(x * 100) / 100).toString();
const VERDICT = {
  best: { icon: '✅', text: '정답' },
  ok: { icon: '🟡', text: '부분 정답' },
  mistake: { icon: '❌', text: '오답' },
} as const;

// ------------------------------------------------------------------ data (one file per scenario, loaded on demand)

let indexP: Promise<FlopGtoIndex> | null = null;
const files = new Map<string, Promise<FlopGtoData>>();
export function loadFlopIndex() {
  indexP ??= fetch('/charts/flop-gto/index.json').then((r) => {
    if (!r.ok) throw new Error('플랍 GTO 데이터를 불러오지 못했습니다');
    return r.json() as Promise<FlopGtoIndex>;
  });
  return indexP;
}
function loadScenario(id: string, file: string) {
  let p = files.get(id);
  if (!p) {
    p = fetch(`/charts/flop-gto/${file}`).then((r) => r.json() as Promise<FlopGtoData>);
    p.catch(() => files.delete(id));
    files.set(id, p);
  }
  return p;
}
/** Pick a scenario (equal weight among the allowed ones), load it, build a question. */
async function makeQuiz(index: FlopGtoIndex, f: FlopGtoFilter): Promise<FlopGtoQuiz> {
  const pool = index.scenarios.filter((s) => s.flops > 0 && (!f.scenarios?.length || f.scenarios.includes(s.id)));
  if (!pool.length) throw new Error('이 조건에 맞는 플랍 데이터가 없습니다');
  let lastErr: unknown;
  for (const s of [...pool].sort(() => Math.random() - 0.5)) {
    try {
      return generateFlopGtoQuiz(await loadScenario(s.id, s.file), Math.random, { ...f, scenarios: [s.id] });
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

// ------------------------------------------------------------------ card

export const flopTitle = (raw: unknown) => {
  const q = raw as FlopGtoQuiz;
  return `플랍 GTO · ${q.scenarioLabel} · ${q.hero} · ${FLOP_NODE_INFO[q.kind]?.label ?? ''}`;
};

export function FlopGtoCard({ quiz: q, answer }: { quiz: FlopGtoQuiz; answer: string | null }) {
  const v = answer ? flopGtoVerdict(q, answer) : null;
  const best = q.options.find((o) => o.key === q.best)!;
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  return (
    <div className="quiz-card post-card">
      <div className="quiz-badges">
        <span className="qb game-cash">캐시</span>
        <span className="qb type">{FLOP_NODE_INFO[q.kind].label}</span>
        <span className={`qb lv-${q.level}`}>{LEVEL_INFO[q.level].label}</span>
        <span className="qb kind-solver">솔버</span>
        <span className="qb">{q.type === '3bet' ? '3벳 팟' : '싱글 레이즈 팟'}</span>
      </div>
      <div className="quiz-sit">{q.hero}의 나는 어떻게? <span className="muted">({FLOP_NODE_INFO[q.kind].desc})</span></div>
      <ol className="post-story">
        <li><b>상황</b> 6명 테이블 · 유효 스택 100BB · {q.scenarioLabel}</li>
        <li><b>액션</b> {q.line}</li>
      </ol>
      <div className="post-felt">
        <div className="post-board">{q.board.map((c) => <PCard key={c} card={c} w={46} />)}</div>
        <div className="post-pot">
          팟 <b>{f1(q.pot)}BB</b>
          {q.toCall > 0 && <> · 콜하려면 <b>{f1(q.toCall)}BB</b></>}
          {' '}· 남은 스택 <b>{f1(q.stack)}BB</b>
        </div>
        <div className="post-hole">{q.hole.map((c) => <PCard key={c} card={c} w={54} />)}<span>내 핸드 ({q.hero})</span></div>
      </div>
      {answer && v && (
        <div className={`quiz-result ${v === 'mistake' ? 'bad' : 'ok'}`}>
          <div className="verdict">{VERDICT[v].icon} {VERDICT[v].text} · 솔버 최다 선택: <b>{best.label}</b></div>
          <div className="gto-freq">
            {q.options.map((o) => {
              const f = q.freqs[o.key] ?? 0;
              return (
                <div key={o.key} className={`gf gf3 ${o.key === answer ? 'mine' : ''}`}>
                  <span className="gf-l">{o.label}{o.key === answer ? ' (내 선택)' : ''}</span>
                  <span className="gf-bar"><i style={{ width: pct(f), background: colorOf(o.a, o.key) }} /></span>
                  <span className="gf-v">{pct(f)}</span>
                </div>
              );
            })}
          </div>
          <p>
            {v === 'best'
              ? `솔버는 이 핸드(${q.cls})로 ${best.label}을(를) 가장 많이 선택합니다.`
              : v === 'ok'
                ? `솔버도 이 선택을 ${pct(q.freqs[answer] ?? 0)} 섞어 씁니다. 다만 더 자주 쓰는 선택은 ${best.label}입니다.`
                : `솔버는 이 선택을 ${pct(q.freqs[answer] ?? 0)}만 씁니다. 주로 ${best.label}입니다.`}
          </p>
          <div className="fg-agg">
            <b>레인지 전체로 보면</b>
            <div className="fg-aggbar">
              {q.options.map((o) => {
                const f = q.agg[o.key] ?? 0;
                return f > 0.005 ? <i key={o.key} style={{ width: pct(f), background: colorOf(o.a, o.key) }} title={`${o.label} ${pct(f)}`} /> : null;
              })}
            </div>
            <span>{q.options.map((o) => `${o.label.split(' (')[0]} ${pct(q.agg[o.key] ?? 0)}`).join(' · ')}</span>
          </div>
          <p className="muted">
            {q.source} · 오차(익스플로잇) 팟의 {q.expl.toFixed(2)}%. 벳 사이즈는 플랍 33·75%, 턴·리버 66%로 단순화했고,
            프리플랍 범위는 앱의 근사 모델 차트를 썼습니다. 같은 클래스라도 무늬에 따라 전략이 다를 수 있어 이 카드 조합 그대로의 값입니다.
          </p>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ play

interface Score { n: number; ok: number; streak: number; best: number }
const loadLS = <T,>(k: string, d: T): T => {
  try { return (JSON.parse(localStorage.getItem(k) ?? '') as T) ?? d; } catch { return d; }
};

export function FlopGtoPlay({ retry, clearRetry }: { retry: FlopGtoQuiz | null; clearRetry: () => void }) {
  const [index, setIndex] = useState<FlopGtoIndex | null>(null);
  const [filter, setFilter] = useState<FlopGtoFilter>(() => loadLS('moker_fg_filter', {}));
  const [quiz, setQuiz] = useState<FlopGtoQuiz | null>(retry);
  const [answer, setAnswer] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [show, setShow] = useState(false);
  const [score, setScore] = useState<Score>(() => loadLS('moker_fg_score', { n: 0, ok: 0, streak: 0, best: 0 }));
  useNumbered('flopgto', quiz, setQuiz);

  const next = (idx: FlopGtoIndex, f: FlopGtoFilter) => {
    setMsg('');
    makeQuiz(idx, f)
      .then((q) => { setQuiz(q); setAnswer(null); })
      .catch((e) => setMsg((e as Error).message));
  };
  useEffect(() => {
    loadFlopIndex()
      .then((i) => { setIndex(i); if (!retry) next(i, filter); })
      .catch((e) => setMsg((e as Error).message));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (retry) { setQuiz(retry); setAnswer(null); }
  }, [retry]);

  const choose = (k: string) => {
    if (answer || !quiz) return;
    setAnswer(k);
    const ok = flopGtoVerdict(quiz, k) === 'best';
    const s = { n: score.n + 1, ok: score.ok + (ok ? 1 : 0), streak: ok ? score.streak + 1 : 0, best: score.best };
    s.best = Math.max(s.best, s.streak);
    setScore(s);
    localStorage.setItem('moker_fg_score', JSON.stringify(s));
    try { navigator.vibrate?.(ok ? 20 : [40, 60, 40]); } catch {}
    api('/study/attempts', { quiz, answer: k }).catch(() => {});
  };
  const change = (f: FlopGtoFilter) => {
    setFilter(f);
    localStorage.setItem('moker_fg_filter', JSON.stringify(f));
    clearRetry();
    if (index) next(index, f);
  };
  const tog = <T,>(arr: T[] | undefined, v: T) => (arr?.includes(v) ? arr.filter((x) => x !== v) : [...(arr ?? []), v]);
  const row = <T extends string>(title: string, key: keyof FlopGtoFilter, entries: [T, string][]) => (
    <div className="qf-row">
      <span className="qf-title">{title}</span>
      <button className={`pill-btn ${!(filter[key] as T[] | undefined)?.length ? 'on' : ''}`} onClick={() => change({ ...filter, [key]: [] })}>전체</button>
      {entries.map(([v, l]) => (
        <button key={v} className={`pill-btn ${(filter[key] as T[] | undefined)?.includes(v) ? 'on' : ''}`} onClick={() => change({ ...filter, [key]: tog(filter[key] as T[] | undefined, v) })}>{l}</button>
      ))}
    </div>
  );
  const flops = index?.scenarios.reduce((t, s) => t + s.flops, 0) ?? 0;

  return (
    <div className="quiz">
      <div className="quiz-score">
        <span>정답률 <b>{score.n ? Math.round((score.ok / score.n) * 100) : 0}%</b> ({score.ok}/{score.n})</span>
        <span>연속 <b>{score.streak}</b></span>
        <span>최고 연속 <b>{score.best}</b></span>
        <button className="btn btn-sm qf-toggle" onClick={() => setShow((v) => !v)}>⚙ 문제 설정</button>
      </div>
      {show && index && (
        <div className="quiz-filter">
          {row<string>('상황', 'scenarios', index.scenarios.filter((s) => s.flops > 0).map((s) => [s.id, scenarioShort(s)]))}
          {row<FlopNodeKind>('결정', 'kinds', (Object.keys(FLOP_NODE_INFO) as FlopNodeKind[]).map((k) => [k, FLOP_NODE_INFO[k].label]))}
          {row<QuizLevel>('난이도', 'levels', (['easy', 'normal', 'hard'] as QuizLevel[]).map((l) => [l, LEVEL_INFO[l].label]))}
          <p className="muted">지금까지 솔버로 푼 플랍 {flops}개에서 출제합니다. 계산이 끝나는 대로 늘어납니다.</p>
        </div>
      )}
      {msg && <div className="pf-msg">{msg}</div>}
      {!quiz ? (
        !msg && <div className="empty">불러오는 중…</div>
      ) : (
        <>
          <ProblemBar no={(quiz as { no?: number }).no} answered={!!answer} label={`플랍 GTO · ${FLOP_NODE_INFO[quiz.kind].label}`} />
          <FlopGtoCard quiz={quiz} answer={answer} />
          {!answer ? (
            <div className="quiz-options">
              {quiz.options.map((o) => (
                <button key={o.key} className="btn btn-lg pf-opt" style={{ borderColor: colorOf(o.a, o.key) }} onClick={() => choose(o.key)}>{o.label}</button>
              ))}
            </div>
          ) : (
            <button className="btn btn-lg btn-block btn-primary quiz-next" onClick={() => { clearRetry(); if (index) next(index, filter); window.scrollTo({ top: 0 }); }}>
              다음 문제 →
            </button>
          )}
        </>
      )}
    </div>
  );
}

function scenarioShort(s: FlopGtoIndex['scenarios'][number]) {
  const x = s as unknown as { type: string; oop: string; ip: string; id: string };
  if (x.id === 'btn3b-co') return 'CO vs BTN 3벳';
  if (x.id === 'bb3b-btn') return 'BTN vs BB 3벳';
  return x.id === 'sb-bb' ? 'SB vs BB' : `${x.ip} vs BB`;
}
