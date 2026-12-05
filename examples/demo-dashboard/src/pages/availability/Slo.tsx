import { day, n0, NOW } from '../../synthetic/core';
import { STATUS, backtest, outages28, sloById, type SloRow } from '../../synthetic/availability';
import { A, exploreHref } from '../../router';
import { Building, PageHeader, Panel, usePager } from '../../ui';
import { CategoryChart, Kpi, Kpis, TimeChart } from '../kit-apps';
import { SLO_WINDOW } from './Slos';
import { BASE, ConsumerLink, IncidentTable, StatusChip, SubNav, budget, burn, endpointHref, units, when } from './parts';

const pctFmt = (v: number) => `${Math.round(v * 100)} %`;

function Head({ d }: { d: SloRow }) {
  return (
    <Panel title={d.name} sub={d.sli}>
      <Kpis>
        <Kpi label="Availability, last 28 days" value={`${d.now.toFixed(3)} %`} sub={<>{units(d)} · target {d.target} %</>} />
        <Kpi
          label="Error budget left"
          value={budget(d.left)}
          sub={<>{n0(d.bad)} bad of {d.allowed.toFixed(d.allowed < 10 ? 2 : 0)} the target allows for the {n0(d.valid)} measured{d.kind === 'minutes' && <> · the whole 28-day budget is {(40320 * (1 - d.target / 100)).toFixed(1)} min</>}</>}
        />
        <Kpi label="Burn rate, last hour" value={burn(d.burn.h1)} sub={<>6 h {burn(d.burn.h6)} · 3 d {burn(d.burn.d3)} · page at 14.4× (1 h) or 6× (6 h), ticket at 1× (3 d)</>} />
        <Kpi label="Status" value={<StatusChip status={d.status} />} sub={<>{STATUS[d.status].text}: <A to={`${BASE}/policy`}>policy</A> · owner {d.owner}</>} />
      </Kpis>
      {d.consumer && (
        <p className="muted small">
          Top budget consumer in 28 days: <ConsumerLink c={d.consumer} />
        </p>
      )}
      <p className="muted small">28 days to {when(NOW)} (last full hour). The SLI comes from the recording rules the ouo collector’s metrics feed.</p>
    </Panel>
  );
}

function Routes({ d }: { d: SloRow }) {
  const latency = d.sli.includes('under');
  const { shown, pager } = usePager(d.routes, 20);
  return (
    <Panel title="Endpoints eating the budget" end={`28 days · ${latency ? 'requests over 1 s' : '5xx'} per route · ${d.routes.length} route${d.routes.length === 1 ? '' : 's'}`}>
      <table className="t">
        <thead>
          <tr>
            <th>Endpoint</th>
            <th className="num">{latency ? 'Over 1 s' : '5xx'}</th>
            <th className="num">Valid requests</th>
            <th className="num">{latency ? 'Slow ratio' : 'Error ratio'}</th>
            <th className="num">Share of budget spent</th>
            <th>Traces</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.method + r.route}>
              <td><A to={endpointHref(r.method, r.route)}>{r.method} {r.route}</A></td>
              <td className="num">{n0(r.bad)}</td>
              <td className="num">{n0(r.valid)}</td>
              <td className="num">{((r.bad / r.valid) * 100).toFixed(2)} %</td>
              <td className="num">{r.bad > 0 && d.bad > 0 ? `${Math.round((r.bad / d.bad) * 100)} %` : '–'}</td>
              <td>
                <A to={exploreHref('tempo', `{ span.http.route = "${r.route}" && span.http.request.method = "${r.method}"${latency ? ' && duration > 1s' : ' && span.http.response.status_code >= 500'} }`)}>last 7 days</A>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {pager}
    </Panel>
  );
}

export function Slo({ id }: { id: string }) {
  const d = sloById(id);
  if (!d) return <Building title={`SLO ${id}`} what="No SLO has this id. The list of SLOs is on the Availability page." />;
  const platform = id === 'admin-api';
  const unit = { minutes: 'bad minutes', requests: 'bad requests', jobs: 'failed runs', sessions: 'crashed sessions' }[d.kind];
  return (
    <div className="page">
      <PageHeader
        time={false}
        right={SLO_WINDOW}
        title={d.name}
        sub={platform ? 'Is the API reachable at all, and how much of the 28-day budget is left?' : 'How much of this SLO’s 28-day budget is left, and what is spending it?'}
      />
      <SubNav at="slos" />
      <Head d={d} />
      <Panel title={`Error budget left, 28-day window (${d.target} %)`} end="one point per day, the last at the last full hour">
        <TimeChart
          series={[{ name: 'budget left', points: d.burnDown.map((p) => ({ t: p.t, v: p.v })) }]}
          fmt={pctFmt}
          min={Math.min(0, ...d.burnDown.map((p) => p.v)) - 0.05}
          max={1}
          lines={[{ v: 0.5, text: '50 %' }, { v: 0.25, text: '25 %' }, { v: 0, text: '0 %' }]}
        />
      </Panel>
      <Panel title={`${unit[0]!.toUpperCase()}${unit.slice(1)} per day (the SLI)`} end="Berlin days, last 28">
        {d.perDay.every((x) => x.bad === 0) ? (
          <p className="muted small">None in the window: no {unit} on any of the 28 days.</p>
        ) : (
          <CategoryChart bars={d.perDay.map((x) => ({ label: day(x.t), v: x.bad }))} />
        )}
      </Panel>
      <Panel title="Burn rate per hour, last 7 days (log scale)" end="error ratio of the hour ÷ (1 − target)">
        {d.burnHours.some((p) => p.v !== null) ? (
          <TimeChart
            log
            series={[{ name: 'burn rate', points: d.burnHours }]}
            min={0.01}
            max={20}
            fmt={(v) => `${v}×`}
            lines={[{ v: 14.4, text: '14.4× page (1 h)' }, { v: 6, text: '6× page (6 h)' }, { v: 1, text: '1× ticket (3 d)' }]}
          />
        ) : (
          <p className="muted small">No bad unit in the last 7 days: the burn rate is 0.</p>
        )}
      </Panel>
      {platform && (
        <Panel title="Error budget left since the record began (zero-write minutes)" end="one point per day: the 28 days before it, holidays not counted">
          <TimeChart series={[{ name: 'budget left (zero writes)', points: backtest }]} fmt={pctFmt} max={1} lines={[{ v: 0.5, text: '50 %' }, { v: 0.25, text: '25 %' }, { v: 0, text: '0 %' }]} />
          <p className="muted small">
            Lowest: {budget(Math.min(...backtest.map((p) => p.v)))}. {backtest.filter((p) => p.v < 0).length} days below 0 (feature freeze by the policy). Zero writes see
            whole 5-minute buckets and miss partial outages; the probe chart above is the minute-level SLI.
          </p>
        </Panel>
      )}
      {platform && (
        <Panel title="Incidents in the current window" end={<A to={`${BASE}/incidents`}>Incidents & RTO</A>}>
          <IncidentTable rows={outages28} />
          <p className="muted small">Zero writes: Postgres, 5-minute buckets; probe: bad minutes of this SLI. Postmortem rule: one incident over 20 % of the 28-day budget (8 min).</p>
        </Panel>
      )}
      {d.kind === 'requests' && <Routes d={d} />}
    </div>
  );
}
