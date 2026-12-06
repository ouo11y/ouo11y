import { Fragment, useState, type ReactNode } from 'react';
import { Tab, TabsBar } from '@grafana/ui';
import './business.css';
import { NOW, n0 } from '../../model/core';
import { ALERTS, overText, thresholdText, type Alert, type AlertState } from '../../model/alerts';
import { featureOf, verdictOf, type ApiRoute, type Feature, type Health } from '../../model/features';
import { flowOf } from '../../model/flows';
import { A, exploreHref, go, href } from '../../router';
import { PageHeader } from '../../ui';

// Pieces shared by the Business pages (Flows, Features, Money audit, Business alerts): the page
// frame, panels, stat tiles, badges, the small charts, and the tables of features, alerts and
// backend routes every one of them shows. Styles: business.css, at Grafana's own scale.

export const endpointHref = (key: string) => `endpoints/route?r=${encodeURIComponent(key)}`;
export const helperHref = (id: string | number) => `people/helper/${id}`;
export const flowHref = (id: string) => `flows/${id.toLowerCase()}`;
export const featureHref = (id: string) => `features/${id}`;
export const alertHref = (n: number) => `business-alerts/${n}`;
export const traceHref = (id: string, name: string, ms: number) => exploreHref('tempo', id, { view: 'trace', name, ms: String(ms) });
/** Explore's trace search for one route: what "all traces of the route" opens. */
export const routeTracesHref = (r: { method: string; path: string }) => exploreHref('tempo', `{ span.http.route = "${r.path}" && span.http.request.method = "${r.method}" }`);

export type Tone = 'red' | 'orange' | 'green' | 'blue' | 'purple' | 'grey';

/** The page: Grafana's header (title, subtitle, time picker), then the sections 24 px apart. */
export function Page({ title, sub, time = true, right, children }: { title: string; sub?: ReactNode; time?: boolean; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="page biz">
      <PageHeader title={title} sub={sub} time={time} right={right} />
      {children}
    </div>
  );
}

export function NotFound({ title, what, back, backTo }: { title: string; what: string; back: string; backTo: string }) {
  return (
    <Page title={title} time={false}>
      <BPanel title="Not found">
        <p style={{ margin: '0 0 12px' }}>{what}</p>
        <A to={backTo}>← {back}</A>
      </BPanel>
    </Page>
  );
}

/** Page tabs: Grafana's own TabsBar, each tab a link. */
export function PageTabs({ tabs, active, end }: { tabs: [key: string, label: string, to: string][]; active: string; end?: ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16 }}>
      <TabsBar style={{ flex: 1 }}>
        {tabs.map(([k, l, to]) => (
          <Tab key={k} label={l} active={k === active} href={href(to)} />
        ))}
        {end && <span className="s muted" style={{ marginLeft: 'auto', alignSelf: 'center' }}>{end}</span>}
      </TabsBar>
    </div>
  );
}

export function BPanel({ title, sub, end, children, style }: { title: ReactNode; sub?: ReactNode; end?: ReactNode; children: ReactNode; style?: React.CSSProperties }) {
  return (
    <section className="bp" style={style}>
      <div className="h">
        <h3>{title}</h3>
        {sub && <span className="sub">{sub}</span>}
        {end && <span className="end">{end}</span>}
      </div>
      {children}
    </section>
  );
}

/** Stat tiles. `top`: the coloured top line (Features, Money audit, Business alerts); `fill`: fixed-width columns. */
export function Tiles({ kind = 'plain', fill, children }: { kind?: 'plain' | 'top' | 'kpi'; fill?: boolean; children: ReactNode }) {
  return <div className={`tiles ${kind === 'plain' ? '' : kind} ${fill ? 'fill' : ''}`}>{children}</div>;
}

export function Tile({ label, value, tone, vtone, children }: { label: ReactNode; value: ReactNode; tone?: Tone; vtone?: Tone; children?: ReactNode }) {
  return (
    <div className={`tl ${tone ?? ''}`}>
      <div className="l">{label}</div>
      <div className={`v ${vtone ?? ''}`}>{value}</div>
      {children && <div className="d">{children}</div>}
    </div>
  );
}

/** A KPI tile; one backed by a business alert links to it and shows its state. */
export function Kpi({ label, value, sub, alert }: { label: string; value: string; sub: string; alert?: number }) {
  const a = alert ? ALERTS.find((x) => x.n === alert) : undefined;
  return <Tile label={a ? <A to={alertHref(a.n)}>{label}</A> : label} value={<>{value}{a && <StateBadge s={a.state} />}</>}>{sub}</Tile>;
}

export const Badge = ({ tone = 'grey', children }: { tone?: Tone; children: ReactNode }) => <span className={`bdg ${tone}`}>{children}</span>;
export const Dot = ({ tone = 'grey', small }: { tone?: Tone; small?: boolean }) => <i className={`dot ${tone} ${small ? 'sm' : ''}`} />;

const HEALTH: Record<Health, { label: string; tone: Tone }> = {
  broken: { label: 'broken', tone: 'red' },
  watch: { label: 'watch', tone: 'orange' },
  healthy: { label: 'healthy', tone: 'green' },
  nosignal: { label: 'no signal', tone: 'blue' },
};
export const healthTone = (h: Health): Tone => HEALTH[h].tone;
export const HealthBadge = ({ h }: { h: Health }) => <Badge tone={HEALTH[h].tone}>{HEALTH[h].label}</Badge>;
export const HealthDot = ({ h }: { h: Health }) => <Dot tone={h === 'nosignal' ? 'grey' : HEALTH[h].tone} />;

const STATE: Record<AlertState, Tone> = { firing: 'red', watch: 'orange', ok: 'green' };
export const stateTone = (s: AlertState) => STATE[s];
export const StateBadge = ({ s }: { s: AlertState }) => <Badge tone={STATE[s]}>{s}</Badge>;

/** Small bars in a table cell. */
export function Spark({ values, color }: { values: number[]; color?: (i: number) => string }) {
  const max = Math.max(1, ...values);
  return (
    <span className="spark">
      {values.map((v, i) => (
        <i key={i} style={{ height: `${Math.max(2, (v / max) * 21)}px`, background: color?.(i) }} />
      ))}
    </span>
  );
}

/** Columns with the value on top, the label and the change against the previous below. */
export function Cols({ values, labels }: { values: number[]; labels: string[] }) {
  const max = Math.max(1, ...values);
  const fmt = (v: number) => (v < 100 && !Number.isInteger(v) ? `${v.toFixed(1)} %` : n0(v));
  return (
    <>
      <div className="cols">
        {values.map((v, i) => (
          <div key={i} className={`c ${i === values.length - 1 ? 'hi' : ''}`}>
            <span className="n">{fmt(v)}</span>
            <i style={{ height: `${(v / max) * 80}px` }} />
          </div>
        ))}
      </div>
      <div className="cols-x">
        {labels.map((l, i) => {
          const prev = values[i - 1];
          const ch = prev ? Math.round(((values[i]! - prev) / prev) * 100) : null;
          return (
            <div key={l}>
              <span style={{ color: 'var(--text)' }}>{l}</span>
              <span>{ch === null ? ' ' : `${ch >= 0 ? '+' : '−'} ${Math.abs(ch)} %`}</span>
            </div>
          );
        })}
      </div>
    </>
  );
}

/** 26 weekly bars, coloured by the state each week gave, with the threshold as a dashed line. */
export function WeekBars({ values, threshold, height = 160 }: { values: number[]; threshold: number; height?: number }) {
  const max = Math.max(1, threshold, ...values);
  const W = 1000;
  const bw = W / values.length;
  const y = (v: number) => height - (v / max) * (height - 4);
  return (
    <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" style={{ width: '100%', height, display: 'block' }}>
      {values.map((v, i) => (
        <rect key={i} x={i * bw + 3} width={bw - 6} y={y(v)} height={height - y(v)} fill={v > threshold ? (i === values.length - 1 ? '#e0226e' : '#a3164f') : '#1a7f4b'} rx={1} />
      ))}
      <line x1={0} x2={W} y1={y(threshold)} y2={y(threshold)} stroke="rgba(204,204,220,0.6)" strokeDasharray="6 5" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Stacked bars per hour (24) with a y axis and hour ticks, one series per cause, like a Grafana bar chart. */
export function HourStack({ series, height = 180 }: { series: { name: string; color: string; values: number[] }[]; height?: number }) {
  const n = series[0]?.values.length ?? 24;
  const tot = Array.from({ length: n }, (_, i) => series.reduce((a, s) => a + (s.values[i] ?? 0), 0));
  const raw = Math.max(1, ...tot);
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].find((s) => raw / s <= 4) ?? 1000;
  const max = Math.ceil(raw / step) * step;
  const W = 1000;
  const L = 44;
  const bw = (W - L) / n;
  const hours = Array.from({ length: n }, (_, i) => new Date(NOW - (n - 1 - i) * 3_600_000).getHours());
  const ticks = Array.from({ length: max / step + 1 }, (_, i) => i * step);
  const y = (v: number) => height - 18 - (v / max) * (height - 26);
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${height}`} style={{ width: '100%', height, display: 'block' }}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W} y1={y(t)} y2={y(t)} stroke="rgba(204,204,220,0.1)" />
            <text x={L - 8} y={y(t) + 4} textAnchor="end" fontSize={12} fill="rgba(204,204,220,0.65)">{t}</text>
          </g>
        ))}
        {tot.map((_, i) => {
          let acc = 0;
          return series.map((s) => {
            const v = s.values[i] ?? 0;
            const top = y(acc + v);
            const h = y(acc) - top;
            acc += v;
            return <rect key={s.name + i} x={L + i * bw + bw * 0.12} width={bw * 0.76} y={top} height={h} fill={s.color} fillOpacity={0.75} stroke={s.color} strokeWidth={1} />;
          });
        })}
        {hours.map((h, i) =>
          i % 2 === 0 ? (
            <text key={i} x={L + i * bw + bw / 2} y={height - 2} textAnchor="middle" fontSize={12} fill="rgba(204,204,220,0.65)">
              {String(h).padStart(2, '0')}:00
            </text>
          ) : null,
        )}
      </svg>
      <div className="legend" style={{ marginTop: 6 }}>
        {series.map((s) => (
          <span key={s.name}>
            <i className="sw" style={{ background: s.color }} />
            {s.name}
          </span>
        ))}
      </div>
    </div>
  );
}

/** "(1.4 %)" */
const share = (n: number, of: number) => (of ? `${((n / of) * 100).toFixed(1)} %` : '');

/** Backend routes over the page's range: a row opens example traces; the route opens its endpoint page. */
export function RoutesTable({ routes, step = true }: { routes: ApiRoute[]; step?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const cols = step ? 8 : 7;
  return (
    <table className="bt mid">
      <thead>
        <tr>
          <th style={{ width: 20 }} />
          {step && <th>Step</th>}
          <th>Endpoint (http.route)</th>
          <th className="num">Calls</th>
          <th className="num">4xx</th>
          <th className="num">5xx</th>
          <th className="num">P95</th>
          <th>Per day</th>
        </tr>
      </thead>
      <tbody>
        {routes.map((r) =>
          r.calls === 0 ? (
            <tr key={r.key}>
              <td />
              {step && <td className="muted">{r.step}</td>}
              <td><A to={endpointHref(r.key)} className="mono">{r.key}</A></td>
              <td colSpan={5} className="muted s" style={{ textAlign: 'center' }}>no calls in the range</td>
            </tr>
          ) : (
            <Fragment key={r.key}>
              <tr className="click" onClick={() => setOpen(open === r.key ? null : r.key)}>
                <td className="chev">{open === r.key ? '⌄' : '›'}</td>
                {step && <td>{r.step}</td>}
                <td><A to={endpointHref(r.key)} className="mono">{r.key}</A></td>
                <td className="num">{n0(r.calls)}</td>
                <td className="num">{n0(r.c4)} <span className="s muted" style={{ display: 'inline' }}>({share(r.c4, r.calls)})</span></td>
                <td className={`num ${r.c5 ? 'red' : ''}`}>{r.c5}</td>
                <td className="num">{r.p95} ms</td>
                <td><Spark values={r.perDay} /></td>
              </tr>
              {open === r.key && (
                <tr className="sub">
                  <td />
                  <td colSpan={cols - 1}>
                    <span className="muted">Example traces: </span>
                    {r.examples.map((t) => (
                      <a key={t.trace} href={href(traceHref(t.trace, r.key, t.ms))} className="mono plain" style={{ marginRight: 16 }}>
                        {t.trace.slice(0, 8)} · {t.ms} ms
                      </a>
                    ))}
                    <a href={href(routeTracesHref(r))}>all traces of the route</a>
                  </td>
                </tr>
              )}
            </Fragment>
          ),
        )}
      </tbody>
    </table>
  );
}

export function RoutesSummary({ routes }: { routes: ApiRoute[] }) {
  const calls = routes.reduce((a, r) => a + r.calls, 0);
  const c4 = routes.reduce((a, r) => a + r.c4, 0);
  const c5 = routes.reduce((a, r) => a + r.c5, 0);
  const slow = routes.filter((r) => r.calls).sort((a, b) => b.p95 - a.p95)[0];
  const perDay = routes.reduce((acc, r) => acc.map((v, i) => v + (r.perDay[i] ?? 0)), Array(7).fill(0) as number[]);
  return (
    <div style={{ display: 'flex', gap: 16, alignItems: 'center', marginBottom: 8 }}>
      <span>{n0(calls)} calls</span>
      <span>{n0(c4)} 4xx</span>
      <span className={c5 ? 'red' : ''}>{c5} 5xx</span>
      {slow && (
        <span>
          slowest p95 {slow.p95} ms <span className="mono">{slow.key}</span>
        </span>
      )}
      <span style={{ marginLeft: 'auto' }}><Spark values={perDay} /></span>
    </div>
  );
}

/** The alerts table of the flow and feature pages. */
export function AlertRows({ alerts }: { alerts: Alert[] }) {
  return (
    <table className="bt tc">
      <thead>
        <tr>
          <th>State</th>
          <th>#</th>
          <th>Alert</th>
          <th>Feature · flow</th>
          <th>Now</th>
          <th>Threshold</th>
          <th>Owner</th>
        </tr>
      </thead>
      <tbody>
        {alerts.map((a) => {
          const f = featureOf(a.feature);
          return (
            <tr key={a.n} className="click" onClick={() => go(alertHref(a.n))}>
              <td><StateBadge s={a.state} /></td>
              <td>{a.n}</td>
              <td>
                <A to={alertHref(a.n)}>{a.name}</A>
                <span className="s muted">{a.about}</span>
              </td>
              <td className="nw">
                {f ? <A to={featureHref(f.id)}>{f.name}</A> : '—'} · <A to={flowHref(a.flow)}>{a.flow}</A>
              </td>
              <td>
                {n0(a.now)}
                <span className="s muted">{a.window}</span>
              </td>
              <td>
                {thresholdText(a)}
                {overText(a) && <span className="s muted">{overText(a)}</span>}
              </td>
              <td className="nw">{a.owner}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** The features table of a flow page. */
export function FeatureRows({ features }: { features: Feature[] }) {
  return (
    <table className="bt tc mid">
      <thead>
        <tr>
          <th>Health</th>
          <th>Feature</th>
          <th>Persona</th>
          <th>Flow</th>
          <th>Business alerts</th>
        </tr>
      </thead>
      <tbody>
        {features.map((f) => (
          <tr key={f.id} className="click" onClick={() => go(featureHref(f.id))}>
            <td style={{ width: 120 }}><HealthBadge h={verdictOf(f).health} /></td>
            <td><A to={featureHref(f.id)}>{f.name}</A></td>
            <td>{f.persona}</td>
            <td><A to={flowHref(f.flow)}>{f.flow}</A></td>
            <td>
              {f.alerts.map((n) => (
                <A key={n} to={alertHref(n)}>
                  <span style={{ marginRight: 8 }}>#{n}</span>
                </A>
              ))}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export const flowTitle = (id: string) => {
  const f = flowOf(id);
  return f ? `${f.id} ${f.title}` : id;
};
