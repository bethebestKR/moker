import type { ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CLASSES, decodeEquity, freqOf, positionNames, rangePct, reviewHand, spotKey,
  type Equity, type PreflopHand, type PushFoldData, type Review,
} from '../../src/shared/pushfold';
import { PfQuizCard, PreflopChartView, PreflopPlay } from './StudyPreflop';
import { POST_LABELS, PostCard, PostflopPlay, postTitle } from './StudyPostflop';
import { FlopGtoCard, FlopGtoPlay, flopTitle } from './StudyFlopGto';
import type { FlopGtoQuiz } from '../../src/shared/flopGto';
import type { PostQuiz } from '../../src/shared/postflop';
import { PF_SCENARIO_INFO, type PfQuiz, type PfScenario } from '../../src/shared/preflop';
import {
  ACTION_LABEL, DAILY_COUNT, LEVEL_INFO, SIZE_INFO, STACK_INFO, TYPE_INFO, dailyQuizzes, generateQuiz,
  type Quiz, type QuizAction, type QuizFilter, type QuizLevel, type QuizType, type StackBand, type TableSize,
} from '../../src/shared/quiz';
import { startingGrid } from '../../src/shared/stats';
import { api, timeAgo } from '../api';
import { useAuth } from '../auth';
import { PCard } from '../components/Card';

// ------------------------------------------------------------------ data

let dataPromise: Promise<{ D: PushFoldData; E: Equity }> | null = null;
function loadCharts() {
  dataPromise ??= Promise.all([
    fetch('/charts/pushfold.json').then((r) => r.json()),
    fetch('/charts/equity.json').then((r) => r.json()),
  ]).then(([D, eq]) => ({ D: D as PushFoldData, E: decodeEquity(eq as { eq: string; w: string }) }));
  return dataPromise;
}
function useCharts() {
  const [d, setD] = useState<{ D: PushFoldData; E: Equity } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    loadCharts().then(setD).catch(() => {
      dataPromise = null;
      setError('차트 데이터를 불러오지 못했습니다');
    });
  }, []);
  return { data: d, error };
}

const fmtBB = (x: number) => (Math.round(x * 10) / 10).toString();
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const GRID = startingGrid();

type Tab = 'daily' | 'quiz' | 'mine' | 'review' | 'chart';

import { JumpToProblem, ProblemBar, StarButton, useNumbered, type Category, type ProblemInfo } from './studyProblems';
const CATEGORIES: { key: Category; icon: string; title: string; desc: string }[] = [
  { key: 'preflop', icon: '🃏', title: '프리플랍 레이즈·3벳', desc: '오픈할지, 오픈을 받았을 때 폴드·콜·3벳 중 무엇을 할지 (100BB, 차트 비율로 채점)' },
  { key: 'push', icon: '💥', title: '올인 상황 (토너먼트 숏스택)', desc: '토너먼트 20BB 이하에서 올인할지, 올인을 받았을 때 콜할지 (칩 EV 내시 균형 계산)' },
  { key: 'flopgto', icon: '🧠', title: '플랍 GTO', desc: '플랍에서 체크·베팅·콜·레이즈를 솔버 빈도로 채점 (오픈소스 솔버로 미리 계산)' },
  { key: 'post', icon: '🂠', title: '플랍·턴·리버 올인 EV', desc: '앞선 액션과 상대 범위를 보고 올인에 콜이 +EV인지 판단 (정확한 에퀴티 계산)' },
];

function QuizHub({ D, E, retry, clearRetry, post, onOpenProblem }: {
  D: PushFoldData; E: Equity; retry: { cat: Category; q: unknown } | null; clearRetry: () => void; post: ReactNode;
  onOpenProblem: (p: ProblemInfo) => void;
}) {
  const [cat, setCat] = useState<Category | null>(() => retry?.cat ?? ((localStorage.getItem('moker_quiz_cat') as Category | null) || null));
  useEffect(() => {
    if (retry) setCat(retry.cat);
  }, [retry]);
  const open = (p: ProblemInfo) => onOpenProblem(p);
  const choose = (c: Category | null) => {
    setCat(c);
    if (c) localStorage.setItem('moker_quiz_cat', c);
    else localStorage.removeItem('moker_quiz_cat');
    clearRetry();
  };
  if (!cat)
    return (
      <div className="cat-pick">
        <JumpToProblem onOpen={open} />
        {CATEGORIES.map((c) => (
          <button key={c.key} className="cat-card" onClick={() => choose(c.key)}>
            <span className="ic">{c.icon}</span>
            <b>{c.title}</b>
            <span>{c.desc}</span>
          </button>
        ))}
      </div>
    );
  const info = CATEGORIES.find((c) => c.key === cat)!;
  return (
    <>
      <div className="cat-top">
        <button className="cat-back" onClick={() => choose(null)}>← 카테고리 <b>{info.icon} {info.title}</b></button>
        <JumpToProblem onOpen={open} />
      </div>
      {cat === 'push' ? (
        <QuizPlay D={D} E={E} retry={retry?.cat === 'push' ? (retry.q as Quiz) : null} clearRetry={clearRetry} />
      ) : cat === 'preflop' ? (
        <PreflopPlay retry={retry?.cat === 'preflop' ? (retry.q as PfQuiz) : null} clearRetry={clearRetry} />
      ) : cat === 'flopgto' ? (
        <FlopGtoPlay retry={retry?.cat === 'flopgto' ? (retry.q as FlopGtoQuiz) : null} clearRetry={clearRetry} />
      ) : (
        post
      )}
    </>
  );
}

export default function Study() {
  const [tab, setTab] = useState<Tab>('quiz');
  const [retry, setRetry] = useState<{ cat: Category; q: unknown } | null>(null);
  const [chartKind, setChartKind] = useState<'preflop' | 'push'>('preflop');
  const openProblem = (p: ProblemInfo) => {
    setRetry({ cat: p.category, q: { ...(p.quiz as object), no: p.no } });
    setTab('quiz');
    window.scrollTo({ top: 0 });
  };
  useEffect(() => {
    // shared link: /study?p=123
    const no = Number(new URLSearchParams(location.search).get('p'));
    if (no) {
      api<ProblemInfo>(`/study/problems/${no}`).then(openProblem).catch(() => {});
      history.replaceState(null, '', '/study');
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const { data, error } = useCharts();
  return (
    <main className="page study">
      <div className="study-head">
        <h2>포커 공부</h2>
        <p>프리플랍 레이즈·3벳, 숏스택 올인, 플랍 이후 판단을 문제로 연습하고 실전 핸드를 복기합니다.</p>
      </div>
      <div className="seg study-tabs">
        <button className={tab === 'quiz' ? 'on' : ''} onClick={() => setTab('quiz')}>문제 풀기</button>
        <button className={tab === 'daily' ? 'on' : ''} onClick={() => setTab('daily')}>🏆 챌린지</button>
        <button className={tab === 'mine' ? 'on' : ''} onClick={() => setTab('mine')}>내 기록</button>
        <button className={tab === 'review' ? 'on' : ''} onClick={() => setTab('review')}>실전 복기</button>
        <button className={tab === 'chart' ? 'on' : ''} onClick={() => setTab('chart')}>차트</button>
      </div>
      {error && <div className="empty"><b>{error}</b>새로고침 해 주세요</div>}
      {!data ? (!error && <div className="empty">불러오는 중…</div>) : tab === 'daily' ? (
        <DailyChallenge D={data.D} E={data.E} />
      ) : tab === 'quiz' ? (
        <QuizHub D={data.D} E={data.E} retry={retry} clearRetry={() => setRetry(null)} onOpenProblem={openProblem} post={<PostflopSlot retry={retry?.cat === 'post' ? retry.q : null} clearRetry={() => setRetry(null)} />} />
      ) : tab === 'mine' ? (
        <QuizHistory D={data.D} onRetry={(cat, q) => { setRetry({ cat, q }); setTab('quiz'); }} />
      ) : tab === 'review' ? (
        <RealReview D={data.D} E={data.E} />
      ) : (
        <>
          <div className="seg">
            <button className={chartKind === 'preflop' ? 'on' : ''} onClick={() => setChartKind('preflop')}>프리플랍 (오픈·3벳)</button>
            <button className={chartKind === 'push' ? 'on' : ''} onClick={() => setChartKind('push')}>올인/폴드 (토너먼트)</button>
          </div>
          {chartKind === 'preflop' ? <PreflopChartView /> : <ChartView D={data.D} />}
        </>
      )}
    </main>
  );
}

// ------------------------------------------------------------------ postflop (filled in by StudyPostflop)

function PostflopSlot({ retry, clearRetry }: { retry: unknown; clearRetry: () => void }) {
  return <PostflopPlay retry={retry} clearRetry={clearRetry} />;
}
function PostCardSlot({ quiz, answer }: { quiz: unknown; answer: string | null }) {
  return <PostCard quiz={quiz as PostQuiz} answer={answer} />;
}

// ------------------------------------------------------------------ daily challenge

interface DailyState {
  day: string;
  today: string;
  me: { answers: ({ a: QuizAction; ok: boolean } | null)[]; answered: number; correct: number; startedAt: number; finishedAt: number | null } | null;
  ranking: { username: string; correct: number; answered: number; startedAt: number; finishedAt: number | null }[];
  week: { username: string; correct: number; days: number; answered: number }[];
}

const fmtDur = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s >= 3600 ? `${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분` : s >= 60 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${s}초`;
};

function DailyChallenge({ D, E }: { D: PushFoldData; E: Equity }) {
  const { me } = useAuth();
  const [st, setSt] = useState<DailyState | null>(null);
  const [error, setError] = useState('');
  const [view, setView] = useState<number | null>(null); // question index being shown
  const [just, setJust] = useState<QuizAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [board, setBoard] = useState<'day' | 'week'>('day');

  const load = useCallback(() => api<DailyState>('/study/daily').then(setSt).catch((e) => setError((e as Error).message)), []);
  useEffect(() => {
    load();
  }, [load]);
  const quizzes = useMemo(() => (st ? dailyQuizzes(D, E, st.day) : []), [st?.day, D, E]);
  if (error) return <div className="empty"><b>{error}</b></div>;
  if (!st) return <div className="empty">불러오는 중…</div>;

  const answers = st.me?.answers ?? [];
  const answered = answers.filter(Boolean).length;
  const done = answered >= DAILY_COUNT;
  const nextIdx = Array.from({ length: DAILY_COUNT }, (_, i) => i).find((i) => !answers[i]);
  const cur = view ?? nextIdx ?? null;
  const q = cur !== null ? quizzes[cur] : null;
  const given = cur !== null ? answers[cur] : null;
  const shownAnswer = given?.a ?? (cur !== null && just ? just : null);

  const choose = async (a: QuizAction) => {
    if (!q || cur === null || busy || given) return;
    setBusy(true);
    const ok = q.best === a;
    try {
      await api('/study/daily/answer', { day: st.day, idx: cur, answer: a, correct: ok });
      api('/study/attempts', { quiz: q, answer: a }).catch(() => {});
      setJust(a);
      setView(cur);
      try {
        navigator.vibrate?.(ok ? 20 : [40, 60, 40]);
      } catch {}
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const goNext = () => {
    setJust(null);
    setView(null);
    window.scrollTo({ top: 0 });
  };

  const rankRows = board === 'day' ? st.ranking : st.week;
  return (
    <div className="daily">
      <div className="daily-head">
        <div>
          <b>오늘의 챌린지</b>
          <span>{st.day} · 매일 0시(한국 시간)에 새 10문제 · 문제마다 한 번만 풀 수 있어요</span>
        </div>
        <div className="daily-score"><b>{st.me?.correct ?? 0}</b>/{DAILY_COUNT}</div>
      </div>
      <div className="daily-dots">
        {quizzes.map((_, i) => (
          <button key={i} className={`dd ${answers[i] ? (answers[i]!.ok ? 'ok' : 'bad') : ''} ${cur === i ? 'cur' : ''}`}
            onClick={() => { if (answers[i]) { setJust(null); setView(i); } }} disabled={!answers[i]} aria-label={`${i + 1}번 문제`}>
            {i + 1}
          </button>
        ))}
      </div>

      {q && cur !== null && (!done || view !== null) ? (
        <>
          <QuizCard quiz={q} answer={shownAnswer} D={D} />
          {!shownAnswer ? (
            <div className="quiz-options">
              {q.options.map((o) => (
                <button key={o} disabled={busy} className={`btn btn-lg ${o === 'fold' ? '' : o === 'shove' ? 'btn-primary' : 'btn-green'}`} onClick={() => choose(o)}>
                  {ACTION_LABEL[o]}
                </button>
              ))}
            </div>
          ) : (
            <button className="btn btn-lg btn-block btn-primary quiz-next" onClick={goNext}>
              {done ? (view !== null ? '결과 보기' : '결과 보기') : `다음 문제 (${answered + 1}/${DAILY_COUNT}) →`}
            </button>
          )}
        </>
      ) : (
        <div className="daily-done">
          <div className="big">{st.me?.correct ?? 0} / {DAILY_COUNT}</div>
          <p>오늘의 챌린지 완료! {st.me?.finishedAt && st.me.startedAt ? `걸린 시간 ${fmtDur(st.me.finishedAt - st.me.startedAt)}` : ''}</p>
          <p className="muted">위 번호를 눌러 문제와 해설을 다시 볼 수 있어요. 내일 새 문제가 나옵니다.</p>
        </div>
      )}

      <div className="daily-rank">
        <div className="seg">
          <button className={board === 'day' ? 'on' : ''} onClick={() => setBoard('day')}>오늘 랭킹</button>
          <button className={board === 'week' ? 'on' : ''} onClick={() => setBoard('week')}>최근 7일 누적</button>
        </div>
        {rankRows.length === 0 ? (
          <div className="empty">아직 참가자가 없습니다. 첫 번째로 풀어 보세요!</div>
        ) : (
          <ol className="rank-list">
            {rankRows.map((r, i) => {
              const mine = r.username === me?.username;
              const d = r as DailyState['ranking'][number];
              return (
                <li key={r.username} className={mine ? 'me' : ''}>
                  <span className="rk">{i < 3 ? ['🥇', '🥈', '🥉'][i] : i + 1}</span>
                  <span className="nm">{r.username}</span>
                  <span className="sc"><b>{r.correct}</b>{board === 'day' ? `/${DAILY_COUNT}` : '점'}</span>
                  <span className="tm">
                    {board === 'day'
                      ? d.finishedAt ? fmtDur(d.finishedAt - d.startedAt) : `진행 중 ${d.answered}/${DAILY_COUNT}`
                      : `${(r as DailyState['week'][number]).days}일 참여`}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        <p className="muted rank-note">맞힌 개수가 같으면 더 빨리 끝낸 사람이 위입니다.</p>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ quiz

interface Score {
  n: number;
  ok: number;
  streak: number;
  best: number;
}
const loadScore = (): Score => {
  try {
    return { n: 0, ok: 0, streak: 0, best: 0, ...JSON.parse(localStorage.getItem('moker_quiz_score') ?? '{}') };
  } catch {
    return { n: 0, ok: 0, streak: 0, best: 0 };
  }
};

const loadFilter = (): QuizFilter => {
  try {
    return JSON.parse(localStorage.getItem('moker_quiz_filter') ?? '{}');
  } catch {
    return {};
  }
};

function toggle<T>(arr: T[] | undefined, v: T): T[] {
  const a = arr ?? [];
  return a.includes(v) ? a.filter((x) => x !== v) : [...a, v];
}

function FilterPanel({ filter, onChange }: { filter: QuizFilter; onChange: (f: QuizFilter) => void }) {
  const row = <K extends keyof QuizFilter>(key: K, title: string, entries: [string, string][]) => (
    <div className="qf-row">
      <span className="qf-title">{title}</span>
      <button className={`pill-btn ${!filter[key]?.length ? 'on' : ''}`} onClick={() => onChange({ ...filter, [key]: [] })}>전체</button>
      {entries.map(([v, label]) => (
        <button key={v} className={`pill-btn ${(filter[key] as string[] | undefined)?.includes(v) ? 'on' : ''}`}
          onClick={() => onChange({ ...filter, [key]: toggle(filter[key] as string[] | undefined, v) })}>
          {label}
        </button>
      ))}
    </div>
  );
  return (
    <div className="quiz-filter">
      {row('sizes', '인원', (Object.keys(SIZE_INFO) as TableSize[]).map((z) => [z, SIZE_INFO[z].label]))}
      {row('types', '유형', (Object.keys(TYPE_INFO) as QuizType[]).map((t) => [t, TYPE_INFO[t].label]))}
      {row('levels', '난이도', (Object.keys(LEVEL_INFO) as QuizLevel[]).map((l) => [l, LEVEL_INFO[l].label]))}
      {row('stacks', '스택', (Object.keys(STACK_INFO) as StackBand[]).map((b) => [b, STACK_INFO[b].label]))}
    </div>
  );
}

function QuizPlay({ D, E, retry, clearRetry }: { D: PushFoldData; E: Equity; retry: Quiz | null; clearRetry: () => void }) {
  const [filter, setFilter] = useState<QuizFilter>(loadFilter);
  const [showFilter, setShowFilter] = useState(false);
  const make = (f: QuizFilter) => {
    try {
      return generateQuiz(D, E, Math.random, f);
    } catch {
      return generateQuiz(D, E);
    }
  };
  const [quiz, setQuiz] = useState<Quiz>(() => retry ?? make(loadFilter()));
  useNumbered('push', quiz, setQuiz);
  const [answer, setAnswer] = useState<QuizAction | null>(null);
  const [score, setScore] = useState<Score>(loadScore);
  const isRetry = !!retry && quiz === retry;

  useEffect(() => {
    if (retry) {
      setQuiz(retry);
      setAnswer(null);
    }
  }, [retry]);

  const choose = (a: QuizAction) => {
    if (answer) return;
    setAnswer(a);
    const ok = quiz.best === 'either' || quiz.best === a;
    const s = { n: score.n + 1, ok: score.ok + (ok ? 1 : 0), streak: ok ? score.streak + 1 : 0, best: score.best };
    s.best = Math.max(s.best, s.streak);
    setScore(s);
    localStorage.setItem('moker_quiz_score', JSON.stringify(s));
    try {
      navigator.vibrate?.(ok ? 20 : [40, 60, 40]);
    } catch {}
    api('/study/attempts', { quiz, answer: a }).catch(() => {});
  };
  const changeFilter = (f: QuizFilter) => {
    setFilter(f);
    localStorage.setItem('moker_quiz_filter', JSON.stringify(f));
    clearRetry();
    setQuiz(make(f));
    setAnswer(null);
  };
  const next = () => {
    clearRetry();
    setQuiz(make(filter));
    setAnswer(null);
    window.scrollTo({ top: 0 });
  };

  return (
    <div className="quiz">
      <div className="quiz-score">
        <span>정답률 <b>{score.n ? Math.round((score.ok / score.n) * 100) : 0}%</b> ({score.ok}/{score.n})</span>
        <span>연속 <b>{score.streak}</b></span>
        <span>최고 연속 <b>{score.best}</b></span>
        {isRetry && <span className="retry-tag">다시 풀기</span>}
        <button className="btn btn-sm qf-toggle" onClick={() => setShowFilter((v) => !v)}>
          ⚙ 문제 설정{filter.sizes?.length || filter.types?.length || filter.levels?.length || filter.stacks?.length ? ' ·' : ''}
        </button>
      </div>
      {showFilter && <FilterPanel filter={filter} onChange={changeFilter} />}
      <ProblemBar no={(quiz as { no?: number }).no} answered={!!answer} label={`올인 상황 · ${quiz.type ? TYPE_INFO[quiz.type]?.label ?? '' : ''}`} />
      <QuizCard quiz={quiz} answer={answer} D={D} />
      {!answer ? (
        <div className="quiz-options">
          {quiz.options.map((o) => (
            <button key={o} className={`btn btn-lg ${o === 'fold' ? '' : o === 'shove' ? 'btn-primary' : 'btn-green'}`} onClick={() => choose(o)}>
              {ACTION_LABEL[o]}
            </button>
          ))}
        </div>
      ) : (
        <button className="btn btn-lg btn-block btn-primary quiz-next" onClick={next}>다음 문제 →</button>
      )}
    </div>
  );
}

function situation(q: Quiz) {
  const hero = q.seats[q.heroIdx]!;
  if (q.kind === 'open') {
    const before = q.heroIdx;
    return `${q.spot.players}명 테이블 · ${before ? `앞의 ${before}명 모두 폴드` : '첫 번째 액션'} · ${hero.pos}에서 내 차례`;
  }
  const sh = q.seats[q.shoverIdx!]!;
  return `${q.spot.players}명 테이블 · ${sh.pos}가 ${fmtBB(sh.stack)}BB 올인 · ${hero.pos}에서 내 차례`;
}

/** The problem (and, once answered, the explanation). */
function QuizCard({ quiz: q, answer, D }: { quiz: Quiz; answer: QuizAction | null; D: PushFoldData }) {
  const P = q.seats.length;
  const pot = q.seats.reduce((a, s) => a + s.posted, 0) + (q.kind === 'vsShove' ? q.seats[q.shoverIdx!]!.stack - q.seats[q.shoverIdx!]!.posted : 0);
  const ok = answer ? q.best === 'either' || q.best === answer : null;
  const playLabel = q.kind === 'open' ? '올인' : '콜';
  const d = D.data[spotKey(q.spot)]!;
  const range = q.kind === 'open' ? d.p[q.heroIdx]! : d.c[`${q.shoverIdx}-${q.heroIdx}`]!;
  return (
    <div className="quiz-card">
      <div className="quiz-badges">
        <span className="qb game-mtt">토너먼트</span>
        {q.type && TYPE_INFO[q.type] && <span className="qb type">{TYPE_INFO[q.type].label}</span>}
        {q.level && <span className={`qb lv-${q.level}`}>{LEVEL_INFO[q.level].label}</span>}
      </div>
      <div className="quiz-sit">{situation(q)}</div>
      <div className="quiz-meta">
        <span>유효 스택 <b>{q.spot.stack}BB</b></span>
        <span>블라인드 0.5 / 1{q.ante ? ` · 앤티 ${q.ante}` : ''}</span>
      </div>
      <div className="quiz-table">
        <div className="quiz-felt">
          <div className="quiz-pot">팟 {fmtBB(pot)}BB</div>
          <div className="quiz-hero-cards">
            {q.hole.map((c) => <PCard key={c} card={c} w={54} />)}
          </div>
        </div>
        {q.seats.map((s, i) => {
          // hero at the bottom, others clockwise in acting order
          const k = (i - q.heroIdx + P) % P;
          const ang = Math.PI / 2 + (k * 2 * Math.PI) / P;
          const x = 50 + 44 * Math.cos(ang);
          const y = 50 + 41 * Math.sin(ang);
          return (
            <div key={i} className={`quiz-seat qs-${s.state}`} style={{ left: `${x}%`, top: `${y}%` }}>
              <b>{s.pos}</b>
              <span>{fmtBB(s.stack)}BB</span>
              {s.state === 'shove' && <i className="st st-shove">올인</i>}
              {s.state === 'folded' && <i className="st">폴드</i>}
              {s.state === 'hero' && <i className="st st-me">나</i>}
            </div>
          );
        })}
      </div>

      {answer && (
        <div className={`quiz-result ${ok ? 'ok' : 'bad'}`}>
          <div className="verdict">{ok ? '✅ 정답' : '❌ 오답'} · GTO: <b>{q.best === 'either' ? '둘 다 가능' : ACTION_LABEL[q.best]}</b></div>
          {(() => {
            const play = q.kind === 'open' ? 'shove' : 'call';
            const f = Number(range[CLASSES.indexOf(q.cls)] ?? 0) / 9;
            const freq: Record<string, number> = { fold: 1 - f, [play]: f };
            const evOf: Record<string, number> = { fold: 0, [play]: q.ev };
            const bestEv = Math.max(0, q.ev);
            return (
              <div className="gto-freq">
                {q.options.map((o) => {
                  const loss = bestEv - evOf[o]!;
                  return (
                    <div key={o} className={`gf ${o === answer ? 'mine' : ''}`}>
                      <span className="gf-l">{ACTION_LABEL[o]}{o === answer ? ' (내 선택)' : ''}</span>
                      <span className="gf-bar"><i className={o === 'fold' ? 'fold' : 'play'} style={{ width: `${Math.round(freq[o]! * 100)}%` }} /></span>
                      <span className="gf-v">GTO {Math.round(freq[o]! * 100)}%</span>
                      <span className={`gf-loss ${loss < 0.005 ? 'zero' : ''}`}>{loss < 0.005 ? '손실 없음' : `−${loss.toFixed(2)}BB`}</span>
                    </div>
                  );
                })}
              </div>
            );
          })()}
          <p>
            <b>{q.cls}</b>({q.cls.endsWith('s') ? '수딧' : q.cls.endsWith('o') ? '오프수트' : '포켓 페어'})로 {playLabel}하면{' '}
            <b className={q.ev > 0 ? 'pos' : 'neg'}>{q.ev > 0 ? '+' : ''}{q.ev.toFixed(2)}BB</b>, 폴드하면 0BB입니다.
            {q.ev > 0 ? ` ${playLabel}이 평균 ${q.ev.toFixed(2)}BB 이득입니다.` : ` ${playLabel}하면 평균 ${(-q.ev).toFixed(2)}BB 손해입니다.`}
          </p>
          <p className="muted">
            {q.kind === 'open'
              ? `${q.seats[q.heroIdx]!.pos} ${q.spot.stack}BB 올인 범위는 상위 ${pct(q.rangePct)}입니다.`
              : `${q.seats[q.shoverIdx!]!.pos}의 올인에 ${q.seats[q.heroIdx]!.pos}가 콜하는 범위는 상위 ${pct(q.rangePct)}입니다.`}{' '}
            아래 표에서 노란 테두리가 이 핸드입니다.
          </p>
          <RangeGrid range={range} highlight={q.cls} color={q.kind === 'open' ? 'shove' : 'call'} />
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ 13x13 range grid

function RangeGrid({ range, highlight, color }: { range: string; highlight?: string; color: 'shove' | 'call' }) {
  return (
    <div className={`range-grid ${color}`}>
      {GRID.flat().map((cls, i) => {
        const f = freqOf(range, CLASSES.indexOf(cls));
        return (
          <div key={cls} className={`rg ${cls === highlight ? 'hl' : ''}`} style={{ '--f': f } as React.CSSProperties} title={`${cls} ${Math.round(f * 100)}%`}>
            {cls}
          </div>
        );
      }).slice(0, 169)}
    </div>
  );
}

// ------------------------------------------------------------------ my quiz history

interface Attempt {
  id: string;
  createdAt: number;
  /** null = starred but not solved yet */
  correct: boolean | null;
  answer: QuizAction | null;
  quiz: Quiz;
}
interface Starred {
  no: number;
  starredAt: number;
  category: Category;
  last: boolean | null;
  answer: string | null;
  quiz: Quiz;
}
interface KindStat {
  kind: string;
  type: string | null;
  level: QuizLevel | null;
  n: number;
  ok: number;
  today: number;
  todayOk: number;
}

function QuizHistory({ D, onRetry }: { D: PushFoldData; onRetry: (cat: Category, q: unknown) => void }) {
  const [filter, setFilter] = useState<'all' | 'wrong' | 'right' | 'star'>('all');
  const [items, setItems] = useState<Attempt[] | null>(null);
  const [stats, setStats] = useState<KindStat[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [more, setMore] = useState(true);

  const load = useCallback(
    (before?: number): Promise<void> =>
      filter === 'star'
        ? api<{ stars: Starred[] }>('/study/stars').then((r) => {
            setItems(r.stars.map((x) => ({
              id: `star-${x.no}`, createdAt: x.starredAt, correct: x.last, answer: x.answer as QuizAction | null,
              quiz: { ...x.quiz, no: x.no } as Quiz,
            })));
            setMore(false);
          })
        : api<{ attempts: Attempt[]; stats: KindStat[] }>(`/study/attempts?filter=${filter}${before ? `&before=${before}` : ''}`).then((r) => {
        setItems((prev) => (before ? [...(prev ?? []), ...r.attempts] : r.attempts));
        setStats(r.stats);
        setMore(r.attempts.length === 50);
      }),
    [filter],
  );
  useEffect(() => {
    setItems(null);
    load().catch(() => setItems([]));
  }, [load]);

  const tot = stats.reduce((a, s) => a + s.n, 0);
  const ok = stats.reduce((a, s) => a + s.ok, 0);
  const today = stats.reduce((a, s) => a + s.today, 0);
  const todayOk = stats.reduce((a, s) => a + s.todayOk, 0);
  const byKind = (k: string) => stats.find((s) => s.kind === k);

  return (
    <div className="qhist">
      <div className="qhist-kpis">
        <div><span>전체</span><b>{tot ? Math.round((ok / tot) * 100) : 0}%</b><i>{ok}/{tot}문제</i></div>
        <div><span>최근 24시간</span><b>{today ? Math.round((todayOk / today) * 100) : 0}%</b><i>{todayOk}/{today}문제</i></div>
        {([['preflop', '프리플랍'], ['push', '올인 상황'], ['flopgto', '플랍 GTO'], ['post', '올인 EV']] as const).map(([k, label]) => {
          const rows = k === 'push' ? stats.filter((x) => x.kind === 'open' || x.kind === 'vsShove') : stats.filter((x) => x.kind === k);
          const s = rows.length ? { n: rows.reduce((t, x) => t + x.n, 0), ok: rows.reduce((t, x) => t + x.ok, 0) } : byKind('__none');
          return (
            <div key={k}>
              <span>{label}</span>
              <b>{s?.n ? Math.round((s.ok / s.n) * 100) : 0}%</b>
              <i>{s?.ok ?? 0}/{s?.n ?? 0}문제</i>
            </div>
          );
        })}
      </div>
      {tot > 0 && (
        <div className="qhist-break">
          <div>
            <b>유형별 정답률</b>
            {[
              ...(Object.keys(PF_SCENARIO_INFO) as PfScenario[]).map((t) => [t, PF_SCENARIO_INFO[t].label] as const),
              ...(Object.keys(TYPE_INFO) as QuizType[]).map((t) => [t, TYPE_INFO[t].label] as const),
              ...Object.entries(POST_LABELS),
              ['srp', '플랍 GTO · 싱글 레이즈 팟'] as const,
              ['3bet', '플랍 GTO · 3벳 팟'] as const,
            ].map(([t, label]) => {
              const rows = stats.filter((s) => s.type === t);
              const n = rows.reduce((a, s) => a + s.n, 0), k = rows.reduce((a, s) => a + s.ok, 0);
              return n ? <Bar key={t} label={label} n={n} ok={k} /> : null;
            })}
          </div>
          <div>
            <b>난이도별 정답률</b>
            {(Object.keys(LEVEL_INFO) as QuizLevel[]).map((l) => {
              const rows = stats.filter((s) => s.level === l);
              const n = rows.reduce((a, s) => a + s.n, 0), k = rows.reduce((a, s) => a + s.ok, 0);
              return n ? <Bar key={l} label={LEVEL_INFO[l].label} n={n} ok={k} /> : null;
            })}
          </div>
        </div>
      )}
      <div className="seg qhist-filter">
        <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>전체</button>
        <button className={filter === 'wrong' ? 'on' : ''} onClick={() => setFilter('wrong')}>틀린 문제</button>
        <button className={filter === 'right' ? 'on' : ''} onClick={() => setFilter('right')}>맞은 문제</button>
        <button className={filter === 'star' ? 'on' : ''} onClick={() => setFilter('star')}>⭐ 별표</button>
      </div>
      {items === null ? null : items.length === 0 ? (
        filter === 'star' ? (
          <div className="empty"><b>별표한 문제가 없습니다</b>문제 번호 옆 ☆를 누르면 여기에 모아 둘 수 있어요</div>
        ) : (
          <div className="empty"><b>{filter === 'wrong' ? '틀린 문제가 없습니다' : '아직 푼 문제가 없습니다'}</b>"문제 풀기"에서 시작하세요</div>
        )
      ) : (
        <div className="qhist-list">
          {items.map((a) => {
            const anyQ = a.quiz as unknown as { category?: string };
            if (anyQ.category === 'flopgto') {
              const fq = a.quiz as unknown as FlopGtoQuiz;
              const lab = (k: string | null) => (k ? fq.options.find((o) => o.key === k)?.label.split(' (')[0] ?? k : '아직 안 풂');
              return (
                <div key={a.id} className={`qrow ${a.correct === null ? 'new' : a.correct ? 'ok' : 'bad'}`}>
                  <div className="qrow-top">
                    <button className="qrow-head" onClick={() => setOpen(open === a.id ? null : a.id)}>
                      <span className="mark">{a.correct === null ? '⭐' : a.correct ? '✅' : '❌'}</span>
                      <span className="cards">{fq.hole.map((c) => <PCard key={c} card={c} w={24} />)}</span>
                      <span className="what">
                        <b>{(fq as { no?: number }).no ? `#${(fq as { no?: number }).no} · ` : ''}{flopTitle(fq)}</b>
                        <i><span className="nw">내 답 {lab(a.answer)}</span> / <span className="nw">솔버 {lab(fq.best)}</span></i>
                      </span>
                      <span className="when">{timeAgo(a.createdAt)}</span>
                    </button>
                    <StarButton small no={(fq as { no?: number }).no} />
                  </div>
                  {open === a.id && (
                    <div className="qrow-body">
                      <FlopGtoCard quiz={fq} answer={a.answer} />
                      <button className="btn btn-block" onClick={() => onRetry('flopgto', a.quiz)}>{a.correct === null ? '이 문제 풀기' : '이 문제 다시 풀기'}</button>
                    </div>
                  )}
                </div>
              );
            }
            if (anyQ.category === 'preflop' || anyQ.category === 'post') {
              const pq = a.quiz as unknown as PfQuiz;
              const cat = anyQ.category as Category;
              const pf = cat === 'preflop';
              const optLabel = (k: string) => (pf ? pq.options.find((o) => o.key === k)?.label ?? k : ({ call: '콜', fold: '폴드' } as Record<string, string>)[k] ?? k);
              return (
                <div key={a.id} className={`qrow ${a.correct === null ? 'new' : a.correct ? 'ok' : 'bad'}`}>
                  <div className="qrow-top">
                <button className="qrow-head" onClick={() => setOpen(open === a.id ? null : a.id)}>
                    <span className="mark">{a.correct === null ? '⭐' : a.correct ? '✅' : '❌'}</span>
                    <span className="cards">{pq.hole.map((c) => <PCard key={c} card={c} w={24} />)}</span>
                    <span className="what">
                      <b>{(a.quiz as { no?: number }).no ? `#${(a.quiz as { no?: number }).no} · ` : ''}{pf ? `${pq.game === 'mtt' ? '토너' : '캐시'} · ${pq.players}명 · ${pq.stack}BB · ${pq.hero} · ${PF_SCENARIO_INFO[pq.scenario].label}` : postTitle(a.quiz)}</b>
                      <i><span className="nw">내 답 {a.answer ? optLabel(a.answer) : '아직 안 풂'}</span> / <span className="nw">{pf ? 'GTO' : 'EV 정답'} {optLabel(pq.best)}</span></i>
                    </span>
                    <span className="when">{timeAgo(a.createdAt)}</span>
                  </button>
                  <StarButton small no={(a.quiz as { no?: number }).no} />
                  </div>
                  {open === a.id && (
                    <div className="qrow-body">
                      {pf ? <PfQuizCard quiz={pq} answer={a.answer} /> : <PostCardSlot quiz={a.quiz} answer={a.answer} />}
                      <button className="btn btn-block" onClick={() => onRetry(cat, a.quiz)}>{a.correct === null ? '이 문제 풀기' : '이 문제 다시 풀기'}</button>
                    </div>
                  )}
                </div>
              );
            }
            const q = a.quiz;
            const hero = q.seats[q.heroIdx]!;
            return (
              <div key={a.id} className={`qrow ${a.correct === null ? 'new' : a.correct ? 'ok' : 'bad'}`}>
                <div className="qrow-top">
                <button className="qrow-head" onClick={() => setOpen(open === a.id ? null : a.id)}>
                  <span className="mark">{a.correct === null ? '⭐' : a.correct ? '✅' : '❌'}</span>
                  <span className="cards">{q.hole.map((c) => <PCard key={c} card={c} w={24} />)}</span>
                  <span className="what">
                    <b>{(q as { no?: number }).no ? `#${(q as { no?: number }).no} · ` : ''}{q.spot.players}명 · {q.spot.stack}BB · {hero.pos}{q.type && TYPE_INFO[q.type] ? ` · ${TYPE_INFO[q.type].label}` : ''}{q.level ? ` · ${LEVEL_INFO[q.level].label}` : ''}</b>
                    <i>{q.kind === 'open' ? '먼저 올인/폴드' : `${q.seats[q.shoverIdx!]!.pos} 올인에 대응`} · <span className="nw">내 답 {a.answer ? ACTION_LABEL[a.answer] : '아직 안 풂'}</span> / <span className="nw">GTO {q.best === 'either' ? '둘 다' : ACTION_LABEL[q.best]}</span></i>
                  </span>
                  <span className="when">{timeAgo(a.createdAt)}</span>
                </button>
                <StarButton small no={(q as { no?: number }).no} />
                </div>
                {open === a.id && (
                  <div className="qrow-body">
                    <QuizCard quiz={q} answer={a.answer} D={D} />
                    <button className="btn btn-block" onClick={() => onRetry('push', q)}>{a.correct === null ? '이 문제 풀기' : '이 문제 다시 풀기'}</button>
                  </div>
                )}
              </div>
            );
          })}
          {more && <button className="btn btn-block btn-ghost" onClick={() => load(items[items.length - 1]!.createdAt)}>더 보기</button>}
        </div>
      )}
    </div>
  );
}

function Bar({ label, n, ok }: { label: string; n: number; ok: number }) {
  const r = ok / n;
  return (
    <div className="qbar">
      <span className="l">{label}</span>
      <span className="track"><i style={{ width: `${r * 100}%` }} /></span>
      <span className="v">{Math.round(r * 100)}% <em>({ok}/{n})</em></span>
    </div>
  );
}

// ------------------------------------------------------------------ real hand review

const ACT_KO: Record<string, string> = { fold: '폴드', shove: '올인', call: '콜', raise: '레이즈', limp: '림프' };
const BEST_KO: Record<string, string> = { fold: '폴드', shove: '올인', call: '콜', either: '둘 다 가능' };

function RealReview({ D, E }: { D: PushFoldData; E: Equity }) {
  const { me } = useAuth();
  const [hands, setHands] = useState<PreflopHand[] | null>(null);
  useEffect(() => {
    api<{ hands: PreflopHand[] }>('/history/preflop?limit=300').then((r) => setHands(r.hands)).catch(() => setHands([]));
  }, []);
  const graded = useMemo(() => {
    if (!hands || !me) return [];
    return hands.map((h) => ({ h, r: reviewHand(D, E, h, me.id) })).filter((x): x is { h: PreflopHand; r: Extract<Review, { ok: true }> } => x.r.ok);
  }, [hands, me, D, E]);

  if (!hands) return <div className="empty">불러오는 중…</div>;
  const ok = graded.filter((g) => g.r.verdict !== 'wrong').length;
  const wrongs = graded.filter((g) => g.r.verdict === 'wrong');
  const loose = wrongs.filter((g) => g.r.action !== 'fold').length;
  return (
    <div className="review">
      <div className="qhist-kpis">
        <div><span>분석된 핸드</span><b>{graded.length}</b><i>최근 {hands.length}핸드 중 20BB 이하 결정</i></div>
        <div><span>GTO 일치</span><b>{graded.length ? Math.round((ok / graded.length) * 100) : 0}%</b><i>{ok}/{graded.length}</i></div>
        <div><span>너무 느슨</span><b>{loose}</b><i>폴드가 정답인데 플레이</i></div>
        <div><span>너무 타이트</span><b>{wrongs.length - loose}</b><i>플레이가 정답인데 폴드</i></div>
      </div>
      {graded.length === 0 ? (
        <div className="empty">
          <b>아직 분석할 핸드가 없습니다</b>
          스택이 20BB 이하일 때 먼저 올인/폴드하거나 올인에 콜/폴드한 핸드만 GTO와 비교합니다 (토너먼트 후반에 많이 나옵니다)
        </div>
      ) : (
        <div className="qhist-list">
          {graded.map(({ h, r }) => (
            <Link key={h.id} to={`/history/${h.id}`} className={`qrow-head review-row ${r.verdict === 'wrong' ? 'bad' : 'ok'}`}>
              <span className="mark">{r.verdict === 'wrong' ? '❌' : r.verdict === 'close' ? '🟡' : '✅'}</span>
              <span className="cards">{h.hole.map((c) => <PCard key={c} card={c} w={24} />)}</span>
              <span className="what">
                <b>{r.spot.players}명 · {r.spot.stack}BB · {r.pos}{r.kind === 'vsShove' ? ` vs ${r.shoverPos} 올인` : ' 먼저 액션'}</b>
                <i>
                  내 선택 {ACT_KO[r.action]} / GTO {BEST_KO[r.best]} ({r.ev > 0 ? '+' : ''}{r.ev.toFixed(2)}BB)
                  {!r.exact && ' · 스택 차이로 근사'}
                  {r.note && ` · ${r.note}`}
                </i>
              </span>
              <span className="when">{timeAgo(h.endedAt)}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ chart browser

function ChartView({ D }: { D: PushFoldData }) {
  const [players, setPlayers] = useState(6);
  const [stack, setStack] = useState(10);
  const [anteIdx, setAnteIdx] = useState(0);
  const [mode, setMode] = useState<'open' | 'call'>('open');
  const [pos, setPos] = useState(0);
  const [shover, setShover] = useState(0);
  const names = positionNames(players);
  const d = D.data[spotKey({ anteIdx, players, stack })];
  const heroMax = mode === 'open' ? players - 2 : players - 1;
  const p = Math.min(pos, heroMax);
  const sh = Math.min(shover, players - 2);
  const caller = mode === 'call' ? Math.max(p, sh + 1) : p;
  const range = !d ? null : mode === 'open' ? d.p[p] : d.c[`${sh}-${caller}`];

  return (
    <div className="chartview">
      <div className="cv-controls">
        <label className="field"><span>인원</span>
          <select className="input input-sm" value={players} onChange={(e) => setPlayers(Number(e.target.value))}>
            {D.players.map((n) => <option key={n} value={n}>{n}명</option>)}
          </select>
        </label>
        <label className="field"><span>앤티</span>
          <select className="input input-sm" value={anteIdx} onChange={(e) => setAnteIdx(Number(e.target.value))}>
            <option value={0}>없음</option>
            <option value={1}>있음 (0.125BB)</option>
          </select>
        </label>
        <label className="field cv-stack"><span>유효 스택 <b>{stack}BB</b></span>
          <input type="range" min={2} max={20} value={stack} onChange={(e) => setStack(Number(e.target.value))} />
        </label>
      </div>
      <div className="seg">
        <button className={mode === 'open' ? 'on' : ''} onClick={() => setMode('open')}>먼저 올인</button>
        <button className={mode === 'call' ? 'on' : ''} onClick={() => setMode('call')}>올인에 콜</button>
      </div>
      {<>
      {mode === 'call' && (
        <div className="cv-pos">
          <span>올인한 자리</span>
          {names.slice(0, -1).map((n, i) => (
            <button key={n} className={`pill-btn ${sh === i ? 'on' : ''}`} onClick={() => setShover(i)}>{n}</button>
          ))}
        </div>
      )}
      <div className="cv-pos">
        <span>{mode === 'open' ? '내 자리' : '콜하는 자리'}</span>
        {names.map((n, i) =>
          (mode === 'open' ? i <= players - 2 : i > sh) ? (
            <button key={n} className={`pill-btn ${(mode === 'open' ? p : caller) === i ? 'on' : ''}`} onClick={() => setPos(i)}>{n}</button>
          ) : null,
        )}
      </div>
      {range && (
        <>
          <div className="cv-sum">
            {mode === 'open' ? `${names[p]} ${stack}BB 올인 범위` : `${names[sh]} 올인 → ${names[caller]} 콜 범위`}: <b>상위 {pct(rangePct(range))}</b>
          </div>
          <RangeGrid range={range} color={mode === 'open' ? 'shove' : 'call'} />
          <p className="muted cv-note">색이 진할수록 그 핸드를 올인/콜하는 빈도가 높습니다. 칩 EV 기준이며, 올인에는 최대 한 명만 콜한다고 가정한 표준 근사 모델입니다.</p>
        </>
      )}
      </>}
    </div>
  );
}
