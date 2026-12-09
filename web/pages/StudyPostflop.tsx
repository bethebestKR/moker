// Flop / turn / river: facing an all-in, is calling +EV against the stated range? (exact equity)
import { useEffect, useState } from 'react';
import { api } from '../api';
import { PCard } from '../components/Card';
import { LEVEL_INFO, type QuizLevel } from '../../src/shared/quiz';
import { ProblemBar, useNumbered } from './studyProblems';
import {
  POST_TYPE_INFO, STREET_LABEL, generatePostflopQuiz,
  type PostFilter, type PostQuiz, type PostType, type Street,
} from '../../src/shared/postflop';

const f1 = (x: number) => (Math.round(x * 10) / 10).toString();
const pc = (x: number) => `${(x * 100).toFixed(1)}%`;
const ANSWER_LABEL: Record<string, string> = { call: '콜', fold: '폴드' };

export const POST_LABELS: Record<string, string> = Object.fromEntries(
  (Object.keys(POST_TYPE_INFO) as PostType[]).map((t) => [t, POST_TYPE_INFO[t].label]),
);
export const postTitle = (raw: unknown) => {
  const q = raw as PostQuiz;
  return `${STREET_LABEL[q.street]} · ${q.heroPos} vs ${q.villainPos} · ${POST_TYPE_INFO[q.type]?.label ?? ''}`;
};

/** The quiz without the per-combo lists (kept small for storage). */
const slim = (q: PostQuiz): PostQuiz => ({ ...q, villainRange: q.villainRange.map(({ label, combos }) => ({ label, combos }) as PostQuiz['villainRange'][number]) });

export function PostCard({ quiz: q, answer }: { quiz: PostQuiz; answer: string | null }) {
  const ok = answer ? answer === q.best : null;
  const total = q.villainRange.reduce((t, p) => t + p.combos, 0);
  return (
    <div className="quiz-card post-card">
      <div className="quiz-badges">
        <span className="qb type">{POST_TYPE_INFO[q.type].label}</span>
        <span className="qb">{STREET_LABEL[q.street]}</span>
        <span className={`qb lv-${q.level}`}>{LEVEL_INFO[q.level].label}</span>
      </div>
      <div className="quiz-sit">{q.villainPos}가 {STREET_LABEL[q.street]}에서 {f1(q.bet)}BB 올인 · {q.heroPos}의 나는 콜? 폴드?</div>
      <ol className="post-story">
        {q.story.map((l, i) => (
          <li key={i}><b>{l.street === 'preflop' ? '프리플랍' : STREET_LABEL[l.street as Street]}</b> {l.text}</li>
        ))}
      </ol>
      <div className="post-felt">
        <div className="post-board">{q.board.map((c) => <PCard key={c} card={c} w={46} />)}</div>
        <div className="post-pot">팟 <b>{f1(q.pot)}BB</b> + 상대 올인 <b>{f1(q.bet)}BB</b></div>
        <div className="post-hole">{q.hole.map((c) => <PCard key={c} card={c} w={54} />)}<span>내 핸드</span></div>
      </div>
      <div className="post-range">
        <b>상대 범위 (이렇게 플레이하는 핸드, 총 {total}콤보)</b>
        <div>
          {q.villainRange.map((p) => (
            <span key={p.label}>{p.label} <em>{p.combos}</em></span>
          ))}
        </div>
      </div>
      {answer && (
        <div className={`quiz-result ${ok ? 'ok' : 'bad'}`}>
          <div className="verdict">{ok ? '✅ 정답' : '❌ 오답'} · 정답: <b>{ANSWER_LABEL[q.best]}</b></div>
          <div className="post-math">
            <div><span>내 에퀴티 (상대 범위 대비)</span><b>{pc(q.equity)}</b></div>
            <div><span>콜에 필요한 에퀴티</span><b>{pc(q.needed)}</b></div>
            <div><span>콜의 EV (폴드 대비)</span><b className={q.ev > 0 ? 'pos' : 'neg'}>{q.ev > 0 ? '+' : ''}{q.ev.toFixed(2)}BB</b></div>
          </div>
          <p>
            콜하려면 {f1(q.bet)}BB를 내고 {f1(q.pot + 2 * q.bet)}BB 팟을 다툽니다. 필요한 에퀴티는 {f1(q.bet)} ÷ {f1(q.pot + 2 * q.bet)} = {pc(q.needed)}이고,
            위 범위를 상대로 실제 에퀴티는 {pc(q.equity)}이므로 {q.best === 'call' ? '콜이 이득' : '폴드가 이득'}입니다.
          </p>
          <p className="muted">남은 카드를 모두 계산한 정확한 값입니다. GTO가 아니라 "상대 범위가 위와 같다면"을 전제로 한 EV입니다.</p>
        </div>
      )}
    </div>
  );
}

interface Score { n: number; ok: number; streak: number; best: number }

export function PostflopPlay({ retry, clearRetry }: { retry: unknown; clearRetry: () => void }) {
  const [filter, setFilter] = useState<PostFilter>(() => {
    try { return JSON.parse(localStorage.getItem('moker_post_filter') ?? '{}'); } catch { return {}; }
  });
  const [show, setShow] = useState(false);
  const [msg, setMsg] = useState('');
  const make = (f: PostFilter): PostQuiz => {
    try {
      setMsg('');
      return generatePostflopQuiz(Math.random, f);
    } catch (e) {
      setMsg((e as Error).message);
      return generatePostflopQuiz();
    }
  };
  const [quiz, setQuiz] = useState<PostQuiz>(() => (retry as PostQuiz) ?? make(filter));
  useNumbered('post', quiz, setQuiz, slim);
  const [answer, setAnswer] = useState<string | null>(null);
  const [score, setScore] = useState<Score>(() => {
    try { return JSON.parse(localStorage.getItem('moker_post_score') ?? '') as Score; } catch { return { n: 0, ok: 0, streak: 0, best: 0 }; }
  });
  useEffect(() => {
    if (retry) { setQuiz(retry as PostQuiz); setAnswer(null); }
  }, [retry]);

  const choose = (a: string) => {
    if (answer) return;
    setAnswer(a);
    const ok = a === quiz.best;
    const s = { n: score.n + 1, ok: score.ok + (ok ? 1 : 0), streak: ok ? score.streak + 1 : 0, best: score.best };
    s.best = Math.max(s.best, s.streak);
    setScore(s);
    localStorage.setItem('moker_post_score', JSON.stringify(s));
    try { navigator.vibrate?.(ok ? 20 : [40, 60, 40]); } catch {}
    api('/study/attempts', { quiz: slim(quiz), answer: a }).catch(() => {});
  };
  const change = (f: PostFilter) => {
    setFilter(f);
    localStorage.setItem('moker_post_filter', JSON.stringify(f));
    clearRetry();
    setQuiz(make(f));
    setAnswer(null);
  };
  const tog = <T,>(arr: T[] | undefined, v: T) => (arr?.includes(v) ? arr.filter((x) => x !== v) : [...(arr ?? []), v]);
  const row = <T extends string>(title: string, key: keyof PostFilter, entries: [T, string][]) => (
    <div className="qf-row">
      <span className="qf-title">{title}</span>
      <button className={`pill-btn ${!(filter[key] as T[] | undefined)?.length ? 'on' : ''}`} onClick={() => change({ ...filter, [key]: [] })}>전체</button>
      {entries.map(([v, l]) => (
        <button key={v} className={`pill-btn ${(filter[key] as T[] | undefined)?.includes(v) ? 'on' : ''}`} onClick={() => change({ ...filter, [key]: tog(filter[key] as T[] | undefined, v) })}>{l}</button>
      ))}
    </div>
  );

  return (
    <div className="quiz">
      <div className="quiz-score">
        <span>정답률 <b>{score.n ? Math.round((score.ok / score.n) * 100) : 0}%</b> ({score.ok}/{score.n})</span>
        <span>연속 <b>{score.streak}</b></span>
        <span>최고 연속 <b>{score.best}</b></span>
        <button className="btn btn-sm qf-toggle" onClick={() => setShow((v) => !v)}>⚙ 문제 설정</button>
      </div>
      {show && (
        <div className="quiz-filter">
          {row<Street>('스트리트', 'streets', (['flop', 'turn', 'river'] as Street[]).map((s) => [s, STREET_LABEL[s]]))}
          {row<PostType>('유형', 'types', (Object.keys(POST_TYPE_INFO) as PostType[]).map((t) => [t, POST_TYPE_INFO[t].label]))}
          {row<QuizLevel>('난이도', 'levels', (['easy', 'normal', 'hard'] as QuizLevel[]).map((l) => [l, LEVEL_INFO[l].label]))}
        </div>
      )}
      {msg && <div className="pf-msg">{msg}</div>}
      <ProblemBar no={(quiz as { no?: number }).no} answered={!!answer} label={`${STREET_LABEL[quiz.street]} · ${POST_TYPE_INFO[quiz.type].label}`} />
      <PostCard quiz={quiz} answer={answer} />
      {!answer ? (
        <div className="quiz-options">
          <button className="btn btn-lg" onClick={() => choose('fold')}>폴드</button>
          <button className="btn btn-lg btn-green" onClick={() => choose('call')}>콜</button>
        </div>
      ) : (
        <button className="btn btn-lg btn-block btn-primary quiz-next" onClick={() => { clearRetry(); setQuiz(make(filter)); setAnswer(null); window.scrollTo({ top: 0 }); }}>
          다음 문제 →
        </button>
      )}
    </div>
  );
}
