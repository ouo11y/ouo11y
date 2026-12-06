import { NOW, dayHm, n0 } from '../../model/core';
import { ALERTS } from '../../model/alerts';
import { FEATURES, apiOf, featureNo, featureOf, routesOf, verdictOf } from '../../model/features';
import { SIX_MONTHS, flowOf } from '../../model/flows';
import { A } from '../../router';
import { AlertRows, BPanel, Badge, Cols, HealthDot, Kpi, NotFound, Page, Spark, Tile, Tiles, endpointHref, featureHref, flowHref, healthTone, routeTracesHref } from './parts';

export function FeaturePage({ id }: { id: string }) {
  const f = featureOf(id);
  if (!f) return <NotFound title="Features" what={`No feature ${id}.`} back="All features" backTo="features" />;
  const flow = flowOf(f.flow)!;
  const v = verdictOf(f);
  const api = apiOf(routesOf([f.id]));
  const alerts = ALERTS.filter((a) => f.alerts.includes(a.n));
  const main = alerts.find((a) => a.state === 'firing') ?? alerts[0];
  const others = FEATURES.filter((x) => x.flow === f.flow && x.id !== f.id);
  // The flow's funnel when this is the flow's first measured feature.
  const funnel = FEATURES.find((x) => x.flow === f.flow && x.outcome)?.id === f.id ? flow.funnel : undefined;
  const errPct = api.calls ? ((api.c4 + api.c5) / api.calls) * 100 : null;

  return (
    <Page title={`${featureNo(f)} ${f.name}`} sub={f.about}>
      <div className="chips">
        <span className="pill">{f.flow}</span>
        <span className="pill">{f.persona}</span>
        <span className="pill">{f.platform}</span>
        <span className="muted">in</span> <A to={flowHref(f.flow)}>{f.flow} {flow.title}</A> · <A to="features">all features</A>
      </div>

      <Tiles kind="top" fill>
        <Tile label="Health" value={<span style={{ fontSize: 14, display: 'inline-flex', gap: 6, alignItems: 'center', fontWeight: 400 }}><HealthDot h={v.health} /> {v.health === 'nosignal' ? 'no signal' : v.health}</span>} tone={healthTone(v.health)}>
          {v.why.map((w) => <div key={w}>{w}</div>)}
        </Tile>
        <Tile label="API calls" value={api.routes.length ? n0(api.calls) : '—'}>{api.routes.length} routes<br />production API, the time range above</Tile>
        <Tile label="Errors" value={errPct === null ? '—' : `${errPct.toFixed(1)} %`} tone={api.c5 ? 'orange' : 'green'}>{n0(api.c4)} 4xx · {api.c5} 5xx</Tile>
        <Tile label="Slowest route, p95" value={api.slowest ? `${api.slowest.p95} ms` : '—'}>{api.slowest?.key ?? 'no traffic'}</Tile>
      </Tiles>

      {(f.adoption || f.outcome || f.outcomeText || alerts.length > 0) && (
        <BPanel title="KPI tiles">
          <Tiles kind="kpi">
            {f.adoption && <Kpi label="Adoption" value={f.adoption.v.split(' ')[0]!} sub={`${f.adoption.v.split(' ').slice(1).join(' ')}, ${f.adoption.sub}`} />}
            {f.outcome && <Kpi label="Outcome success" value={`${f.outcome.pct} %`} sub={f.outcome.text} />}
            {f.outcomeText && <Kpi label="Outcome" value={f.outcomeText.v} sub={f.outcomeText.sub} />}
            {f.timeToOutcome && <Kpi label="Time to outcome" value={f.timeToOutcome.p50} sub={`p50 · p90 ${f.timeToOutcome.p90}`} />}
            {main && <Kpi label="Silent failure" value={n0(main.now)} sub={main.about.toLowerCase()} alert={main.n} />}
          </Tiles>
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
                      <span style={{ fontSize: 14 }}>{n0(s.n)}</span>{' '}
                      {prev && prev > s.n && <span className="muted">−{n0(prev - s.n)} ({(((prev - s.n) / prev) * 100).toFixed(1)} %)</span>}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="note">Read {dayHm(NOW)} (Europe/Berlin), production database replica.</div>
          </BPanel>
        ) : f.trend ? (
          <BPanel title="Trend per month" sub="calendar months, Europe/Berlin">
            <Cols values={f.trend} labels={SIX_MONTHS} />
          </BPanel>
        ) : (
          <BPanel title="Outcome">
            <div className="muted">No outcome query for this feature yet: its health comes from its alerts and its routes.</div>
          </BPanel>
        )}
        <BPanel title="Business alerts">
          {alerts.length ? <AlertRows alerts={alerts} /> : <div className="muted">No business alert reads this feature yet.</div>}
        </BPanel>
      </div>

      {funnel && f.trend && (
        <BPanel title="Trend per month" sub="calendar months, Europe/Berlin">
          <Cols values={f.trend} labels={SIX_MONTHS} />
        </BPanel>
      )}

      <BPanel title="Backend routes" sub="the time range above · Mimir, production API" end={<A to="endpoints">All endpoints →</A>}>
        {api.routes.length ? (
          <>
            <table className="bt mid">
              <thead>
                <tr><th>Endpoint</th><th className="num">Calls</th><th className="num">4xx</th><th className="num">5xx</th><th className="num">P95</th><th>Per day</th><th /></tr>
              </thead>
              <tbody>
                {api.routes.map((r) => (
                  <tr key={r.key}>
                    <td><A to={endpointHref(r.key)}>{r.key}</A></td>
                    <td className="num">{n0(r.calls)}</td>
                    <td className="num">{n0(r.c4)} <span className="s muted" style={{ display: 'inline' }}>{r.calls ? ((r.c4 / r.calls) * 100).toFixed(1) : 0} %</span></td>
                    <td className={`num ${r.c5 ? 'red' : ''}`}>{r.c5}</td>
                    <td className="num">{r.calls ? `${r.p95} ms` : '—'}</td>
                    <td>{r.calls > 0 && <Spark values={r.perDay} />}</td>
                    <td className="num">{r.calls > 0 ? <A to={routeTracesHref(r)}>traces</A> : <span className="s muted">no calls</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="note">A route opens its endpoint page (status codes, latency percentiles, traces, releases); “traces” opens Grafana's Explore filtered to the route.</div>
          </>
        ) : (
          <div className="muted">No backend route: the feature runs as a job or outside the API.</div>
        )}
      </BPanel>

      {main && main.state === 'firing' && (
        <BPanel title={`Who is affected: ${main.name.toLowerCase()}`} sub="Counts (c1). The rows behind each count are on the alert's page (c2).">
          <table className="bt tc">
            <thead>
              <tr><th>Window</th><th>{main.unit[0]!.toUpperCase() + main.unit.slice(1)}</th><th /></tr>
            </thead>
            <tbody>
              <tr><td>the rule's window ({main.window})</td><td>{n0(main.now)}</td><td><A to={`business-alerts/${main.n}`}>the rows →</A></td></tr>
              <tr><td>the week before</td><td>{n0(main.history[24] ?? 0)}</td><td /></tr>
            </tbody>
          </table>
          <div className="note">Read {dayHm(NOW)} (Europe/Berlin), production database replica.</div>
        </BPanel>
      )}

      <BPanel title={`Other features in ${f.flow} ${flow.title}`}>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }} className="s">
          {others.map((o) => (
            <span key={o.id} style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
              <HealthDot h={verdictOf(o).health} /> <A to={featureHref(o.id)}>{o.name}</A>
            </span>
          ))}
        </div>
      </BPanel>
      <div className="foot">Business numbers: the production database (read-only replica), in each panel's own window (a calendar month, 30 or 90 days), not the time range. Routes and API calls: the time range above. Times are Europe/Berlin.</div>
    </Page>
  );
}
