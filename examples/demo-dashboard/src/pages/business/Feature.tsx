import { NOW, dayHm, n0, rng } from '../../synthetic/core';
import { ALERTS } from '../../synthetic/alerts';
import { FEATURES, apiOf, featureOf, routesOf, verdictOf } from '../../synthetic/features';
import { SIX_MONTHS, flowOf } from '../../synthetic/flows';
import { A } from '../../router';
import { Badge, PageHeader } from '../../ui';
import { AlertRows, BPanel, Cols, HealthDot, Kpi, RoutesTable, Stat, Stats, featureHref, flowHref, healthTone } from './parts';

export function FeaturePage({ id }: { id: string }) {
  const f = featureOf(id);
  if (!f) {
    return (
      <div className="page">
        <PageHeader title="Features" time={false} />
        <BPanel title="Not found">
          <p>No feature {id}.</p>
          <A to="features">← All features</A>
        </BPanel>
      </div>
    );
  }
  const n = `3.${FEATURES.indexOf(f) + 1}`;
  const flow = flowOf(f.flow)!;
  const v = verdictOf(f);
  const api = apiOf(routesOf([f.id]));
  const alerts = ALERTS.filter((a) => f.alerts.includes(a.n));
  const main = alerts.find((a) => a.state === 'firing') ?? alerts[0];
  const others = FEATURES.filter((x) => x.flow === f.flow && x.id !== f.id);
  // The flow's funnel when this is the flow's first measured feature.
  const funnel = FEATURES.find((x) => x.flow === f.flow && x.outcome)?.id === f.id ? flow.funnel : undefined;
  const r = rng(f.id.length * 97 + f.alerts.length);

  return (
    <div className="page">
      <PageHeader title={`${n} ${f.name}`} sub={f.about} />
      <div className="chips">
        <Badge>{f.persona}</Badge>
        <Badge>{f.platform}</Badge>
        <span className="muted">in</span> <A to={flowHref(f.flow)}>{f.flow} {flow.title}</A> · <A to="features">all features</A>
      </div>

      <Stats>
        <Stat label="Health" value={<span style={{ fontSize: 12, display: 'inline-flex', gap: 6, alignItems: 'center' }}><HealthDot h={v.health} /> {v.health === 'nosignal' ? 'no signal' : v.health}</span>} tone={healthTone(v.health)}>
          {v.why.map((w) => <div key={w}>{w}</div>)}
        </Stat>
        <Stat label="API calls" value={api.routes.length ? n0(api.calls) : '—'} tone="blue">{api.routes.length} routes<br />production API, the time range above</Stat>
        <Stat label="Errors" value={api.calls ? `${(((api.c4 + api.c5) / api.calls) * 100).toFixed(1)} %` : '—'} tone={api.c5 ? 'orange' : 'green'}>{n0(api.c4)} 4xx · {api.c5} 5xx</Stat>
        <Stat label="Slowest route, p95" value={api.slowest ? `${api.slowest.p95} ms` : '—'} tone="blue">{api.slowest?.key ?? 'no traffic'}</Stat>
      </Stats>

      {(f.adoption || f.outcome || alerts.length > 0) && (
        <BPanel title="KPI tiles">
          <div className="kpis">
            {f.adoption && <Kpi label="Adoption" value={f.adoption.v.split(' ')[0]!} sub={`${f.adoption.v.split(' ').slice(1).join(' ')}, ${f.adoption.sub}`} />}
            {f.outcome && <Kpi label="Outcome success" value={`${f.outcome.pct} %`} sub={f.outcome.text} />}
            {f.outcomeText && <Kpi label="Outcome" value={f.outcomeText.v} sub={f.outcomeText.sub} />}
            {f.outcome && <Kpi label="Time to outcome" value={`${r.int(2, 40)} min`} sub={`p50 · p90 ${(r.int(8, 30) / 10).toFixed(1)} h`} />}
            {main && <Kpi label="Silent failure" value={n0(main.now)} sub={main.about.toLowerCase()} alert={main.n} />}
          </div>
        </BPanel>
      )}

      <div className="two">
        {funnel ? (
          <BPanel title="Outcome funnel, last full month">
            <div className="hfun">
              {funnel.steps.map((s, k) => {
                const prev = funnel.steps[k - 1]?.n;
                return (
                  <div key={s.label} style={{ display: 'contents' }}>
                    <span>{s.label}</span>
                    <span className="b"><i style={{ width: `${(s.n / funnel.steps[0]!.n) * 100}%` }} /></span>
                    <span>
                      <b className="strong" style={{ fontWeight: 400 }}>{n0(s.n)}</b>{' '}
                      {prev && prev > s.n && <span className="muted">−{n0(prev - s.n)} ({(((prev - s.n) / prev) * 100).toFixed(1)} %)</span>}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="foot">Read {dayHm(NOW)} (Europe/Berlin), production database replica.</div>
          </BPanel>
        ) : f.trend ? (
          <BPanel title="Trend per month" sub="calendar months, Europe/Berlin">
            <Cols values={f.trend} labels={SIX_MONTHS} />
          </BPanel>
        ) : (
          <BPanel title="Outcome">
            <div className="muted" style={{ fontSize: 11 }}>No outcome query for this feature yet: its health comes from its alerts and its routes.</div>
          </BPanel>
        )}
        <BPanel title="Business alerts">
          {alerts.length ? <AlertRows alerts={alerts} /> : <div className="muted" style={{ fontSize: 11 }}>No business alert reads this feature yet.</div>}
        </BPanel>
      </div>

      {funnel && f.trend && (
        <BPanel title="Trend per month" sub="calendar months, Europe/Berlin">
          <Cols values={f.trend} labels={SIX_MONTHS} />
        </BPanel>
      )}

      <BPanel title="Backend routes" sub="the time range above · Mimir, production API" end={<A to="endpoints">All endpoints →</A>}>
        {api.routes.length ? <RoutesTable routes={api.routes} step={false} /> : <div className="muted" style={{ fontSize: 11 }}>No backend route: the feature runs as a job or outside the API.</div>}
      </BPanel>

      {main && main.state === 'firing' && (
        <BPanel title={`Who is affected: ${main.name.toLowerCase()}`} sub="counts (c1); the rows behind each count are on the alert's page (c2)">
          <table className="t" style={{ maxWidth: 560 }}>
            <thead>
              <tr>
                <th>Age</th>
                <th className="num">{main.unit}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>in the rule's window ({main.window})</td>
                <td className="num">{n0(main.now)}</td>
                <td><A to={`business-alerts/${main.n}`}>the rows →</A></td>
              </tr>
              <tr>
                <td>the week before</td>
                <td className="num">{n0(main.history[24] ?? 0)}</td>
                <td />
              </tr>
            </tbody>
          </table>
        </BPanel>
      )}

      <BPanel title={`Other features in ${f.flow} ${flow.title}`}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11.5 }}>
          {others.map((o) => (
            <span key={o.id}>
              <HealthDot h={verdictOf(o).health} /> <A to={featureHref(o.id)}>{o.name}</A>
            </span>
          ))}
        </div>
      </BPanel>
      <div className="foot">Business numbers: the production database (read-only replica), in each panel's own window (a calendar month, 30 or 90 days), not the time range. Routes and API calls: the time range above. Times are Europe/Berlin.</div>
    </div>
  );
}
