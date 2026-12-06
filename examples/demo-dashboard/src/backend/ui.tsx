// Pieces the Backend pages share: sub-tabs, wide stat tiles, filters and charts. Tabs, filters,
// checkboxes and charts are Grafana's own (@grafana/ui, and uPlot panels through PanelRenderer),
// as on the reference pages; the rest is styled to Grafana's theme in backend.css (.bk).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FieldType, LoadingState, dateTime, toDataFrame, type FieldConfigSource, type PanelData } from '@grafana/data';
import { PanelRenderer } from '@grafana/runtime';
import { Checkbox, RadioButtonGroup, Tab, TabsBar } from '@grafana/ui';
import { href } from '../router';
import './backend.css';

export type BTone = 'green' | 'blue' | 'orange' | 'red' | 'grey';

export function SubTabs({ tabs, active, aside }: { tabs: { label: string; to: string }[]; active: string; aside?: ReactNode }) {
  return (
    <div className="bk-subtabs">
      <TabsBar>
        {tabs.map((t) => (
          <Tab key={t.to} label={t.label} href={href(t.to)} active={t.to === active} />
        ))}
      </TabsBar>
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
export function Stats({ stats, cols }: { stats: StatDef[]; cols?: number }) {
  return (
    <div className="stats" style={cols ? { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` } : undefined}>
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
  return <RadioButtonGroup size="sm" options={options} value={value} onChange={(v) => onChange(v as T)} />;
}

export function Check({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return <Checkbox label={label} value={on} onChange={(e) => onChange(e.currentTarget.checked)} />;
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
  const w = 72;
  const h = 18;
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

/** The chart's own pixel width: a panel renders at a fixed size. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.round(el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export interface Series {
  name: string;
  color: string;
  values: number[];
  fill?: boolean;
}

/** One Grafana panel (timeseries or barchart) drawn from columns, the way a dashboard draws it. */
function GPanel({ pluginId, fields, height, unit, legend, options = {}, max, decimals }: { pluginId: string; fields: Parameters<typeof toDataFrame>[0]['fields']; height: number; unit?: string; legend: boolean; options?: Record<string, unknown>; max?: number; decimals?: number }) {
  const [ref, width] = useWidth();
  const frame = toDataFrame({ fields });
  const times = fields.find((f: { type?: FieldType }) => f.type === FieldType.time)?.values as number[] | undefined;
  const from = times?.length ? times[0]! : Date.now() - 86_400_000;
  const to = times?.length ? times[times.length - 1]! : Date.now();
  const data: PanelData = { state: LoadingState.Done, series: [frame], timeRange: { from: dateTime(from), to: dateTime(to), raw: { from: dateTime(from), to: dateTime(to) } } };
  const fieldConfig: FieldConfigSource = { defaults: { unit, min: 0, ...(max != null ? { max } : {}), ...(decimals != null ? { decimals } : {}), custom: { fillOpacity: 10, lineWidth: 1, showPoints: 'never', axisSoftMin: 0, gradientMode: 'opacity' } }, overrides: [] };
  return (
    <div ref={ref} style={{ height }}>
      {width > 0 && (
        <PanelRenderer
          title=""
          pluginId={pluginId}
          width={width}
          height={height}
          data={data}
          timeZone="Europe/Berlin"
          fieldConfig={fieldConfig}
          options={{ legend: { showLegend: legend, displayMode: 'list', placement: 'bottom', calcs: [] }, tooltip: { mode: 'multi', sort: 'none' }, ...options }}
        />
      )}
    </div>
  );
}

const fixed = (c: string) => ({ color: { mode: 'fixed', fixedColor: c } });

/**
 * A Grafana time series: one line per series over `times` (epoch ms). `unit` is a Grafana unit
 * ("ms", "bytes", "percent", "short", "Bps"). `bars` draws bars instead of lines.
 */
export function LineChart({ series, times, unit = 'short', height = 160, max, bars = false, stacked = false, legend }: { series: Series[]; times: number[]; unit?: string; height?: number; max?: number; bars?: boolean; stacked?: boolean; legend?: boolean }) {
  return (
    <GPanel
      pluginId="timeseries"
      height={height}
      unit={unit}
      max={max}
      legend={legend ?? series.length > 1}
      fields={[
        { name: 'time', type: FieldType.time, values: times },
        ...series.map((s) => ({ name: s.name, type: FieldType.number, values: s.values, config: { ...fixed(s.color), custom: { stacking: { mode: stacked ? 'normal' : 'none', group: 'A' }, drawStyle: bars ? 'bars' : 'line', fillOpacity: bars ? 50 : s.fill === false ? 0 : 10, lineWidth: 1, showPoints: 'never', gradientMode: 'opacity', barAlignment: -1 } } })),
      ]}
    />
  );
}

/** Bars over categories (days, tables): Grafana's bar chart, `stacks` stacked on each other. */
export function BarChart({ stacks, labels, unit = 'short', height = 160, legend }: { stacks: Series[]; labels: string[]; unit?: string; height?: number; legend?: boolean }) {
  return (
    <GPanel
      pluginId="barchart"
      height={height}
      unit={unit}
      legend={legend ?? stacks.length > 1}
      options={{ xTickLabelRotation: 0, xTickLabelSpacing: 0, showValue: 'never', stacking: stacks.length > 1 ? 'normal' : 'none', groupWidth: 0.7, barWidth: 0.97, barRadius: 0, fullHighlight: false, orientation: 'auto' }}
      fields={[
        { name: 'x', type: FieldType.string, values: labels },
        ...stacks.map((s) => ({ name: s.name, type: FieldType.number, values: s.values, config: { ...fixed(s.color), custom: { fillOpacity: 80, lineWidth: 1, gradientMode: 'none' } } })),
      ]}
    />
  );
}

export const C = { green: '#73bf69', yellow: '#fade2a', orange: '#ff9830', red: '#f2495c', blue: '#5794f2', purple: '#b877d9', grey: '#8e8e8e' };

/** A pager over rows, as numbered pages (the reference's tables), `size` at a time. */
export { usePager } from '../ui';
