import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { FieldType, LoadingState, dateTime, makeTimeRange, toDataFrame, type DataFrame, type FieldConfigSource, type PanelData } from '@grafana/data';
import { PanelRenderer } from '@grafana/runtime';
import { DAY, NOW, TZ, dayHm } from '../model/core';
import { RadioButtonGroup, Tab, TabsBar } from '@grafana/ui';
import { A, href } from '../router';
import './kit-apps.css';

// Small pieces the Availability, Jobs, Helper app and Admin web pages share: stat tiles, sub tabs,
// Grafana's time series and bar chart panels, and an SVG sparkline for table cells. Their pages
// render inside `.ka`, which sets Grafana's own sizes (kit-apps.css).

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
/** The same boxes from tile props, for pages that read like the availability pages. */
export const KpiRow = ({ tiles }: { tiles: TileProps[] }) => (
  <Kpis>
    {tiles.map((t, i) => (
      <Kpi key={i} label={t.title} value={t.value} sub={t.lines?.length ? <>{t.lines.map((l, k) => <span key={k}>{k > 0 && ' · '}{l}</span>)}</> : undefined} />
    ))}
  </Kpis>
);

/** Grafana's tabs, as the app's pages put them under the page header. */
export function SubTabs({ tabs, aside }: { tabs: { label: string; to: string; on: boolean }[]; aside?: ReactNode }) {
  return (
    <div className="ka-tabs">
      <TabsBar>
        {tabs.map((t) => (
          <Tab key={t.to} label={t.label} href={href(t.to)} active={t.on} />
        ))}
      </TabsBar>
      {aside && <span className="aside">{aside}</span>}
    </div>
  );
}

/** Grafana's radio button group, a count beside each label. */
export function Radio<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: string; title?: string }[] }) {
  return (
    <div className="filter">
      <RadioButtonGroup size="sm" value={value} onChange={(v) => onChange(v as T)} options={options.map((o) => ({ value: o.value, label: o.label, description: o.title }))} />
    </div>
  );
}

export const Chip = ({ children }: { children: ReactNode }) => <span className="appchip">{children}</span>;
export const Muted = ({ children, style }: { children: ReactNode; style?: CSSProperties }) => <p className="muted small" style={style}>{children}</p>;
/** "S ↗": the same object in Sentry, opened in the demo's Explore. */
export const Ext = ({ to, label = 'S', title }: { to: string; label?: string; title?: string }) => (
  <A to={to} className="ext" title={title}>{label} ↗</A>
);

/* Charts: Grafana's own time series and bar chart panels (uPlot), drawn by PanelRenderer as an
   app plugin may, without a dashboard. Colours are Grafana's names (green, red, blue …); a series
   without one takes the classic palette, as a dashboard panel would. */

export interface Series {
  name: string;
  color?: string;
  points: { t: number; v: number | null }[];
}

/** The chart's real width: PanelRenderer draws at a fixed size. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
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

const LEGEND = { showLegend: false, displayMode: 'list', placement: 'bottom', calcs: [] };
const DASHED = 'rgba(204, 204, 220, 0.45)';
/** Dashed lines at given values (a policy threshold, a page rule), as Grafana's dashed thresholds. */
const thresholds = (lines: number[]) => ({
  mode: 'absolute',
  steps: [{ value: -Infinity, color: 'transparent' }, ...lines.map((value) => ({ value, color: DASHED }))],
});

function Chart({ data, pluginId, height, options, fieldConfig }: { data: DataFrame[]; pluginId: string; height: number; options: object; fieldConfig: FieldConfigSource }) {
  const [ref, w] = useWidth();
  const ts = data.flatMap((f) => (f.fields[0]?.type === FieldType.time ? f.fields[0].values : [])) as number[];
  const from = ts.length ? Math.min(...ts) : NOW - DAY;
  const to = ts.length ? Math.max(...ts) : NOW;
  const timeRange = makeTimeRange(dateTime(from), dateTime(to));
  const panelData: PanelData = { state: LoadingState.Done, series: data, timeRange };
  return (
    <div className="chart" ref={ref} style={{ height }}>
      {w > 0 && <PanelRenderer title="" pluginId={pluginId} width={w} height={height} data={panelData} options={options} fieldConfig={fieldConfig} timeZone={TZ} />}
    </div>
  );
}

/** The Helper app's platforms, coloured as on every Helper app chart. */
export const platformColor = (name: string) => (name.startsWith('iOS') ? 'blue' : name.startsWith('Android') ? 'green' : undefined);

export function TimeChart({
  series,
  height = 180,
  min,
  max,
  unit,
  lines = [],
  log = false,
  bars = false,
}: {
  series: Series[];
  height?: number;
  min?: number;
  max?: number;
  unit?: string;
  lines?: number[];
  log?: boolean;
  bars?: boolean;
}) {
  const data = series.map((s) =>
    toDataFrame({
      name: s.name,
      fields: [
        { name: 'time', type: FieldType.time, values: s.points.map((p) => p.t) },
        { name: 'value', type: FieldType.number, values: s.points.map((p) => p.v), config: { displayName: s.name, ...(s.color ? { color: { mode: 'fixed', fixedColor: s.color } } : {}) } },
      ],
    }),
  );
  const fieldConfig: FieldConfigSource = {
    defaults: {
      min,
      max,
      unit,
      color: { mode: 'palette-classic' },
      thresholds: thresholds(lines) as FieldConfigSource['defaults']['thresholds'],
      custom: {
        drawStyle: bars ? 'bars' : 'line',
        lineWidth: 1,
        fillOpacity: bars ? 80 : 10,
        gradientMode: bars ? 'opacity' : 'none',
        showPoints: 'never',
        spanNulls: false,
        barAlignment: 0,
        axisSoftMin: min,
        axisSoftMax: lines.length ? Math.max(...lines) : undefined,
        scaleDistribution: log ? { type: 'log', log: 10 } : { type: 'linear' },
        thresholdsStyle: { mode: lines.length ? 'dashed' : 'off' },
      },
    },
    overrides: [],
  };
  return <Chart data={data} pluginId="timeseries" height={height} fieldConfig={fieldConfig} options={{ legend: { ...LEGEND, showLegend: series.length > 1 }, tooltip: { mode: 'multi', sort: 'none' } }} />;
}

/** Bars over categories (days, quarters): Grafana's bar chart panel. */
export function CategoryChart({ bars, height = 140, color = 'red', lines = [], unit }: { bars: { label: string; v: number }[]; height?: number; color?: string; lines?: number[]; unit?: string }) {
  const data = [
    toDataFrame({
      fields: [
        { name: 'label', type: FieldType.string, values: bars.map((b) => b.label) },
        { name: 'value', type: FieldType.number, values: bars.map((b) => b.v) },
      ],
    }),
  ];
  const fieldConfig: FieldConfigSource = {
    defaults: {
      unit,
      min: 0,
      color: { mode: 'fixed', fixedColor: color },
      thresholds: thresholds(lines) as FieldConfigSource['defaults']['thresholds'],
      custom: { fillOpacity: 80, gradientMode: 'opacity', lineWidth: 1, axisSoftMax: lines.length ? Math.max(...lines) * 1.05 : undefined, thresholdsStyle: { mode: lines.length ? 'dashed' : 'off' } },
    },
    overrides: [],
  };
  const options = { xField: 'label', orientation: 'auto', showValue: 'never', stacking: 'none', groupWidth: 0.7, barWidth: 0.97, barRadius: 0, xTickLabelRotation: 0, xTickLabelSpacing: 0, fullHighlight: false, legend: LEGEND, tooltip: { mode: 'single', sort: 'none' } };
  return <Chart data={data} pluginId="barchart" height={height} fieldConfig={fieldConfig} options={options} />;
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
