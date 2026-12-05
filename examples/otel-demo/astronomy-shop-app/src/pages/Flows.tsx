// Flows: the shop's six business flows in order-chain order. Is each one turning shoppers into
// paid, confirmed, shipped orders, and where is it losing them? Below, every SLO and every
// business alert.
import { PluginPage } from '@grafana/runtime';
import { useStyles2 } from '@grafana/ui';

import { ErrorAlert, Loading, Tile, Toolbar, styles } from '../components/common';
import { Dot, Section, ToneText, VerdictBadge, shopStyles, useShop } from '../components/shop';
import { useTimeRange } from '../hooks';
import { SLO_DAYS, type ShopNumbers, alerts, budget, flows, int, money, percent, plural, policy, slos } from '../shop';

export const FLOWS_QUESTION =
  "The shop's six business flows in order-chain order: is each one turning shoppers into paid, confirmed, shipped orders, and where is it losing them?";

export function FlowsPage({ params }: { params: URLSearchParams }) {
  const [range, setRange] = useTimeRange(params);
  const { data, error, loading } = useShop(range);
  return (
    <PluginPage subTitle={FLOWS_QUESTION}>
      <Toolbar range={range} onRange={setRange} />
      <ErrorAlert title="The shop's numbers could not be read" error={error} />
      {loading && !data && <Loading what="the flows" />}
      {data && <Flows n={data} />}
    </PluginPage>
  );
}

function Flows({ n }: { n: ShopNumbers }) {
  const s = useStyles2(styles);
  const x = useStyles2(shopStyles);
  const fl = flows(n);
  const al = alerts(n);
  const sl = slos(n);
  const broken = fl.filter((f) => f.tone === 'broken');
  const watch = fl.filter((f) => f.tone === 'watch');
  const firing = al.filter((a) => a.firing);
  return (
    <>
      <div className={s.tiles}>
        <Tile label="Flows broken" value={`${broken.length} of ${fl.length}`} sub={broken.map((f) => f.id).join(' · ') || 'none'} tone={broken.length ? 'error' : 'success'} />
        <Tile label="Flows to watch" value={watch.length} sub={watch.map((f) => f.id).join(' · ') || 'none'} tone={watch.length ? 'warning' : undefined} />
        <Tile label="Business alerts firing" value={firing.length} sub={`of ${al.length} rules`} tone={firing.length ? 'error' : 'success'} />
        <Tile label="Revenue" value={money(n.revenue)} sub={`${int(n.payments)} paid orders`} />
      </div>

      <Section title="Flows" sub="business numbers and traffic over the page's time range">
        <table className={s.table} data-testid="flows">
          <thead>
            <tr>
              <th>Flow</th>
              <th>Path</th>
              <th>Now</th>
              <th>Alerts · SLOs</th>
              <th className="num">Calls per day</th>
            </tr>
          </thead>
          <tbody>
            {fl.map((f) => {
              const fa = f.alerts.filter((a) => a.firing);
              return (
                <tr key={f.id} id={f.id}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center' }}>
                      <Dot tone={f.tone} />
                      <strong>
                        {f.id} {f.name}
                      </strong>
                    </div>
                    <div className={x.muted}>{f.question}</div>
                  </td>
                  <td className={x.muted}>{f.path}</td>
                  <td>
                    <ToneText tone={f.tone}>{f.now}</ToneText>
                    <div className={x.muted}>{f.nowSub}</div>
                  </td>
                  <td>
                    {fa.length ? (
                      fa.map((a) => (
                        <div key={a.key} className={s.error}>
                          ● {a.name}: {int(a.count)}
                        </div>
                      ))
                    ) : (
                      <div className={x.muted}>no alert firing</div>
                    )}
                    {f.slos.map((o) => (
                      <div key={o.key}>
                        <VerdictBadge verdict={o.verdict} /> <span className={x.muted}>{o.name}</span>
                      </div>
                    ))}
                  </td>
                  <td className="num">
                    {int(f.callsPerDay)}
                    {f.errorRate !== undefined && f.errorRate > 0 && <div className={s.error}>{`${percent(f.errorRate)} in error`}</div>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className={x.note}>
          <Dot tone="broken" /> a business alert of the flow fires <Dot tone="watch" /> an SLO of the flow is short of budget, or only a non-critical alert fires{' '}
          <Dot tone="healthy" /> healthy
        </div>
      </Section>

      <Section title={`SLOs · ${SLO_DAYS} days`} sub={policy(sl)}>
        <table className={s.table} data-testid="all-slos">
          <thead>
            <tr>
              <th>SLO</th>
              <th>Flow</th>
              <th className="num">Target</th>
              <th className="num">Now</th>
              <th className="num">Events</th>
              <th className="num">Budget left</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sl.map((o) => (
              <tr key={o.key}>
                <td>{o.name}</td>
                <td>{o.flow}</td>
                <td className="num">{percent(o.target)}</td>
                <td className="num">{o.now !== undefined ? percent(o.now) : '–'}</td>
                <td className="num">{int(o.events)}</td>
                <td className="num">
                  {o.budgetLeft !== undefined && (
                    <ToneText tone={o.budgetLeft < 0 ? 'broken' : o.budgetLeft < 0.25 ? 'watch' : 'healthy'}>{budget(o.budgetLeft)}</ToneText>
                  )}
                </td>
                <td>
                  <VerdictBadge verdict={o.verdict} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className={x.note}>
          Budget left is the share of the allowed failures still unspent: below 0 the SLO is missed (freeze features in that flow), below 25 % reliability work comes
          first.
        </div>
      </Section>

      <Section title={`Business alerts · ${firing.length} of ${al.length} firing`} sub="outcomes that should exist but do not, counted from the services' own records">
        <table className={s.table} data-testid="all-alerts">
          <thead>
            <tr>
              <th>Missing outcome</th>
              <th>Flow</th>
              <th className="num">Now</th>
            </tr>
          </thead>
          <tbody>
            {al.map((a) => (
              <tr key={a.key}>
                <td>
                  <ToneText tone={a.firing ? 'broken' : 'healthy'}>●</ToneText> {a.name}
                </td>
                <td>{a.flow}</td>
                <td className="num">{a.firing ? <span className={s.error}>{a.unit === 'sessions' ? plural(a.count, 'session') : `${int(a.count)} ${a.unit}`}</span> : <span className={s.muted}>none</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    </>
  );
}
