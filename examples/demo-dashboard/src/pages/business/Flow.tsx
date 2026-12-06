import { NOW, dayHm, n0 } from '../../model/core';
import { FLOWS, SIX_MONTHS, flowOf, flowState } from '../../model/flows';
import { ROUTES } from '../../model/features';
import { A } from '../../router';
import { AlertRows, BPanel, Badge, Cols, Dot, FeatureRows, Kpi, NotFound, Page, RoutesSummary, RoutesTable, Tiles, alertHref, endpointHref, flowHref } from './parts';

export function Flow({ id }: { id: string }) {
  const f = flowOf(id);
  if (!f) return <NotFound title="Flows" what={`No flow ${id}.`} back="All flows" backTo="flows" />;
  const next = FLOWS[FLOWS.indexOf(f) + 1];
  const s = flowState(f.id);
  const routes = ROUTES.filter((r) => r.flow === f.id);
  const tone = s.health === 'broken' ? 'red' : s.health === 'watch' ? 'orange' : s.health === 'healthy' ? 'green' : 'grey';
  const start = f.funnel?.steps[0]?.n ?? 1;

  return (
    <Page title={`${f.id} ${f.title}`} sub={f.about}>
      <div className="strip">
        <div style={{ minWidth: 0 }}>
          <div className="s muted" style={{ textTransform: 'uppercase' }}>Flow {f.id} · {f.n}</div>
          <div className="t"><Dot tone={tone} /> {f.name}</div>
          <div className="s muted">{f.question}</div>
          <div className="facts">
            <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
              {s.features.length} features {s.broken > 0 && <Badge tone="red">{s.broken} broken</Badge>} {s.watch > 0 && <Badge tone="orange">{s.watch} watch</Badge>}
            </span>
            {s.firing.map((a) => (
              <A key={a.n} to={alertHref(a.n)} className="red">● {a.name}: {n0(a.now)}</A>
            ))}
            {s.firing.length === 0 && <span className="muted">no business alert firing</span>}
          </div>
        </div>
        <div className="nav">{next ? <A to={flowHref(next.id)}>{next.id} {next.title} →</A> : <A to="flows">All flows →</A>}</div>
      </div>

      <BPanel title="KPI tiles">
        <Tiles kind="kpi">
          {f.kpis.map((k) => (
            <Kpi key={k.label} {...k} />
          ))}
        </Tiles>
      </BPanel>

      {f.trend && (
        <BPanel title={`Trend: ${f.trend.title}`} sub="calendar months, Europe/Berlin">
          <Cols values={f.trend.values} labels={SIX_MONTHS} />
        </BPanel>
      )}

      {f.funnel && (
        <BPanel title="Funnel, last full month" sub="production database · step routes: calls in the last 24 hours">
          <div className="funnel" style={{ gridTemplateColumns: `repeat(${f.funnel.steps.length}, minmax(0, 1fr))` }}>
            {f.funnel.steps.map((st, k) => {
              const before = f.funnel!.steps[k - 1]?.n;
              const r = st.route ? ROUTES.find((x) => x.key === st.route) : undefined;
              return (
                <div className="st" key={st.label}>
                  <div>{st.route ? <A to={endpointHref(st.route)}>{st.label}</A> : st.label}</div>
                  <div className="r">{st.route ?? st.column}</div>
                  <div className="m">{r ? `${n0(r.calls)} calls · ${n0(r.c4)} 4xx · p95 ${r.p95} ms` : ' '}</div>
                  <div className="drop">
                    {before !== undefined && before > st.n && (
                      <>
                        <span className="minus">−{n0(before - st.n)}</span>
                        {(((before - st.n) / before) * 100).toFixed(1)} % drop
                      </>
                    )}
                  </div>
                  <div className="bar"><i style={{ height: `${(st.n / start) * 100}%` }} /></div>
                  <div className="big">{n0(st.n)}</div>
                  <div className="s muted">{k === 0 ? 'start' : `${((st.n / before!) * 100).toFixed(1)} % of previous · ${((st.n / start) * 100).toFixed(1)} % of start`}</div>
                </div>
              );
            })}
          </div>
          <div className="note">
            {f.funnel.note && <div>{f.funnel.note}</div>}
            Read {dayHm(NOW)} (Europe/Berlin), production database replica.
          </div>
        </BPanel>
      )}

      <BPanel title="Features in this flow" end={<A to={`features?flow=${f.id}`}>all features →</A>}>
        <FeatureRows features={s.features} />
      </BPanel>

      {s.alerts.length > 0 && (
        <BPanel title="Business alerts in this flow" end={<A to="business-alerts">all business alerts →</A>}>
          <AlertRows alerts={s.alerts} />
        </BPanel>
      )}

      <BPanel title="Backend routes in this flow" sub="last 24 hours · Mimir, production API · open a row for its traces">
        <RoutesSummary routes={routes} />
        <RoutesTable routes={routes} />
      </BPanel>

      <div className="foot">
        <A to="flows">← All flows</A> · <A to="database/flows">Database tables by flow</A>
      </div>
    </Page>
  );
}
