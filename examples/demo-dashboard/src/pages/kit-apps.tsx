import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { HOUR, NOW, day, dayHm, hms } from '../synthetic/core';
import { A } from '../router';
import './kit-apps.css';

// Small pieces the Availability, Jobs, Helper app and Admin web pages share: stat tiles, sub tabs,
// and three SVG charts (time series, category bars, sparkline). No chart library: the demo stays
// a few hundred kilobytes.

export type TileTone = 'good' | 'warn' | 'bad' | 'info' | 'quiet';
export interface TileProps {
  title: ReactNode;
  value: ReactNode;
  lines?: ReactNode[];
  tone?: TileTone;
}

export function StatTiles({ tiles }: { tiles: TileProps[] }) {
  return (
    <div className="st-tiles">
      {tiles.map((t, i) => (
        <div key={i} className={`st-tile ${t.tone ?? 'quiet'}`}>
          <div className="l">{t.title}</div>
          <div className="v">{t.value}</div>
          {t.lines?.map((l, k) => (
            <div className="d" key={k}>{l}</div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** The bordered KPI boxes of the availability pages (label, value, sub line). */
export function Kpi({ label, value, sub }: { label: ReactNode; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="kpi">
      <div className="l">{label}</div>
      <div className="v">{value}</div>
      {sub && <div className="d">{sub}</div>}
    </div>
  );
}
export const Kpis = ({ children }: { children: ReactNode }) => <div className="kpis">{children}</div>;

export function SubTabs({ tabs, aside }: { tabs: { label: string; to: string; on: boolean }[]; aside?: ReactNode }) {
  return (
    <div className="subtabs">
      {tabs.map((t) => (
        <A key={t.to} to={t.to} className={t.on ? 'on' : ''}>{t.label}</A>
      ))}
      {aside && <span className="aside">{aside}</span>}
    </div>
  );
}

/** A radio group with a count beside each label, like Grafana's RadioButtonGroup. */
export function Radio<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: string; title?: string }[] }) {
  return (
    <span className="seg" style={{ marginBottom: 6 }}>
      {options.map((o) => (
        <button key={o.value} className={o.value === value ? 'on' : ''} title={o.title} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </span>
  );
}

export const Chip = ({ children }: { children: ReactNode }) => <span className="appchip">{children}</span>;
export const Muted = ({ children, style }: { children: ReactNode; style?: CSSProperties }) => <p className="muted small" style={style}>{children}</p>;
/** "S ↗": the same object in Sentry, opened in the demo's Explore. */
export const Ext = ({ to, label = 'S', title }: { to: string; label?: string; title?: string }) => (
  <A to={to} className="ext" title={title}>{label} ↗</A>
);

/* Charts */

const PALETTE = ['var(--blue)', 'var(--green)', 'var(--orange)', 'var(--purple)', 'var(--yellow)', 'var(--text-muted)'];
export interface Series {
  name: string;
  color?: string;
  points: { t: number; v: number | null }[];
}

const PAD_L = 44;

/** The chart's real width, so text in the SVG is never stretched. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = () => setW(Math.max(200, el.clientWidth));
    on();
    const ro = new ResizeObserver(on);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}
const PAD_B = 16;

function niceTicks(lo: number, hi: number, n = 4): number[] {
  const span = hi - lo || 1;
  const step0 = span / n;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) ?? step0;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

/** Time axis labels: hours for a day or less, days beyond. */
function timeLabel(t: number, span: number) {
  return span <= 26 * HOUR ? hms(t).slice(0, 5) : day(t);
}

export function TimeChart({
  series,
  height = 150,
  min,
  max,
  fmt = (v) => String(v),
  lines = [],
  log = false,
  bars = false,
}: {
  series: Series[];
  height?: number;
  min?: number;
  max?: number;
  fmt?: (v: number) => string;
  lines?: { v: number; text: string }[];
  log?: boolean;
  bars?: boolean;
}) {
  const [ref, W] = useWidth();
  const H = height;
  const all = series.flatMap((s) => s.points);
  const ts = all.map((p) => p.t);
  const t0 = Math.min(...ts);
  const t1 = Math.max(...ts);
  const vals = all.map((p) => p.v).filter((v): v is number => v !== null);
  let lo = min ?? Math.min(0, ...vals, ...lines.map((l) => l.v));
  let hi = max ?? Math.max(...vals, ...lines.map((l) => l.v)) * 1.08;
  if (hi === lo) hi = lo + 1;
  const tf = (v: number) => (log ? Math.log10(Math.max(v, 1e-3)) : v);
  if (log) { lo = tf(lo); hi = tf(hi); }
  const x = (t: number) => PAD_L + ((t - t0) / (t1 - t0 || 1)) * (W - PAD_L - 6);
  const y = (v: number) => 4 + (1 - (tf(v) - lo) / (hi - lo)) * (H - PAD_B - 8);
  const yt = log ? [0.01, 0.1, 1, 10].filter((v) => tf(v) >= lo && tf(v) <= hi) : niceTicks(lo, hi);
  const xt = Array.from({ length: 6 }, (_, i) => t0 + ((t1 - t0) * i) / 5);
  const n = series[0]?.points.length ?? 1;
  const bw = Math.max(1, ((W - PAD_L - 6) / n) * 0.7);
  return (
    <div className="chart" ref={ref}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: H }} >
        {yt.map((v) => (
          <g key={v}>
            <line x1={PAD_L} x2={W} y1={y(v)} y2={y(v)} stroke="var(--border-weak)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            <text x={PAD_L - 4} y={y(v) + 3} textAnchor="end" className="ax">{fmt(v)}</text>
          </g>
        ))}
        {xt.map((t) => (
          <text key={t} x={x(t)} y={H - 3} textAnchor="middle" className="ax">{timeLabel(t, t1 - t0)}</text>
        ))}
        {lines.map((l) => (
          <g key={l.text}>
            <line x1={PAD_L} x2={W} y1={y(l.v)} y2={y(l.v)} stroke="var(--text-muted)" strokeDasharray="4 3" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            <text x={W - 4} y={y(l.v) - 3} textAnchor="end" className="ax">{l.text}</text>
          </g>
        ))}
        {series.map((s, i) => {
          const c = s.color ?? PALETTE[i % PALETTE.length];
          if (bars)
            return s.points.map((p) =>
              p.v ? <rect key={p.t} x={x(p.t) - bw / 2} y={y(p.v)} width={bw} height={Math.max(0, y(lo) - y(p.v))} fill={c} opacity={0.85} /> : null,
            );
          let d = '';
          let pen = false;
          for (const p of s.points) {
            if (p.v === null) { pen = false; continue; }
            d += `${pen ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`;
            pen = true;
          }
          return <path key={s.name} d={d} fill="none" stroke={c} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />;
        })}
      </svg>
      {series.length > 0 && !(series.length === 1 && bars) && (
        <div className="legend">
          {series.map((s, i) => (
            <span key={s.name}><i style={{ background: s.color ?? PALETTE[i % PALETTE.length] }} />{s.name}</span>
          ))}
        </div>
      )}
    </div>
  );
}

export function CategoryChart({ bars, height = 140, color = 'var(--red)', lines = [], fmt = (v: number) => String(v) }: { bars: { label: string; v: number }[]; height?: number; color?: string; lines?: { v: number; text: string }[]; fmt?: (v: number) => string }) {
  const [ref, W] = useWidth();
  const H = height;
  const hi = Math.max(1, ...bars.map((b) => b.v), ...lines.map((l) => l.v)) * 1.1;
  const y = (v: number) => 4 + (1 - v / hi) * (H - PAD_B - 8);
  const step = (W - PAD_L - 6) / Math.max(1, bars.length);
  const every = Math.ceil(bars.length / 14);
  return (
    <div className="chart" ref={ref}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: H }} >
        {niceTicks(0, hi).map((v) => (
          <g key={v}>
            <line x1={PAD_L} x2={W} y1={y(v)} y2={y(v)} stroke="var(--border-weak)" vectorEffect="non-scaling-stroke" />
            <text x={PAD_L - 4} y={y(v) + 3} textAnchor="end" className="ax">{fmt(v)}</text>
          </g>
        ))}
        {bars.map((b, i) => (
          <g key={b.label}>
            {b.v > 0 && <rect x={PAD_L + i * step + step * 0.15} y={y(b.v)} width={step * 0.7} height={y(0) - y(b.v)} fill={color} opacity={0.85} />}
            {i % every === 0 && <text x={PAD_L + i * step + step / 2} y={H - 3} textAnchor="middle" className="ax">{b.label}</text>}
          </g>
        ))}
        {lines.map((l) => (
          <g key={l.text}>
            <line x1={PAD_L} x2={W} y1={y(l.v)} y2={y(l.v)} stroke="var(--text-muted)" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
            <text x={W - 4} y={y(l.v) - 3} textAnchor="end" className="ax">{l.text}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}

export function Spark({ values, tone = 'orange' }: { values: number[]; tone?: 'orange' | 'blue' }) {
  const hi = Math.max(1, ...values);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${((i / (values.length - 1 || 1)) * 60).toFixed(1)},${(15 - (v / hi) * 13).toFixed(1)}`).join('');
  return (
    <svg width={60} height={16} className="spark">
      <path d={d} fill="none" stroke={tone === 'blue' ? 'var(--blue)' : 'var(--orange)'} strokeWidth={1.2} />
    </svg>
  );
}

/** Points every `step` over the last `span`, ending now. */
export function steps(span: number, step: number, f: (t: number, i: number) => number | null) {
  const n = Math.round(span / step);
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = NOW - (n - i) * step;
    return { t, v: f(t, i) };
  });
}

export const berlin = (ms: number) => dayHm(ms);
