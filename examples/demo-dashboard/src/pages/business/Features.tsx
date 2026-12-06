import { Fragment, useState } from 'react';
import { Icon, Input, RadioButtonGroup } from '@grafana/ui';
import { n0 } from '../../model/core';
import { ALERTS } from '../../model/alerts';
import { FEATURES, PERSONAS, ROUTES, apiOf, routesOf, verdictOf, type Feature, type Health } from '../../model/features';
import { FLOWS, flowState } from '../../model/flows';
import { A, go } from '../../router';
import { BPanel, Badge, HealthDot, Page, PageTabs, RoutesTable, Spark, Tile, Tiles, alertHref, featureHref, flowHref } from './parts';

type By = 'flow' | 'persona';
type HF = 'all' | Health;
const ORDER: Health[] = ['broken', 'watch', 'healthy', 'nosignal'];
const PERSONA_SHORT: Record<string, string> = { 'Helper app': 'Helper', 'Admin web': 'Admin', Client: 'Client', 'Backend jobs': 'System' };

export function FeatureTabs({ on }: { on: 'flow' | 'persona' }) {
  return (
    <PageTabs
      active={on}
      tabs={[['flow', 'By flow', 'features'], ['persona', 'By persona', 'features/by-persona'], ['alerts', 'Business alerts', 'business-alerts']]}
      end="adoption and outcome: each measure's own window · API: the time range above"
    />
  );
}

export function Features({ by, flow }: { by: By; flow?: string }) {
  const [q, setQ] = useState(flow ?? '');
  const [hf, setHf] = useState<HF>('all');
  const [open, setOpen] = useState<string | null>(null);
  const rows = FEATURES.map((f) => ({ f, v: verdictOf(f), api: apiOf(routesOf([f.id])) }));
  const count = (h: Health) => rows.filter((r) => r.v.health === h).length;
  const brokenNames = rows.filter((r) => r.v.health === 'broken').map((r) => r.f.name);
  const per = (p: string) => FEATURES.filter((f) => f.persona === p).length;
  const ql = q.trim().toLowerCase();
  const shown = rows.filter(
    (r) =>
      (hf === 'all' || r.v.health === hf) &&
      (!ql || [r.f.name, r.f.persona, r.f.flow, r.f.platform, ...r.api.routes.map((x) => x.key)].join(' ').toLowerCase().includes(ql)),
  );
  const all = apiOf(ROUTES);
  const groups =
    by === 'flow'
      ? FLOWS.map((fl) => ({ key: fl.id, title: <A to={flowHref(fl.id)}>{fl.id} {fl.title}</A>, rows: shown.filter((r) => r.f.flow === fl.id), all: FEATURES.filter((f) => f.flow === fl.id) }))
      : PERSONAS.map((p) => ({
          key: p,
          title: <>{p}</>,
          rows: shown.filter((r) => r.f.persona === p).sort((a, b) => ORDER.indexOf(a.v.health) - ORDER.indexOf(b.v.health)),
          all: FEATURES.filter((f) => f.persona === p),
        }));

  return (
    <Page title="Features" sub="Did the business outcome happen, not only did the endpoint answer? One row per feature of the helper app, the admin web, the client's emails and letters and the backend jobs, in money-chain order.">
      <div>
        <FeatureTabs on={by} />
      </div>
      <Tiles kind="top" fill>
        <Tile label="Features tracked" value={FEATURES.length} tone="blue">
          {per('Helper app')} helper app · {per('Admin web')} admin web · {per('Backend jobs')} jobs · {per('Client')} client
        </Tile>
        <Tile label="Outcome broken" value={count('broken')} tone="red">
          {brokenNames.slice(0, 4).join(', ')}
          {brokenNames.length > 4 && ` and ${brokenNames.length - 4} more`}
        </Tile>
        <Tile label="Watch" value={count('watch')} tone="orange">success 90–97 %, or 4xx over 5 % of calls</Tile>
        <Tile label="Healthy" value={count('healthy')} tone="green">measured, nothing above its line</Tile>
        <Tile label="No signal yet" value={count('nosignal')} tone="grey">no rule and no outcome query yet</Tile>
      </Tiles>

      <BPanel
        title={`All features, by ${by}`}
        sub={`${shown.length} of ${FEATURES.length}${by === 'persona' ? ' · broken first' : ''} · ${n0(all.calls)} API calls on ${ROUTES.length} routes, ${all.c5} 5xx, in the time range`}
      >
        <div className="filters">
          <Input width={35} prefix={<Icon name="search" />} placeholder="feature, persona, f1…f9 or a route" value={q} onChange={(e) => setQ(e.currentTarget.value)} />
          <RadioButtonGroup<HF>
            size="sm"
            value={hf}
            onChange={setHf}
            options={(['all', ...ORDER] as HF[]).map((h) => ({ value: h, label: h === 'all' ? `All ${FEATURES.length}` : `${h === 'nosignal' ? 'No signal' : h[0]!.toUpperCase() + h.slice(1)} ${count(h)}` }))}
          />
        </div>
        <table className="bt">
          <thead>
            <tr>
              <th />
              <th />
              <th>Feature</th>
              <th>{by === 'flow' ? 'Persona · platform' : 'Flow · platform'}</th>
              <th>Adoption</th>
              <th>Outcome</th>
              <th>Silent failure</th>
              <th>Trend</th>
              <th className="num">API calls</th>
              <th className="num">Errors</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => {
              if (!g.rows.length) return null;
              const st = by === 'flow' ? flowState(g.key) : undefined;
              const br = g.all.filter((f) => verdictOf(f).health === 'broken').length;
              const wa = g.all.filter((f) => verdictOf(f).health === 'watch').length;
              return (
                <Fragment key={g.key}>
                  <tr className="grp">
                    <td colSpan={10}>
                      {g.title}
                      <span className="s muted" style={{ display: 'inline', marginLeft: 8 }}>
                        {g.all.length} features{br > 0 && <span className="red"> · {br} broken</span>}
                        {wa > 0 && <span className="orange"> · {wa} watch</span>}
                        {st && st.health === 'none' && ' · no business alert yet'}
                      </span>
                    </td>
                  </tr>
                  {g.rows.map((r) => (
                    <Row key={r.f.id} f={r.f} by={by} open={open === r.f.id} toggle={() => setOpen(open === r.f.id ? null : r.f.id)} />
                  ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {shown.length === 0 && <div className="empty">No feature matches.</div>}
      </BPanel>
      <div className="foot">
        Adoption, outcome and trend: the production database (read-only replica), the window under each number; a success rate also sets health: ≥ 97 % healthy, 90–97 % watch, &lt; 90 % broken. Silent failure: the business alerts. API calls and errors: the backend routes each feature calls, Mimir over the time range above. “—” means nothing measures it yet.
      </div>
    </Page>
  );
}

function Row({ f, by, open, toggle }: { f: Feature; by: By; open: boolean; toggle: () => void }) {
  const v = verdictOf(f);
  const api = apiOf(routesOf([f.id]));
  const alerts = ALERTS.filter((a) => f.alerts.includes(a.n));
  const err = api.calls ? ((api.c4 + api.c5) / api.calls) * 100 : null;
  return (
    <>
      <tr className={`click ${v.health === 'broken' ? 'broken' : ''}`} onClick={() => go(featureHref(f.id))}>
        <td className="chev" onClick={(e) => { e.stopPropagation(); toggle(); }}>{open ? '⌄' : '›'}</td>
        <td className="dotc"><HealthDot h={v.health} /></td>
        <td style={{ width: '17%' }}><A to={featureHref(f.id)}>{f.name}</A></td>
        <td>
          {by === 'flow' ? <Badge>{PERSONA_SHORT[f.persona]}</Badge> : <A to={flowHref(f.flow)}>{f.flow}</A>}
          <span className="s muted">{f.platform}</span>
        </td>
        <td style={{ width: '15%' }}>
          {f.adoption ? <>{f.adoption.v}<span className="s muted">{f.adoption.sub}</span></> : <span className="muted">—</span>}
        </td>
        <td style={{ width: '14%' }}>
          {f.outcome ? (
            <>
              <span className={f.outcome.pct < 90 ? 'red' : f.outcome.pct < 97 ? 'orange' : ''}>{f.outcome.pct} %</span>
              <span className="s muted">{f.outcome.text}</span>
            </>
          ) : f.outcomeText ? (
            <>{f.outcomeText.v}<span className="s muted">{f.outcomeText.sub}</span></>
          ) : (
            <span className="muted">—</span>
          )}
        </td>
        <td style={{ width: '20%' }}>
          {alerts.length ? (
            alerts.map((a) => (
              <div key={a.n} className="s">
                <A to={alertHref(a.n)}>{n0(a.now)}</A> <span className={a.state === 'firing' ? 'red' : 'muted'}>{a.name.toLowerCase()}</span>
              </div>
            ))
          ) : (
            <span className="muted">—</span>
          )}
        </td>
        <td>{f.trend ? <Spark values={f.trend.map((x) => x - Math.min(...f.trend!) * 0.7)} /> : <span className="muted">—</span>}</td>
        <td className="num">{api.routes.length ? n0(api.calls) : <span className="muted">—</span>}</td>
        <td className="num">
          {err === null ? (
            <span className="muted">—</span>
          ) : (
            <>
              <span className={err > 5 ? 'orange' : ''}>{err < 0.1 && err > 0 ? '< 0.1' : err.toFixed(1)} %</span>
              <span className="s muted">{n0(api.c4)} 4xx · {api.c5} 5xx</span>
            </>
          )}
        </td>
      </tr>
      {open && (
        <tr className="sub">
          <td />
          <td colSpan={9}>
            <div className="s muted" style={{ marginBottom: 6 }}>
              {v.why.join(' · ')} · <A to={featureHref(f.id)}>open the feature →</A>
            </div>
            {api.routes.length ? <RoutesTable routes={api.routes} /> : <div className="s muted">No backend route: this feature runs as a job or outside the API.</div>}
          </td>
        </tr>
      )}
    </>
  );
}
