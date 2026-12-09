import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';

/* ------------------------------------------------------------------ palette
 * Dark-only chart palette (dataviz reference palette, dark column), validated with
 * scripts/validate_palette.js against the panel surface #151b30:
 *  - categorical 8 slots (adjacent): ALL PASS, worst CVD ΔE 10.1, normal-vision ΔE 21.1, all >= 3:1
 *  - ordinal ramp (5 steps):          ALL PASS, light-end 2.43:1
 */
export const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
export const ORDINAL5 = ['#1757ac', '#2370cd', '#338ced', '#6aabf1', '#b6d5f8'];
/** labels inside fills: white, except near-black on the light steps */
export const inkOn = (hex: string) => (['#6aabf1', '#b6d5f8', '#84b9f3', '#9dc8f7', '#cce3fd'].includes(hex) ? '#0b0b0b' : '#ffffff');

// sequential blue, dark mode: anchor flips, low = dark (near surface), high = light
const SEQ = ['#0e3d7e', '#0f4a96', '#1757ac', '#1b64be', '#2370cd', '#257de0', '#338ced', '#519ced', '#6aabf1', '#84b9f3', '#9dc8f7', '#b6d5f8', '#cce3fd'];
const NEUTRAL = '#383838';
// diverging blue <-> red, gray midpoint; each arm runs from the neutral to its documented dark-slot hue
const POS_ARM = ['#383838', '#338ced'];
const NEG_ARM = ['#383838', '#eb6263'];

const hex2rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lerpHex = (a: string, b: string, t: number) => {
  const A = hex2rgb(a);
  const B = hex2rgb(b);
  return (
    '#' +
    A.map((v, i) =>
      Math.round(v + (B[i] - v) * t)
        .toString(16)
        .padStart(2, '0'),
    ).join('')
  );
};
const ramp = (steps: string[], t: number) => {
  const x = Math.max(0, Math.min(1, t)) * (steps.length - 1);
  const i = Math.min(steps.length - 2, Math.floor(x));
  return lerpHex(steps[i], steps[i + 1], x - i);
};
const lum = (h: string) => {
  const [r, g, b] = hex2rgb(h).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** text color for a label sitting on an arbitrary fill */
export const inkFor = (fill: string) => (lum(fill) > 0.32 ? '#0b0b0b' : '#ffffff');

/** sequential color for t in 0..1 */
export const seqColor = (t: number) => ramp(SEQ, t);
/** diverging color for v in -1..1 (blue = positive, red = negative, gray midpoint) */
export const divColor = (v: number) => (v === 0 ? NEUTRAL : v > 0 ? ramp(POS_ARM, v) : ramp(NEG_ARM, -v));
export const SEQ_GRADIENT = `linear-gradient(90deg, ${SEQ.join(',')})`;
export const DIV_GRADIENT = `linear-gradient(90deg, ${[...NEG_ARM].reverse().join(',')}, ${POS_ARM.slice(1).join(',')})`;

/* ------------------------------------------------------------------ format helpers */
export const pct = (n: number, d: number, digits = 1) => (d > 0 ? ((n / d) * 100).toFixed(digits) + '%' : '–');
export const safeDiv = (n: number, d: number) => (d > 0 ? n / d : 0);

/* ------------------------------------------------------------------ tooltip */
type TipState = { x: number; y: number; content: ReactNode } | null;
interface TipApi {
  show: (x: number, y: number, content: ReactNode) => void;
  hide: () => void;
}
const TipCtx = createContext<TipApi>({ show: () => {}, hide: () => {} });

export function TipProvider({ children }: { children: ReactNode }) {
  const [tip, setTip] = useState<TipState>(null);
  const show = useCallback((x: number, y: number, content: ReactNode) => setTip({ x, y, content }), []);
  const hide = useCallback(() => setTip(null), []);
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1000;
  return (
    <TipCtx.Provider value={{ show, hide }}>
      {children}
      {tip && (
        <div
          className="viz-tip"
          role="tooltip"
          style={{
            left: Math.min(Math.max(8, tip.x + 14), vw - 228),
            top: Math.max(8, tip.y - 12),
          }}
        >
          {tip.content}
        </div>
      )}
    </TipCtx.Provider>
  );
}

/** Props to spread onto any mark so it shows a tooltip on hover and keyboard focus. */
export function useTipProps() {
  const { show, hide } = useContext(TipCtx);
  return useCallback(
    (content: () => ReactNode) => ({
      tabIndex: 0,
      onPointerMove: (e: React.PointerEvent) => {
        if (e.pointerType === 'mouse') show(e.clientX, e.clientY, content());
      },
      onPointerLeave: hide,
      onFocus: (e: React.FocusEvent<HTMLElement | SVGElement>) => {
        const r = e.currentTarget.getBoundingClientRect();
        show(r.right, r.top, content());
      },
      onBlur: hide,
    }),
    [show, hide],
  );
}

/** Tooltip body: value leads (strong), label follows. */
export function Tip({ title, rows }: { title?: ReactNode; rows: { label: ReactNode; value: ReactNode; color?: string }[] }) {
  return (
    <>
      {title && <div className="viz-tip-title">{title}</div>}
      {rows.map((r, i) => (
        <div className="viz-tip-row" key={i}>
          {r.color && <i style={{ background: r.color }} />}
          <b>{r.value}</b>
          <span>{r.label}</span>
        </div>
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ panel */
export function Panel({
  title,
  sub,
  right,
  children,
  className = '',
}: {
  title: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`card-panel viz-panel ${className}`}>
      <header className="viz-head">
        <div>
          <h3>{title}</h3>
          {sub && <p className="hint">{sub}</p>}
        </div>
        {right}
      </header>
      {children}
    </section>
  );
}

export function Empty({ text = '아직 데이터가 없습니다' }: { text?: string }) {
  return <div className="viz-empty">{text}</div>;
}

/* ------------------------------------------------------------------ horizontal bars (one series, ranked or ordered) */
export interface BarRow {
  key: string;
  label: ReactNode;
  value: number;
  display: string; // the one number at the tip
  extra?: ReactNode; // optional trailing column (e.g. a rate), separate from the bar label
  tip?: () => ReactNode;
}
export function HBars({ rows, color = SERIES[0], max, extraHead }: { rows: BarRow[]; color?: string; max?: number; extraHead?: string }) {
  const tipProps = useTipProps();
  const m = max ?? Math.max(0, ...rows.map((r) => r.value));
  if (!rows.length || m <= 0) return <Empty />;
  return (
    <div className={`hbars ${extraHead !== undefined ? 'has-extra' : ''}`}>
      {extraHead !== undefined && (
        <div className="hbar head">
          <span />
          <span />
          <span className="hbar-extra">{extraHead}</span>
        </div>
      )}
      {rows.map((r) => (
        <div className="hbar" key={r.key} {...(r.tip ? tipProps(r.tip) : {})}>
          <span className="hbar-label">{r.label}</span>
          <span className="hbar-track">
            <span className="hbar-fill" style={{ width: `${(r.value / m) * 100}%`, background: color }} />
            <span className="hbar-val num" style={{ left: `calc(${(r.value / m) * 100}% + 6px)` }}>
              {r.display}
            </span>
          </span>
          {extraHead !== undefined && <span className="hbar-extra num">{r.extra}</span>}
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ columns (time series / ordered bins) */
export interface ColDatum {
  key: string;
  value: number;
  label: string; // x label (may be hidden when dense)
  showLabel?: boolean;
  tip: () => ReactNode;
  accent?: boolean;
}
const niceMax = (v: number) => {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
};
const tickFmt = (v: number) => (v >= 10000 ? (v >= 1e6 ? +(v / 1e6).toFixed(1) + 'M' : +(v / 1000).toFixed(1) + 'K') : v.toLocaleString('en-US'));

export function Columns({ data, height = 160, color = SERIES[0] }: { data: ColDatum[]; height?: number; color?: string }) {
  const tipProps = useTipProps();
  const top = niceMax(Math.max(0, ...data.map((d) => d.value)));
  const ticks = [0, top / 2, top];
  return (
    <div className="cols" style={{ ['--h' as string]: `${height}px` }}>
      <div className="cols-plot">
        {ticks.map((t) => (
          <div key={t} className="cols-grid" style={{ bottom: `${(t / top) * 100}%` }}>
            <span className="num">{tickFmt(Math.round(t))}</span>
          </div>
        ))}
        <div className="cols-bars">
          {data.map((d) => (
            <div className="col" key={d.key} {...tipProps(d.tip)}>
              <div
                className="col-fill"
                style={{
                  height: d.value > 0 ? `max(2px, ${(d.value / top) * 100}%)` : 0,
                  background: d.accent ? '#84b9f3' : color,
                }}
              />
            </div>
          ))}
        </div>
      </div>
      <div className="cols-x">
        {data.map((d) => (
          <span key={d.key}>{d.showLabel !== false ? d.label : ''}</span>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ segmented bar (one whole, <= 6–8 parts) */
export interface Part {
  key: string;
  label: string;
  value: number;
  color: string;
  display?: string; // figure shown inside the block (defaults to share)
}
export function SegBar({ parts, thin, legendValues }: { parts: Part[]; thin?: boolean; legendValues?: boolean }) {
  const tipProps = useTipProps();
  const total = parts.reduce((a, p) => a + p.value, 0);
  if (total <= 0) return <Empty />;
  return (
    <div className="segbar-wrap">
      <div className={`segbar ${thin ? 'thin' : ''}`} role="img" aria-label={parts.map((p) => `${p.label} ${pct(p.value, total)}`).join(', ')}>
        {parts
          .filter((p) => p.value > 0)
          .map((p) => {
            const share = p.value / total;
            return (
              <div
                key={p.key}
                className="seg-block"
                style={{
                  flexGrow: p.value,
                  background: p.color,
                  color: inkFor(p.color),
                }}
                {...tipProps(() => (
                  <Tip
                    title={p.label}
                    rows={[
                      { label: '비율', value: pct(p.value, total) },
                      { label: '건수', value: p.value.toLocaleString('en-US') },
                    ]}
                  />
                ))}
              >
                {!thin && share >= 0.1 && <span>{p.display ?? pct(p.value, total, 0)}</span>}
              </div>
            );
          })}
      </div>
      <div className="viz-legend">
        {parts.map((p) => (
          <span key={p.key}>
            <i style={{ background: p.color }} />
            {p.label}
            {legendValues && <em className="num">{p.value.toLocaleString('en-US')}</em>}
          </span>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ meter list */
export function Meters({
  rows,
}: {
  rows: {
    key: string;
    label: ReactNode;
    n: number;
    d: number;
    note?: string;
  }[];
}) {
  const tipProps = useTipProps();
  return (
    <div className="meters">
      {rows.map((r) => (
        <div
          className="meter"
          key={r.key}
          {...tipProps(() => (
            <Tip
              title={r.label}
              rows={[
                { label: '비율', value: pct(r.n, r.d) },
                {
                  label: r.note ?? '건수',
                  value: `${r.n.toLocaleString('en-US')} / ${r.d.toLocaleString('en-US')}`,
                },
              ]}
            />
          ))}
        >
          <span className="meter-label">{r.label}</span>
          <span className="meter-track">
            <span className="meter-fill" style={{ width: `${safeDiv(r.n, r.d) * 100}%` }} />
          </span>
          <b className="num">{pct(r.n, r.d)}</b>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ scale legend for heatmaps */
export function ScaleLegend({ min, max, diverging }: { min: string; max: string; diverging?: boolean }) {
  return (
    <div className="scale-legend">
      <span className="num">{min}</span>
      <i style={{ background: diverging ? DIV_GRADIENT : SEQ_GRADIENT }} />
      <span className="num">{max}</span>
    </div>
  );
}
