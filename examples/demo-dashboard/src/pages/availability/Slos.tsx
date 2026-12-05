import { useState } from 'react';
import { day, n0, NOW, pct } from '../../synthetic/core';
import { PLATFORM, QUARTER, SLOS, STATUS, lastIncident, quarterMinutes, inQuarter, type SloRow, type Status } from '../../synthetic/availability';
import { A } from '../../router';
import { PageHeader, Panel, usePager } from '../../ui';
import { Kpi, Kpis, Radio } from '../kit-apps';
import { BASE, BudgetBar, ConsumerLink, StatusChip, SubNav, budget, noConsumer, sloHref, units, when } from './parts';

const ORDER: Status[] = ['freeze', 'reliability', 'care', 'ship'];

/** This week's decision: the platform's status, then every SLO worse than it. */
export function decision(slos: SloRow[]) {
  const base = PLATFORM.status;
  const rank = (s: Status) => ORDER.indexOf(s);
  const exceptions = slos.filter((r) => r.id !== PLATFORM.id && rank(r.status) < rank(base)).sort((a, b) => rank(a.status) - rank(b.status));
  return { base, exceptions };
}

export const SLO_WINDOW = <span className="tp" title="An SLO and its budget are a 28-day rolling window by policy">◷ 28-day SLO window</span>;

function Platform() {
  const p = PLATFORM;
  return (
    <Panel title="Platform">
      <Kpis>
        <Kpi label="Platform availability (28 d)" value={<A to={sloHref(p.id)}>{p.now} %</A>} sub={<>{units(p)} · target {p.target} %</>} />
        <Kpi label="Platform budget left" value={budget(p.left)} sub={<><StatusChip status={p.status} /> {p.bad.toFixed(1)} of {p.allowed.toFixed(1)} bad minutes allowed for the minutes measured</>} />
        <Kpi
          label={`Hard-down minutes, ${QUARTER.label}`}
          value={`${quarterMinutes} min`}
          sub={<>{Math.round((quarterMinutes / QUARTER.allowed9995) * 100)} % of a 99.95 % quarter ({QUARTER.allowed9995} min) · {inQuarter.length} windows</>}
        />
        <Kpi
          label="Last incident (measured)"
          value={<A to={`${BASE}/incidents`}>{day(lastIncident.start)} · {lastIncident.down} min</A>}
          sub={<>{when(lastIncident.start)} · the probe · RTO 5 min {lastIncident.rtoMet ? 'met' : 'missed'}</>}
        />
      </Kpis>
    </Panel>
  );
}

function Decision() {
  const d = decision(SLOS);
  return (
    <Panel title="This week" end={<A to={`${BASE}/policy`}>Policy →</A>}>
      <p className="decision">
        {STATUS[d.base].text} for the platform{d.exceptions.length === 0 ? ' and every journey' : ''}.
        {d.exceptions.length > 0 && (
          <>
            {' '}Exceptions:{' '}
            {d.exceptions.map((r, i) => (
              <span key={r.id}>
                {i > 0 && '; '}
                <A to={sloHref(r.id)}>{r.name}</A> {STATUS[r.status].text.toLowerCase()} ({budget(r.left)} left)
              </span>
            ))}
            .
          </>
        )}
      </p>
      <p className="muted small">
        Computed from each SLO’s budget left through the policy thresholds (≥ 50 % ship features, 25–50 % ship with care, 0–25 % reliability first, &lt; 0 feature
        freeze). Read every Monday by the owners below the policy.
      </p>
    </Panel>
  );
}

type Filter = 'all' | Status;
const FILTERS: { value: Filter; label: string; test: (r: SloRow) => boolean }[] = [
  { value: 'all', label: 'All', test: () => true },
  ...ORDER.map((s) => ({ value: s as Filter, label: STATUS[s].text, test: (r: SloRow) => r.status === s })),
];

function Table() {
  const [f, setF] = useState<Filter>('all');
  const test = FILTERS.find((x) => x.value === f)!.test;
  const rows = SLOS.filter(test);
  const { shown, pager } = usePager(rows, 25);
  return (
    <>
      <Radio value={f} onChange={setF} options={FILTERS.map((x) => ({ value: x.value, label: `${x.label} ${SLOS.filter(x.test).length}` }))} />
      {rows.length === 0 && <p className="muted small">No SLO has this status.</p>}
      <table className="t" hidden={rows.length === 0}>
        <thead>
          <tr>
            <th>SLO</th>
            <th>Flow</th>
            <th>SLI (good / valid)</th>
            <th>Target</th>
            <th>Current</th>
            <th>Budget left</th>
            <th>Top budget consumer</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.id} className={`vtop ${r.status === 'freeze' ? 'freeze' : ''}`}>
              <td><A to={sloHref(r.id)}>{r.name}</A></td>
              <td>{r.flow}</td>
              <td className="wrap" style={{ maxWidth: 230 }}>{r.sli}{r.kind === 'requests' && !r.sli.includes('under') && '*'}</td>
              <td>{r.target} %</td>
              <td>
                {r.now.toFixed(3)} %<span className="sub">{units(r)}</span>
              </td>
              <td><BudgetBar left={r.left} />{budget(r.left)}</td>
              <td className="wrap">{r.consumer ? <ConsumerLink c={r.consumer} /> : <span className="muted">{noConsumer(r)}</span>}</td>
              <td><StatusChip status={r.status} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      {pager}
    </>
  );
}

export function Slos() {
  return (
    <div className="page">
      <PageHeader time={false} right={SLO_WINDOW} title="Availability" sub="Can helpers and staff use Tendlo, and do we ship features this week? One SLO per user journey, 28-day rolling window." />
      <SubNav at="slos" />
      <Platform />
      <Decision />
      <Panel title="SLOs by user journey" end={`28-day window to ${when(NOW)} (last full hour) · budget left = 1 − error ratio ÷ (1 − target)`}>
        <Table />
        <p className="muted small">
          * server-side: a request that never reached the API is not counted; the platform SLO counts those minutes. Valid requests exclude 4xx. Latency SLIs count
          requests over 1 s. Job SLIs count runs after all retries. Crash-free sessions come from the apps’ own session tracking ({pct(SLOS[0]!.now, 2)} for the
          Helper app over {n0(SLOS[0]!.valid)} sessions).
        </p>
      </Panel>
    </div>
  );
}
