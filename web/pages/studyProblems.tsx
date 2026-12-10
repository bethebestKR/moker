// Numbered problems: every problem shown gets a number ("#123") that friends can share and open directly.
import { useEffect, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react';
import { api } from '../api';

export type Category = 'push' | 'preflop' | 'post' | 'flopgto';
export interface ProblemInfo {
  no: number;
  category: Category;
  solvers: number;
  correct: number;
  who: { username: string; correct: number; answer: string; at: number }[];
  quiz: unknown;
}

/** Give a freshly generated problem its number (stored server-side so anyone can open it later). */
export function useNumbered<T extends object>(
  cat: Category,
  quiz: T | null,
  setQuiz: Dispatch<SetStateAction<T | null>> | Dispatch<SetStateAction<T>>,
  toStore: (q: T) => unknown = (q) => q,
) {
  useEffect(() => {
    if (!quiz || (quiz as { no?: number }).no) return;
    let live = true;
    api<{ no: number }>('/study/problems', { category: cat, quiz: toStore(quiz) })
      .then((r) => {
        if (live) (setQuiz as Dispatch<SetStateAction<T>>)((cur) => (cur === quiz ? ({ ...quiz, no: r.no } as T) : cur));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [quiz]); // eslint-disable-line react-hooks/exhaustive-deps
}

// ------------------------------------------------------------------ stars (shared across every star button)

let starSet: Set<number> | null = null;
let starLoad: Promise<void> | null = null;
const starSubs = new Set<() => void>();
const emitStars = () => starSubs.forEach((f) => f());
function loadStars() {
  starLoad ??= api<{ nos: number[] }>('/study/stars?ids=1')
    .then((r) => { starSet = new Set(r.nos); emitStars(); })
    .catch(() => { starLoad = null; });
  return starLoad;
}
/** Is problem `no` starred? (null while loading) */
export function useStar(no?: number): boolean | null {
  const v = useSyncExternalStore(
    (f) => { starSubs.add(f); return () => starSubs.delete(f); },
    () => (starSet && no ? starSet.has(no) : null),
  );
  useEffect(() => { if (no && !starSet) loadStars(); }, [no]);
  return v;
}
export async function toggleStar(no: number, on: boolean) {
  await loadStars();
  const prev = new Set(starSet ?? []);
  starSet = new Set(prev);
  if (on) starSet.add(no); else starSet.delete(no);
  emitStars(); // optimistic
  try {
    await api(`/study/stars/${no}`, undefined, on ? 'PUT' : 'DELETE');
  } catch (e) {
    starSet = prev;
    emitStars();
    throw e;
  }
}

/** ☆ / ★ toggle for a numbered problem. */
export function StarButton({ no, small }: { no?: number; small?: boolean }) {
  const on = useStar(no);
  const [busy, setBusy] = useState(false);
  if (!no) return null;
  return (
    <button
      type="button"
      className={`pstar ${on ? 'on' : ''} ${small ? 'sm' : ''}`}
      aria-pressed={!!on}
      aria-label={on ? '별표 해제' : '별표 달기'}
      title={on ? '별표 해제' : '별표 달기 (내 기록 → 별표에서 다시 보기)'}
      disabled={busy || on === null}
      onClick={(e) => {
        e.stopPropagation();
        setBusy(true);
        toggleStar(no, !on).catch(() => {}).finally(() => setBusy(false));
      }}
    >
      {on ? '★' : '☆'}
    </button>
  );
}

export const problemLink = (no: number) => `${location.origin}/study?p=${no}`;

/** "#123" tag with a share button, plus (after answering) who else solved it. */
export function ProblemBar({ no, answered, label }: { no?: number; answered: boolean; label: string }) {
  const [info, setInfo] = useState<ProblemInfo | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setInfo(null);
    if (!no || !answered) return;
    // the attempt is posted at the same moment; give it a beat so it is counted
    const t = setTimeout(() => api<ProblemInfo>(`/study/problems/${no}`).then(setInfo).catch(() => {}), 500);
    return () => clearTimeout(t);
  }, [no, answered]);
  const share = async () => {
    if (!no) return;
    const text = `모커 포커 공부 ${label} #${no} 풀어봐!`;
    try {
      if (navigator.share) await navigator.share({ text, url: problemLink(no) });
      else {
        await navigator.clipboard.writeText(`${text} ${problemLink(no)}`);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }
    } catch {}
  };
  return (
    <div className="pbar">
      <span className="pno">{no ? `#${no}` : '#…'}</span>
      <span className="plabel">{label}</span>
      <StarButton no={no} />
      {no && <button className="btn btn-sm pshare" onClick={share}>{copied ? '복사됨 ✓' : '공유'}</button>}
      {info && (
        <div className="pwho">
          <b>{info.solvers}명 풀이 · 정답률 {info.solvers ? Math.round((info.correct / info.solvers) * 100) : 0}%</b>
          <span>
            {info.who.map((w) => (
              <i key={w.username} className={w.correct ? 'ok' : 'bad'}>{w.correct ? '✅' : '❌'} {w.username}</i>
            ))}
          </span>
        </div>
      )}
    </div>
  );
}

/** "Go to problem #___" box. */
export function JumpToProblem({ onOpen }: { onOpen: (p: ProblemInfo) => void }) {
  const [v, setV] = useState('');
  const [err, setErr] = useState('');
  const go = async () => {
    const no = Number(v.replace(/[^\d]/g, ''));
    if (!no) return;
    setErr('');
    try {
      onOpen(await api<ProblemInfo>(`/study/problems/${no}`));
      setV('');
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <form className="pjump" onSubmit={(e) => { e.preventDefault(); go(); }}>
      <span>문제 번호로 바로 가기</span>
      <div>
        <input className="input input-sm" inputMode="numeric" placeholder="# 번호" value={v} onChange={(e) => setV(e.target.value)} />
        <button className="btn btn-sm btn-primary" disabled={!v.trim()}>이동</button>
      </div>
      {err && <em>{err}</em>}
    </form>
  );
}
