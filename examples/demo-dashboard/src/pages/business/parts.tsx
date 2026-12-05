import { Fragment, useState, type ReactNode } from 'react';
import './business.css';
import { NOW, n0, rng } from '../../synthetic/core';
import { ALERTS, overText, thresholdText, type Alert, type AlertState } from '../../synthetic/alerts';
import { featureOf, verdictOf, type ApiRoute, type Feature, type Health } from '../../synthetic/features';
import { flowOf } from '../../synthetic/flows';
import { A, exploreHref, go, href } from '../../router';
import { Badge, Dot, Panel, type Tone } from '../../ui';

// Pieces shared by the Business pages: stat tiles, KPI tiles, the small charts, and the tables of
// features, alerts and backend routes every one of them shows.

export const endpointHref = (key: string) => `endpoints/route?r=${encodeURIComponent(key)}`;
export const helperHref = (id: string | number) => `people/helper/${id}`;
export const flowHref = (id: string) => `flows/${id}`;
export const featureHref = (id: string) => `features/${id}`;
export const alertHref = (n: number) => `business-alerts/${n}`;

export function traceOf(route: string, seed: number) {
  const r = rng(seed);
  const id = r.hex(32);
  const ms = r.int(40, 900);
  return { id, ms, at: NOW - r.int(1, 1400) * 60_000, href: exploreHref('tempo', id, { view: 'trace', name: route, ms: String(ms) }) };
}

export function Stats({ children }: { children: ReactNode }) {
  return <div className="stats">{children}</div>;
}

export function Stat({ label, value, tone, vtone, children }: { label: string; value: ReactNode; tone?: Tone; vtone?: Tone; children?: ReactNode }) {
  return (
    <div className={`stat ${tone ?? ''}`}>
      <div className="l">{label}</div>
      <div className={`v ${vtone ?? ''}`}>{value}</div>
      {children && <div className="d">{children}</div>}
    </div>
  );
}

export function Kpi({ label, value, sub, alert }: { label: string; value: string; sub: string; alert?: number }) {
  const a = alert ? ALERTS.find((x) => x.n === alert) : undefined;
  return (
    <div className="kpi">
      <div className="l">{a ? <A to={alertHref(a.n)}>{label}</A> : label}</div>
      <div className="v">
        {value}
        {a && <StateBadge s={a.state} />}
      </div>
      <div className="d">{sub}</div>
    </div>
  );
}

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
export function Spark({ values, wide, color }: { values: number[]; wide?: boolean; color?: (i: number) => string }) {
  const max = Math.max(1, ...values);
  return (
    <span className={`spark ${wide ? 'wide' : ''}`}>
      {values.map((v, i) => (
        <i key={i} style={{ height: `${Math.max(1, (v / max) * 16)}px`, background: color?.(i) }} />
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
            <i style={{ height: `${(v / max) * 120}px` }} />
          </div>
        ))}
      </div>
      <div className="cols-x">
        {labels.map((l, i) => {
          const prev = values[i - 1];
          const ch = prev ? Math.round(((values[i]! - prev) / prev) * 100) : null;
          return (
            <div key={l}>
              {l}
              <span>{ch === null ? ' ' : `${ch >= 0 ? '↑' : '↓'} ${Math.abs(ch)} %`}</span>
            </div>
          );
        })}
      </div>
    </>
  );
}

/** 26 weekly bars, coloured by the state each week gave, with the threshold as a dashed line. */
export function WeekBars({ values, threshold, height = 150 }: { values: number[]; threshold: number; height?: number }) {
  const max = Math.max(1, threshold, ...values);
  const W = 1000;
  const bw = W / values.length;
  const y = (v: number) => height - (v / max) * (height - 4);
  return (
    <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" style={{ width: '100%', height }}>
      {values.map((v, i) => (
        <rect key={i} x={i * bw + 3} width={bw - 6} y={y(v)} height={height - y(v)} fill={v > threshold ? (i === values.length - 1 ? '#e0226e' : '#a3164f') : '#1a7f4b'} rx={1} />
      ))}
      <line x1={0} x2={W} y1={y(threshold)} y2={y(threshold)} stroke="rgba(204,204,220,0.6)" strokeDasharray="6 5" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Stacked bars per hour (24), one series per cause. */
export function HourStack({ series, height = 130 }: { series: { name: string; color: string; values: number[] }[]; height?: number }) {
  const n = series[0]?.values.length ?? 0;
  const tot = Array.from({ length: n }, (_, i) => series.reduce((a, s) => a + (s.values[i] ?? 0), 0));
  const max = Math.max(1, ...tot);
  const W = 1000;
  const bw = W / n;
  const hours = Array.from({ length: n }, (_, i) => new Date(NOW - (n - 1 - i) * 3_600_000).getHours());
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" style={{ width: '100%', height }}>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={0} x2={W} y1={height * f} y2={height * f} stroke="rgba(204,204,220,0.08)" />
        ))}
        {tot.map((_, i) => {
          let acc = 0;
          return series.map((s) => {
            const v = s.values[i] ?? 0;
            const h = (v / max) * (height - 6);
            acc += h;
            return <rect key={s.name + i} x={i * bw + 2} width={bw - 4} y={height - acc} height={h} fill={s.color} opacity={0.85} />;
          });
        })}
      </svg>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: 'var(--text-muted)' }}>
        {hours.filter((_, i) => i % 3 === 0).map((h, i) => (
          <span key={i}>{String(h).padStart(2, '0')}:00</span>
        ))}
      </div>
      <div className="legend">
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

/** "12 (1.4 %)" */
const share = (n: number, of: number) => (of ? `${((n / of) * 100).toFixed(1)} %` : '');

/** Backend routes over the page's range: a row opens example traces; the route opens its endpoint page. */
export function RoutesTable({ routes, step = true }: { routes: ApiRoute[]; step?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <table className="t">
      <thead>
        <tr>
          <th />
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
        {routes.map((r, i) =>
          r.calls === 0 ? (
            <tr key={r.key}>
              <td />
              {step && <td className="muted">{r.step}</td>}
              <td><A to={endpointHref(r.key)} className="mono muted">{r.key}</A></td>
              <td colSpan={5} className="muted">no calls in the range</td>
            </tr>
          ) : (
            <Fragment key={r.key}>
              <tr className="click" onClick={() => setOpen(open === r.key ? null : r.key)}>
                <td className="chev">{open === r.key ? '⌄' : '›'}</td>
                {step && <td className="strong">{r.step}</td>}
                <td><A to={endpointHref(r.key)} className="mono">{r.key}</A></td>
                <td className="num">{n0(r.calls)}</td>
                <td className="num">{n0(r.c4)} <span className="muted">({share(r.c4, r.calls)})</span></td>
                <td className={`num ${r.c5 ? 'red' : 'muted'}`}>{r.c5}</td>
                <td className="num">{r.p95} ms</td>
                <td><Spark values={r.perDay} wide /></td>
              </tr>
              {open === r.key && (
                <tr className="sub">
                  <td />
                  <td colSpan={step ? 7 : 6}>
                    <span className="muted">Example traces · </span>
                    {[1, 2, 3].map((k) => {
                      const t = traceOf(r.key, i * 31 + k);
                      return (
                        <a key={k} href={href(t.href)} style={{ marginRight: 14 }} className="mono">
                          {t.id.slice(0, 8)} · {t.ms} ms
                        </a>
                      );
                    })}
                    <a href={href(exploreHref('tempo', `{ span.http.route = "${r.path}" && span.http.request.method = "${r.method}" }`))}>all traces of the route</a>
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
    <div style={{ display: 'flex', gap: 18, alignItems: 'center', fontSize: 12, margin: '2px 0 6px' }}>
      <span className="strong">{n0(calls)} calls</span>
      <span>{n0(c4)} 4xx</span>
      <span className={c5 ? 'red' : ''}>{c5} 5xx</span>
      {slow && (
        <span>
          slowest p95 <b className="strong">{slow.p95} ms</b> <span className="mono" style={{ fontSize: 10.5 }}>{slow.key}</span>
        </span>
      )}
      <span style={{ marginLeft: 'auto' }}><Spark values={perDay} wide /></span>
    </div>
  );
}

/** The alerts table of the flow and feature pages. */
export function AlertRows({ alerts }: { alerts: Alert[] }) {
  return (
    <table className="t tall">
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
                <span className="s2">{a.about}</span>
              </td>
              <td>
                {f ? <A to={featureHref(f.id)}>{f.name}</A> : '—'} · <A to={flowHref(a.flow)}>{a.flow}</A>
              </td>
              <td>
                {n0(a.now)}
                <span className="s2">{a.window}</span>
              </td>
              <td>
                {thresholdText(a)}
                <span className="s2">{overText(a)}</span>
              </td>
              <td>{a.owner}</td>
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
    <table className="t">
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
            <td><HealthBadge h={verdictOf(f).health} /></td>
            <td><A to={featureHref(f.id)}>{f.name}</A></td>
            <td>{f.persona}</td>
            <td><A to={flowHref(f.flow)}>{f.flow}</A></td>
            <td>
              {f.alerts.map((n) => (
                <A key={n} to={alertHref(n)} className="mono">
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

export function BPanel({ title, sub, end, children }: { title: ReactNode; sub?: ReactNode; end?: ReactNode; children: ReactNode }) {
  return (
    <Panel className="bpanel" title={title} sub={sub} end={end}>
      {children}
    </Panel>
  );
}

export const flowTitle = (id: string) => {
  const f = flowOf(id);
  return f ? `${f.id} ${f.title}` : id;
};
