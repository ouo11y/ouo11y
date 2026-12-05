// Pieces the Backend pages share: sub-tabs, wide stat tiles, filters, and small SVG charts.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { href } from '../router';
import './backend.css';

export type BTone = 'green' | 'blue' | 'orange' | 'red' | 'grey';

export function SubTabs({ tabs, active, aside }: { tabs: { label: string; to: string }[]; active: string; aside?: ReactNode }) {
  return (
    <div className="subtabs">
      {tabs.map((t) => (
        <a key={t.to} href={href(t.to)} className={t.to === active ? 'on' : ''}>
          {t.label}
        </a>
      ))}
      {aside && <span className="aside">{aside}</span>}
    </div>
  );
}

export interface TileDef {
  title: string;
  value: ReactNode;
  tone?: BTone;
  lines?: ReactNode[];
}

/** The wide KPI tiles across the top of a page, a coloured top border each. */
export function BigTiles({ tiles }: { tiles: TileDef[] }) {
  return (
    <div className="btiles">
      {tiles.map((t) => (
        <div key={t.title} className={`btile ${t.tone ?? 'green'}`}>
          <div className="l">{t.title}</div>
          <div className="v">{t.value}</div>
          <div className="d">
            {t.lines?.map((l, i) => (
              <div key={i}>{l}</div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export interface StatDef {
  label: string;
  value: ReactNode;
  tone?: 'red' | 'orange' | 'green';
  lines?: ReactNode[];
}

/** The bordered boxes inside a panel (no coloured top). */
export function Stats({ stats }: { stats: StatDef[] }) {
  return (
    <div className="stats">
      {stats.map((s) => (
        <div key={s.label} className="stat">
          <div className="l">{s.label}</div>
          <div className={`v ${s.tone ?? ''}`}>{s.value}</div>
          {s.lines?.map((l, i) => (
            <div className="d" key={i}>{l}</div>
          ))}
        </div>
      ))}
    </div>
  );
}

export function Seg<T extends string>({ options, value, onChange }: { options: { label: string; value: T }[]; value: T; onChange: (v: T) => void }) {
  return (
    <span className="seg">
      {options.map((o) => (
        <button key={o.value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </span>
  );
}

export function Check({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <span className={`chk ${on ? 'on' : ''}`} onClick={() => onChange(!on)}>
      <i>{on ? '✓' : ''}</i>
      {label}
    </span>
  );
}

export function RouteName({ method, route }: { method: string; route: string }) {
  return (
    <span className="route">
      <span className={`m ${method}`}>{method}</span>
      <span className="p">{route}</span>
    </span>
  );
}

export const Status = ({ code }: { code: number }) => <span className={`status ${code >= 500 ? 's5' : code >= 400 ? 's4' : ''}`}>{code}</span>;

export function Meter({ pct, tone }: { pct: number; tone?: 'orange' | 'red' }) {
  return (
    <span className={`meter ${tone ?? ''}`}>
      <i style={{ width: `${Math.min(100, Math.max(1, pct))}%` }} />
    </span>
  );
}

export const ShareBar = ({ pct }: { pct: number }) => (
  <span className="sharebar">
    <i style={{ width: `${Math.min(100, pct)}%` }} />
  </span>
);

/** The 7-day sparkline of a table row. */
export function Spark({ values, tone, title }: { values: number[]; tone?: 'red'; title?: string }) {
  const max = Math.max(1, ...values);
  const w = 64;
  const h = 16;
  const pts = values.map((v, i) => `${(i / Math.max(1, values.length - 1)) * w},${h - 1 - (v / max) * (h - 3)}`).join(' ');
  const c = tone === 'red' ? 'var(--red)' : 'var(--green)';
  return (
    <svg width={w} height={h} style={{ display: 'block' }}>
      <title>{title}</title>
      <polyline points={`0,${h} ${pts} ${w},${h}`} fill={tone === 'red' ? 'rgba(255,82,134,.12)' : 'rgba(108,207,142,.12)'} stroke="none" />
      <polyline points={pts} fill="none" stroke={c} strokeWidth={1.3} />
    </svg>
  );
}

const PAD_L = 46;

/** The chart's own pixel width, so the SVG draws 1:1 and its text is never stretched. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(200, Math.round(el.clientWidth))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}
const PAD_B = 18;

function ticks(max: number, n = 4) {
  const raw = max / n;
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  return Array.from({ length: n + 1 }, (_, i) => i * step);
}

export interface Series {
  name: string;
  color: string;
  values: number[];
  fill?: boolean;
}

/** A Grafana-like time series: lines over a grid, x labels every few points. */
export function LineChart({ series, labels, fmt = String, height = 130, max }: { series: Series[]; labels: string[]; fmt?: (v: number) => string; height?: number; max?: number }) {
  const [ref, W] = useWidth();
  const top = max ?? Math.max(1, ...series.flatMap((s) => s.values)) * 1.1;
  const ts = ticks(top);
  const ymax = ts[ts.length - 1]!;
  const n = labels.length;
  const x = (i: number) => PAD_L + (i / Math.max(1, n - 1)) * (W - PAD_L - 6);
  const y = (v: number) => (height - PAD_B) - (v / ymax) * (height - PAD_B - 6);
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(W / 70))));
  return (
    <div ref={ref}>
      <svg className="chart" viewBox={`0 0 ${W} ${height}`} style={{ width: '100%', height, display: 'block' }}>
        {ts.map((t) => (
          <g key={t}>
            <line className="grid" x1={PAD_L} x2={W} y1={y(t)} y2={y(t)} />
            <text x={PAD_L - 5} y={y(t) + 3} textAnchor="end">{fmt(t)}</text>
          </g>
        ))}
        {labels.map((l, i) => (i % every === 0 ? <text key={i} x={x(i)} y={height - 4} textAnchor="middle">{l}</text> : null))}
        {series.map((s) => {
          const d = s.values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
          return (
            <g key={s.name}>
              {s.fill !== false && <path d={`${d}L${x(s.values.length - 1)},${y(0)}L${x(0)},${y(0)}Z`} fill={s.color} opacity={0.1} />}
              <path d={d} fill="none" stroke={s.color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
            </g>
          );
        })}
      </svg>
      {series.length > 1 && (
        <div className="legend">
          {series.map((s) => (
            <span key={s.name}><i style={{ background: s.color }} />{s.name}</span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Bars, one per label; `stacks` draws several series on top of each other. */
export function BarChart({ stacks, labels, fmt = String, height = 130 }: { stacks: Series[]; labels: string[]; fmt?: (v: number) => string; height?: number }) {
  const [ref, W] = useWidth();
  const n = labels.length;
  const totals = labels.map((_, i) => stacks.reduce((a, s) => a + (s.values[i] ?? 0), 0));
  const ts = ticks(Math.max(1, ...totals) * 1.05);
  const ymax = ts[ts.length - 1]!;
  const slot = (W - PAD_L - 4) / n;
  const bw = Math.max(2, slot * 0.72);
  const y = (v: number) => (height - PAD_B) - (v / ymax) * (height - PAD_B - 6);
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(W / 60))));
  return (
    <div ref={ref}>
      <svg className="chart" viewBox={`0 0 ${W} ${height}`} style={{ width: '100%', height, display: 'block' }}>
        {ts.map((t) => (
          <g key={t}>
            <line className="grid" x1={PAD_L} x2={W} y1={y(t)} y2={y(t)} />
            <text x={PAD_L - 5} y={y(t) + 3} textAnchor="end">{fmt(t)}</text>
          </g>
        ))}
        {labels.map((l, i) => {
          let base = 0;
          const x0 = PAD_L + i * slot + (slot - bw) / 2;
          return (
            <g key={i}>
              {stacks.map((s) => {
                const v = s.values[i] ?? 0;
                const r = <rect key={s.name} x={x0} width={bw} y={y(base + v)} height={Math.max(0, y(base) - y(base + v))} fill={s.color}><title>{`${l} · ${s.name}: ${fmt(v)}`}</title></rect>;
                base += v;
                return r;
              })}
              {i % every === 0 && <text x={x0 + bw / 2} y={height - 4} textAnchor="middle">{l}</text>}
            </g>
          );
        })}
      </svg>
      {stacks.length > 1 && (
        <div className="legend">
          {stacks.map((s) => (
            <span key={s.name} className="dot"><i style={{ background: s.color }} />{s.name}</span>
          ))}
        </div>
      )}
    </div>
  );
}

export const C = { green: '#73bf69', yellow: '#fade2a', orange: '#ff9830', red: '#f2495c', blue: '#5794f2', purple: '#b877d9', grey: '#8e8e8e' };

/** A pager over rows, as numbered pages (the reference's tables), `size` at a time. */
export { usePager } from '../ui';
