import { useState } from 'react';
import { day, dayHm, hms, n0 } from '../../synthetic/core';
import { INCIDENTS, POLICY_VERSION, STATUS, type Consumer, type Incident, type SloRow, type Status } from '../../synthetic/availability';
import { A } from '../../router';
import { Badge, usePager } from '../../ui';
import { Radio, SubTabs } from '../kit-apps';

// The availability pages are on the 28-day SLO window, not the page's time range: an SLO and its
// budget are a 28-day rolling window by policy. Every page carries the same sub tabs.

export const BASE = 'availability';
export const sloHref = (id: string) => `${BASE}/slo/${id}`;
export const endpointHref = (method: string, route: string) => `endpoints/route?r=${encodeURIComponent(`${method} ${route}`)}`;
export const budget = (left: number) => `${Math.round(left * 100)} %`;
export const burn = (b: number) => `${b < 0.1 ? b.toFixed(2) : b.toFixed(1)}×`;

export function units(r: SloRow) {
  const u = { requests: ['bad requests', 'valid requests'], sessions: ['crashed sessions', 'sessions'], minutes: ['bad minutes', 'minutes'], jobs: ['failed runs', 'job runs'] }[r.kind];
  return `${n0(r.bad)} ${r.bad === 1 ? u[0]!.replace('minutes', 'minute').replace(/s$/, '') : u[0]} of ${n0(r.valid)} ${u[1]}`;
}

export function SubNav({ at }: { at: 'slos' | 'incidents' | 'policy' }) {
  return (
    <SubTabs
      tabs={[
        { label: 'SLOs', to: BASE, on: at === 'slos' },
        { label: 'Incidents & RTO', to: `${BASE}/incidents`, on: at === 'incidents' },
        { label: 'Error-budget policy', to: `${BASE}/policy`, on: at === 'policy' },
      ]}
      aside={POLICY_VERSION}
    />
  );
}

export const StatusChip = ({ status }: { status: Status }) => <Badge tone={STATUS[status].tone}>{STATUS[status].text}</Badge>;

export function BudgetBar({ left }: { left: number }) {
  const c = left >= 0.5 ? 'var(--green)' : left >= 0.25 ? 'var(--blue)' : left >= 0 ? 'var(--orange)' : 'var(--red)';
  const w = left < 0 ? 100 : Math.max(0, Math.min(1, left)) * 100;
  return (
    <span className="bbar">
      <i style={{ width: `${w}%`, background: c }} />
    </span>
  );
}

export function ConsumerLink({ c }: { c: Consumer }) {
  const share = c.share > 0 && c.share < 1 ? ` · ${Math.round(c.share * 100)} % of the bad` : '';
  if (c.kind === 'job')
    return (
      <>
        <A to={`jobs/run?queue=${encodeURIComponent(c.queue)}`} className="mono">{c.queue}</A>
        <span className="sub">{n0(c.bad)} failed run{c.bad === 1 ? '' : 's'}{share}</span>
      </>
    );
  if (c.kind === 'error')
    return (
      <>
        <A to={`${c.app}/errors/${c.group}`}>{c.title}</A>
        <span className="sub">{n0(c.bad)} crashed sessions{share}</span>
      </>
    );
  return (
    <>
      <A to={endpointHref(c.method, c.route)}>{c.method} {c.route}</A>
      <span className="sub">{n0(c.bad)} {c.slow ? 'over 1 s' : '× 5xx'}{share}</span>
    </>
  );
}

export function noConsumer(r: SloRow) {
  if (r.kind === 'minutes') return r.bad > 0 ? 'see the outages on its page' : 'no bad minute';
  return r.valid > 0 ? 'nothing bad in 28 days' : 'no traffic';
}

export const RtoChip = ({ met, na }: { met: boolean; na?: boolean }) =>
  na ? <Badge tone="grey">not counted</Badge> : <Badge tone={met ? 'green' : 'red'}>{met ? 'Met' : 'Missed'}</Badge>;

/** What the backend and the people saw at the time of a window. */
export function WindowLinks() {
  return (
    <span style={{ display: 'inline-flex', gap: 8 }}>
      <A to="overview">Overview</A>
      <A to="endpoints">Endpoints</A>
      <A to="sessions">Sessions</A>
    </span>
  );
}

type Filter = 'all' | 'missed' | 'postgres' | 'probe' | 'both' | 'holiday';
const FILTERS: { value: Filter; label: string; test: (r: Incident) => boolean }[] = [
  { value: 'all', label: 'All', test: () => true },
  { value: 'missed', label: 'RTO missed', test: (r) => !r.rtoMet && !r.holiday },
  { value: 'postgres', label: 'Zero writes', test: (r) => r.zeroWrite !== undefined },
  { value: 'probe', label: 'Probe', test: (r) => r.probe !== undefined },
  { value: 'both', label: 'Both', test: (r) => r.zeroWrite !== undefined && r.probe !== undefined },
  { value: 'holiday', label: 'Holidays (not counted)', test: (r) => !!r.holiday },
];

export function IncidentTable({ rows = INCIDENTS }: { rows?: Incident[] }) {
  const [f, setF] = useState<Filter>('all');
  const test = FILTERS.find((x) => x.value === f)!.test;
  const shown = rows.filter(test);
  const { shown: page, pager } = usePager(shown, 25);
  return (
    <>
      <Radio value={f} onChange={setF} options={FILTERS.map((x) => ({ value: x.value, label: `${x.label} ${rows.filter(x.test).length}` }))} />
      {shown.length === 0 ? (
        <p className="muted small">No window in this tab.</p>
      ) : (
        <table className="t">
          <thead>
            <tr>
              <th>Date</th>
              <th>Window (Berlin)</th>
              <th>Hard down</th>
              <th>Zero writes</th>
              <th>Probe</th>
              <th>Usual writes / 5 min</th>
              <th>Cause</th>
              <th>RTO 5 min</th>
              <th>At that time</th>
            </tr>
          </thead>
          <tbody>
            {page.map((r) => (
              <tr key={r.start} className={`vtop ${r.holiday ? 'dim' : ''}`}>
                <td>
                  {r.probe !== undefined ? <A to={sloHref('admin-api')}>{day(r.start)}</A> : day(r.start)}
                  {r.holiday && <span className="sub">{r.holiday}</span>}
                </td>
                <td>
                  {hms(r.start).slice(0, 5)} – {hms(r.end).slice(0, 5)}
                  <span className="sub">{Math.round((r.end - r.start) / 60_000)} min window</span>
                </td>
                <td>{r.down} min</td>
                <td>{r.zeroWrite !== undefined ? `${r.zeroWrite} min` : '–'}</td>
                <td>{r.probe !== undefined ? `${r.probe} bad min` : '–'}</td>
                <td>{r.usual ? `≥ ${r.usual}` : '–'}</td>
                <td className="wrap" style={{ maxWidth: 260 }}>{r.cause}</td>
                <td><RtoChip met={r.rtoMet} na={!!r.holiday} /></td>
                <td><WindowLinks /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {pager}
    </>
  );
}

export const when = (ms: number) => dayHm(ms);
