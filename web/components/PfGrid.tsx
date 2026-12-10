import { useEffect, useState } from 'react';
import { api } from '../api';
import { startingGrid } from '../../src/shared/stats';
import { CLASSES, comboCount } from '../../src/shared/pushfold';
import { REFERENCE_CHARTS as RFI_REF, handFreqs, type PfAction, type PfChart } from '../../src/shared/preflop';
import { buildRefCharts } from '../../src/shared/refCharts';

const REFERENCE_CHARTS: PfChart[] = [...RFI_REF, ...buildRefCharts()];

const GRID = startingGrid();

export const ACTION_COLOR: Record<PfAction, string> = {
  fold: '#2b3558',
  check: '#3a4a7a',
  limp: '#2bb3a3',
  call: '#22b46e',
  raise: '#e5383b',
  '3bet': '#e5383b',
  '4bet': '#b5179e',
  allin: '#8b0f2e',
};
/** Raise sizes of the same action get slightly different shades. */
function colorFor(c: PfChart, key: string, a: PfAction): string {
  const same = c.actions.filter((x) => x.a === a);
  if (same.length < 2) return ACTION_COLOR[a];
  const i = same.findIndex((x) => (x.size ? `${x.a}:${x.size}` : x.a) === key);
  return i === 0 ? ACTION_COLOR[a] : i === 1 ? '#f28c38' : '#f6c453';
}

/** Overall frequency of each action across all 1326 combos. */
export function actionTotals(c: PfChart) {
  const tot = new Map<string, { label: string; a: PfAction; combos: number }>();
  CLASSES.forEach((cls, h) => {
    for (const o of handFreqs(c, h)) {
      const t = tot.get(o.key) ?? { label: o.label, a: o.a, combos: 0 };
      t.combos += o.f * comboCount(cls);
      tot.set(o.key, t);
    }
  });
  return [...tot.entries()].map(([key, v]) => ({ key, ...v, pct: v.combos / 1326 }));
}

/** 13x13 grid; every cell is split into coloured bands by action frequency (fold on the right). */
export function PfGrid({ chart, highlight, onPick }: { chart: PfChart; highlight?: string; onPick?: (cls: string) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const shown = hover ?? highlight ?? null;
  const detail = shown ? handFreqs(chart, CLASSES.indexOf(shown)) : null;
  return (
    <div className="pfgrid-wrap">
      <div className="pfgrid">
        {GRID.flat().map((cls) => {
          const fr = handFreqs(chart, CLASSES.indexOf(cls));
          const order = [...fr.slice(1), fr[0]!]; // actions first, fold last
          let acc = 0;
          const stops = order
            .filter((o) => o.f > 0)
            .map((o) => {
              const col = o.key === 'fold' ? ACTION_COLOR[o.a] : colorFor(chart, o.key, o.a);
              const s = `${col} ${acc * 100}% ${(acc + o.f) * 100}%`;
              acc += o.f;
              return s;
            });
          return (
            <div
              key={cls}
              className={`pfc ${cls === highlight ? 'hl' : ''}`}
              style={{ background: `linear-gradient(90deg, ${stops.join(', ')})` }}
              onMouseEnter={() => setHover(cls)}
              onMouseLeave={() => setHover(null)}
              onClick={() => { setHover(cls); onPick?.(cls); }}
            >
              {cls}
            </div>
          );
        })}
      </div>
      <div className="pf-detail">
        {detail ? (
          <>
            <b>{shown}</b>
            {detail.map((o) => (
              <span key={o.key}>
                <i style={{ background: o.key === 'fold' ? ACTION_COLOR[o.a] : colorFor(chart, o.key, o.a) }} />
                {o.label} {Math.round(o.f * 100)}%
              </span>
            ))}
          </>
        ) : (
          <span className="muted">칸을 누르면 그 핸드의 액션별 비율이 보입니다</span>
        )}
      </div>
    </div>
  );
}

export function PfLegend({ chart }: { chart: PfChart }) {
  const tot = actionTotals(chart);
  const order = [...tot.filter((t) => t.key !== 'fold'), ...tot.filter((t) => t.key === 'fold')];
  return (
    <div className="pf-legend">
      {order.map((t) => (
        <span key={t.key}>
          <i style={{ background: t.key === 'fold' ? ACTION_COLOR[t.a] : colorFor(chart, t.key, t.a) }} />
          {t.label} <b>{(t.pct * 100).toFixed(1)}%</b>
        </span>
      ))}
    </div>
  );
}

let modelCache: Promise<PfChart[]> | null = null;
function loadModel(): Promise<PfChart[]> {
  const get = (u: string) =>
    fetch(u)
      .then((r) => (r.ok ? (r.json() as Promise<PfChart[]>) : []))
      .catch(() => [] as PfChart[]);
  modelCache ??= Promise.all(
    ['/charts/rangeconverter-6max-100bb.json', '/charts/preflop-model.json', '/charts/preflop-model-stacks.json'].map(get),
  ).then((l) => l.flat());
  return modelCache;
}

/** Imported charts plus the built-in reference charts for spots that have no imported chart. */
export function usePfCharts() {
  const [charts, setCharts] = useState<PfChart[] | null>(null);
  const [error, setError] = useState('');
  const load = async () => {
    // imported solver charts (D1) + our approximate-model charts + public reference charts, all kept side by side
    const [db, model] = await Promise.all([
      api<{ charts: PfChart[] }>('/study/charts').then((r) => r.charts).catch((e) => (setError((e as Error).message), [] as PfChart[])),
      loadModel(),
    ]);
    setCharts([...db, ...model, ...REFERENCE_CHARTS]);
  };
  useEffect(() => {
    load();
  }, []);
  return { charts, error, reload: load };
}
