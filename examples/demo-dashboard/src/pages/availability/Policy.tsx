import { day } from '../../synthetic/core';
import { OWNERS, PLANNED, RECORD_FROM, RULE, SLOS, STATUS, TRIGGERS, backtest, statusOf, type Status } from '../../synthetic/availability';
import { A } from '../../router';
import { PageHeader, Panel } from '../../ui';
import { TimeChart } from '../kit-apps';
import { BASE, StatusChip, SubNav, budget, sloHref } from './parts';

function Cards() {
  const ship = SLOS.filter((r) => r.status === 'ship');
  const other = SLOS.filter((r) => r.status !== 'ship').sort((a, b) => a.left - b.left);
  return (
    <div className="cards">
      {other.map((r) => (
        <div key={r.id} className="card">
          <StatusChip status={r.status} />
          <div className="ct"><A to={sloHref(r.id)}>{r.name}</A>: {budget(r.left)} left</div>
          <div className="cd">{RULE.find((x) => x.status === r.status)?.what}</div>
        </div>
      ))}
      {ship.length > 0 && (
        <div className="card">
          <StatusChip status="ship" />
          <div className="ct">{ship.length === SLOS.length ? 'Every SLO' : `${ship.length} SLOs`} at 50 % or more</div>
          <div className="cd">{ship.map((r) => r.name).join(', ')}</div>
        </div>
      )}
    </div>
  );
}

function Backtest() {
  const days: Record<Status, number> = { ship: 0, care: 0, reliability: 0, freeze: 0 };
  for (const p of backtest) days[statusOf(p.v)]++;
  const mondays = backtest.filter((p) => new Date(p.t).getDay() === 1 && statusOf(p.v) !== 'ship').reverse();
  return (
    <Panel title={`What this page would have said: the platform since ${day(RECORD_FROM)} (backtest)`} sub="28-day budget at 99.9 % per day, from zero-write minutes" end={<A to={`${BASE}/incidents`}>Incidents & RTO</A>}>
      <TimeChart
        series={[{ name: 'platform budget left', points: backtest }]}
        fmt={(v) => `${Math.round(v * 100)} %`}
        max={1}
        lines={[{ v: 0.5, text: 'ship ≥ 50 %' }, { v: 0.25, text: 'care ≥ 25 %' }, { v: 0, text: 'freeze < 0' }]}
      />
      <table className="t" style={{ width: 'auto', minWidth: 320 }}>
        <thead>
          <tr>
            <th>Status</th>
            <th>Days since {day(backtest[0]!.t)}</th>
          </tr>
        </thead>
        <tbody>
          {(['ship', 'care', 'reliability', 'freeze'] as Status[]).map((s) => (
            <tr key={s}>
              <td><StatusChip status={s} /></td>
              <td>{days[s]} of {backtest.length}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">
        {mondays.length === 0
          ? 'Every Monday in the record would have said: ship features.'
          : `Mondays that would not have said “ship features”: ${mondays
              .slice(0, 8)
              .map((p) => `${day(p.t)} ${STATUS[statusOf(p.v)].text.toLowerCase()} (${budget(p.v)})`)
              .join('; ')}${mondays.length > 8 ? `; ${mondays.length - 8} more` : ''}.`}{' '}
        The platform only; public holidays are not counted.
      </p>
    </Panel>
  );
}

export function Policy() {
  return (
    <div className="page">
      <PageHeader
        time={false}
        right={<span className="tp">◷ 28-day budgets · backtest since {day(RECORD_FROM)}</span>}
        title="Error-budget policy"
        sub="What do we do this week: ship features or work on reliability? Planned work and provider outages count, because helpers are stopped either way."
      />
      <SubNav at="policy" />
      <Panel title="Decision for this week">
        <Cards />
      </Panel>
      <Backtest />
      <Panel title="The rule" end="per SLO, 28-day rolling budget, read every Monday">
        <table className="t">
          <tbody>
            {RULE.map((r) => (
              <tr key={r.status} className="vtop">
                <td style={{ width: 70 }}>{r.band}</td>
                <td style={{ width: 110 }}><StatusChip status={r.status} /></td>
                <td className="wrap">{r.what}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
      <Panel title="Triggers that do not wait for Monday">
        <table className="t">
          <thead>
            <tr>
              <th>When</th>
              <th>Then</th>
              <th>Alert rule</th>
            </tr>
          </thead>
          <tbody>
            {TRIGGERS.map((t) => (
              <tr key={t.when} className="vtop">
                <td className="wrap">{t.when}</td>
                <td className="wrap">{t.then}</td>
                <td className="muted mono">{t.rule}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">The burn rates these triggers read are on each SLO’s page (1 h, 6 h, 3 d).</p>
      </Panel>
      <Panel title="Who owns what" end="roles, not people">
        <table className="t">
          <thead>
            <tr>
              <th>SLO</th>
              <th>Owner</th>
              <th>Paged</th>
              <th>Read on Monday by</th>
            </tr>
          </thead>
          <tbody>
            {OWNERS.map((o) => (
              <tr key={o.slo}>
                <td>{o.slo}</td>
                <td>{o.owner}</td>
                <td>{o.paged}</td>
                <td>{o.reads}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
      <Panel title="Planned work and exceptions">
        <div className="cards">
          {PLANNED.map((p) => (
            <div key={p.title} className="card">
              <div className="ct" style={{ marginTop: 0 }}>{p.title}</div>
              <div className="cd">{p.text}</div>
            </div>
          ))}
        </div>
      </Panel>
      <p className="muted small">Agreed by the head of engineering and the backend, infra, mobile and web leads on 3 Nov.</p>
    </div>
  );
}
