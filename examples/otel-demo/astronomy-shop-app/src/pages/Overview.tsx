// Overview: is the shop selling, and is it within its error budget? The order chain first,
// then the SLOs, the business alerts, the three platforms and what needs attention now.
import { PluginPage } from '@grafana/runtime';
import { TextLink, useStyles2 } from '@grafana/ui';

import { ErrorAlert, Loading, Toolbar, styles } from '../components/common';
import { Banner, Chain, Figure, PlatformCard, Section, ToneText, VerdictBadge, shopStyles, useShop } from '../components/shop';
import { appUrl, go, href, useTimeRange } from '../hooks';
import { SLO_DAYS, type ShopNumbers, alerts, budget, chain, flagLine, int, percent, platforms, plural, policy, slos } from '../shop';

export const OVERVIEW_QUESTION =
  'Is the shop selling, and is it within its error budget? The order chain first, then reliability, then the web shop, the app and the backend.';

export function OverviewPage({ params }: { params: URLSearchParams }) {
  const [range, setRange] = useTimeRange(params);
  const { data, error, loading } = useShop(range);
  return (
    <PluginPage subTitle={OVERVIEW_QUESTION}>
      <Toolbar range={range} onRange={setRange} />
      <ErrorAlert title="The shop's numbers could not be read" error={error} />
      {loading && !data && <Loading what="the shop's numbers" />}
      {data && <Overview n={data} />}
    </PluginPage>
  );
}

function Overview({ n }: { n: ShopNumbers }) {
  const s = useStyles2(styles);
  const x = useStyles2(shopStyles);
  const al = alerts(n);
  const firing = al.filter((a) => a.firing);
  const sl = slos(n);
  const p = platforms(n);
  const failed = Object.keys(n.errors ?? {});
  const backendErrors = Object.entries(n.error_logs)
    .filter(([svc]) => !['load-generator', 'otelcol-contrib'].includes(svc))
    .sort((a, b) => b[1] - a[1]);

  return (
    <>
      {failed.length > 0 && (
        <ErrorAlert title="Part of the page could not be read" error={failed.map((k) => `${k}: ${n.errors![k]}`).join('; ')} />
      )}
      {n.flags.length > 0 ? (
        <Banner
          tone="watch"
          title={`${n.flags.length} feature flag${n.flags.length > 1 ? 's' : ''} on`}
          link={<TextLink href="/feature/" external>Feature flags</TextLink>}
        >
          {flagLine(n.flags)}: the demo injects these failures, and the numbers below show what they cost.
        </Banner>
      ) : firing.length > 0 ? (
        <Banner tone="broken" title={`${firing[0].name}: ${int(firing[0].count)}`} link={<TextLink href={href(appUrl('flows'))}>Flows</TextLink>}>
          {firing.length > 1 ? `and ${firing.length - 1} more business alert${firing.length > 2 ? 's' : ''} firing` : 'the only business alert firing'}
        </Banner>
      ) : (
        <Banner tone="healthy" title="Every order completed">
          No business alert firing and no feature flag on.
        </Banner>
      )}

      <Section
        title="Order chain"
        sub="shopper → cart → checkout → payment → confirmation → shipping"
        link={{ label: 'All six flows', page: 'flows' }}
      >
        <Chain steps={chain(n)} />
      </Section>

      <Section title={`Error budget · ${SLO_DAYS} days`} sub={policy(sl)} link={{ label: 'All SLOs', page: 'flows' }}>
        <div className={x.panel}>
          <div className={x.panelHead}>
            <strong>SLOs closest to the line</strong>
            <span className={x.muted}>{SLO_DAYS}-day window, not the page&apos;s time range</span>
          </div>
          <table className={s.table} data-testid="slos">
            <thead>
              <tr>
                <th>SLO</th>
                <th>Flow · target · now</th>
                <th className="num">Budget left</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sl.slice(0, 5).map((o) => (
                <tr key={o.key}>
                  <td>{o.name}</td>
                  <td>
                    {o.flow} · target {percent(o.target)} · {o.now !== undefined ? `now ${percent(o.now)}` : 'no events'}{o.verdict === 'Too few events' ? ` · ${plural(o.events, 'event')}` : ''}
                  </td>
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
        </div>
      </Section>

      <Section
        title={`Business alerts · ${firing.length} of ${al.length} firing`}
        sub="Outcomes that should exist but do not. Every service can answer 200 while these grow."
        link={{ label: `All ${al.length} alerts`, page: 'flows' }}
      >
        <table className={s.table} data-testid="alerts">
          <thead>
            <tr>
              <th>Missing outcome</th>
              <th>Flow</th>
              <th className="num">Now</th>
            </tr>
          </thead>
          <tbody>
            {al.slice(0, 6).map((a) => (
              <tr key={a.key}>
                <td>
                  <ToneText tone={a.firing ? 'broken' : 'healthy'}>●</ToneText> {a.name}
                </td>
                <td>{a.flow}</td>
                <td className="num">
                  {a.firing ? (
                    <span className={s.error}>{a.unit === 'sessions' ? plural(a.count, 'session') : `${int(a.count)} ${a.unit}`}</span>
                  ) : (
                    <span className={s.muted}>none</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="Platforms" sub="over the page's time range">
        <div className={x.platforms}>
          <PlatformCard title="Web shop" source="@ouo11y/browser">
            <div className={x.figures}>
              <Figure
                value={p.web.healthy !== undefined ? percent(p.web.healthy) : '–'}
                label="sessions without an error"
                sub={`${plural(p.web.sessions, 'session')} · ${int(p.web.errored)} with an error`}
                tone={p.web.healthy === undefined ? undefined : p.web.healthy >= 0.99 ? 'healthy' : 'broken'}
              />
              <Figure
                value={p.web.lcp !== undefined ? `${Math.round(p.web.lcp)} ms` : '–'}
                label="LCP p75"
                sub={`INP p75 ${p.web.inp !== undefined ? `${Math.round(p.web.inp)} ms` : '–'} · CLS ${p.web.cls?.toFixed(2) ?? '–'}`}
                tone={p.web.lcp === undefined ? undefined : p.web.lcp <= 2500 ? 'healthy' : 'watch'}
              />
            </div>
            <div className={x.note}>
              {int(p.web.live)} live now · <TextLink href={href(appUrl('vitals'))}>Vitals</TextLink>
            </div>
          </PlatformCard>
          <PlatformCard title="Mobile app" source="@ouo11y/react-native">
            <div className={x.figures}>
              <Figure
                value={p.app.crashFree !== undefined ? percent(p.app.crashFree) : '–'}
                label="crash-free sessions"
                sub={`${plural(p.app.sessions, 'session')} · ${int(p.app.crashed)} crashed`}
                tone={p.app.crashFree === undefined ? undefined : p.app.crashFree >= 0.998 ? 'healthy' : 'broken'}
              />
              <Figure value={int(p.app.live)} label="live now" sub="sessions active in the last 15 min" />
            </div>
            {p.app.sessions < 10 && <div className={x.note}>Few app sessions: the load test drives the web shop only; open the app in the simulator to add some.</div>}
          </PlatformCard>
          <PlatformCard title="Backend" source="12 services · span metrics">
            <div className={x.figures}>
              <Figure value={int(p.backend.calls)} label="requests" sub={`${int(p.backend.perMinute)} per min`} />
              <Figure
                value={int(p.backend.errors)}
                label="calls in error"
                sub={p.backend.slowest ? `slowest p95 ${Math.round(p.backend.slowest.p95_ms)} ms: ${p.backend.slowest.name}` : undefined}
                tone={p.backend.errors > 0 ? 'broken' : 'healthy'}
              />
            </div>
          </PlatformCard>
        </div>
      </Section>

      <Section title="Needs attention" sub="what shoppers saw, and the services that logged errors, in the page's time range">
        <table className={s.table} data-testid="attention">
          <thead>
            <tr>
              <th>What</th>
              <th>Where</th>
              <th className="num">How often</th>
            </tr>
          </thead>
          <tbody>
            {n.user_errors.map((e) => (
              <tr key={`${e.service}/${e.message}/${e.path}`} className={s.clickable} onClick={() => go(appUrl('sessions', { only: 'errors', service: e.service }))}>
                <td>
                  <strong>{e.type || 'Error'}</strong>: {e.message}
                </td>
                <td>
                  {e.service === 'frontend-web' ? 'Web shop' : 'Mobile app'}
                  {e.view && ` · ${e.view}`}
                  {e.path && ` → ${e.path}`}
                  {e.status && ` (${e.status})`}
                </td>
                <td className="num">{plural(e.count, 'time')}</td>
              </tr>
            ))}
            {backendErrors.map(([svc, count]) => (
              <tr key={svc}>
                <td>
                  <strong>{svc}</strong> logged errors
                </td>
                <td>Backend · {svc}</td>
                <td className="num">{plural(count, 'record')}</td>
              </tr>
            ))}
            {n.user_errors.length === 0 && backendErrors.length === 0 && (
              <tr>
                <td colSpan={3} className={s.muted}>
                  Nothing: no shopper saw an error and no service logged one.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Section>
    </>
  );
}
