// Overview: the shop at a glance over the range. Session health, checkout conversion (the
// default funnel), the web vitals' p75, and the newest sessions with an error, each linking
// to the page that explains it.
import { PluginPage } from '@grafana/runtime';
import { TextLink, useStyles2 } from '@grafana/ui';

import { type FunnelReport, type HealthAnswer, type SessionList, type VitalsAnswer, get, query, sessionPath } from '../api';
import { ErrorAlert, Loading, Tile, Toolbar, styles } from '../components/common';
import { dateTime, duration, pct } from '../format';
import { DEFAULT_STEPS, formatSteps } from '../funnel';
import { appUrl, go, href, msRange, useLoad, useTimeRange } from '../hooks';

const RECENT_ERRORS = 10;

export function OverviewPage({ params }: { params: URLSearchParams }) {
  const s = useStyles2(styles);
  const [range, setRange] = useTimeRange(params);
  const r = msRange(range);
  const healthPath = `/health${query(r)}`;
  const funnelPath = `/funnel${query({ ...r, steps: formatSteps(DEFAULT_STEPS) })}`;
  const vitalsPath = `/vitals${query(r)}`;
  const sessionsPath = `/sessions${query({ ...r, limit: 500 })}`;
  const health = useLoad(healthPath, (sig) => get<HealthAnswer>(healthPath, sig));
  const funnel = useLoad(funnelPath, (sig) => get<FunnelReport>(funnelPath, sig));
  const vitals = useLoad(vitalsPath, (sig) => get<VitalsAnswer>(vitalsPath, sig));
  const sessions = useLoad(sessionsPath, (sig) => get<SessionList>(sessionsPath, sig));

  const t = health.data?.totals;
  const steps = funnel.data?.steps ?? [];
  const ordered = steps.length ? steps[steps.length - 1] : undefined;
  const web = (name: string) => vitals.data?.web.find((v) => v.name === name)?.dist;
  const lcp = web('lcp');
  const inp = web('inp');
  const errored = (sessions.data?.sessions ?? []).filter((x) => x.error_count > 0).slice(0, RECENT_ERRORS);
  const loading = health.loading || funnel.loading || vitals.loading;

  return (
    <PluginPage>
      <Toolbar range={range} onRange={setRange} />
      <ErrorAlert title="Session health could not be read" error={health.error} />
      <ErrorAlert title="The checkout funnel could not be read" error={funnel.error} />
      <ErrorAlert title="Vitals could not be read" error={vitals.error} />
      {loading && !t && <Loading what="the overview" />}
      <div className={s.tiles} data-testid="overview-tiles">
        {t && (
          <>
            <Tile label="Sessions started" value={t.total} sub={<TextLink href={href(appUrl('sessions'))}>Sessions</TextLink>} />
            <Tile
              label="Healthy sessions"
              value={pct(t.healthy_pct)}
              tone={t.healthy_pct >= 99 ? 'success' : 'warning'}
              sub={<TextLink href={href(appUrl('health'))}>{`${t.errored} errored, ${t.crashed} crashed`}</TextLink>}
            />
          </>
        )}
        {ordered && funnel.data && (
          <Tile
            label="Checkout conversion"
            value={pct(ordered.conversion_from_first)}
            sub={<TextLink href={href(appUrl('funnels'))}>{`${ordered.sessions} of ${funnel.data.sessions} sessions ordered`}</TextLink>}
          />
        )}
        {lcp && (
          <Tile
            label="LCP p75"
            value={duration(lcp.p75)}
            tone={lcp.p75 <= 2500 ? 'success' : 'warning'}
            sub={<TextLink href={href(appUrl('vitals'))}>{`${lcp.count} page loads`}</TextLink>}
          />
        )}
        {inp && <Tile label="INP p75" value={duration(inp.p75)} tone={inp.p75 <= 200 ? 'success' : 'warning'} sub={`${inp.count} interactions`} />}
      </div>
      <h4>Newest sessions with an error</h4>
      <ErrorAlert title="Sessions could not be read" error={sessions.error} />
      <table className={`${s.table} ${s.section}`} data-testid="overview-errors">
        <thead>
          <tr>
            <th>Started</th>
            <th>Service</th>
            <th className="num">Errors</th>
            <th className="num">Events</th>
            <th className="num">Length</th>
          </tr>
        </thead>
        <tbody>
          {errored.map((x) => (
            <tr key={`${x.project}/${x.id}`} className={s.clickable} onClick={() => go(appUrl(sessionPath(x.project, x.id)))}>
              <td>{dateTime(x.start)}</td>
              <td>{x.service}</td>
              <td className={`num ${s.error}`}>{x.error_count}</td>
              <td className="num">{x.event_count}</td>
              <td className="num">{duration(x.end - x.start)}</td>
            </tr>
          ))}
          {sessions.data && errored.length === 0 && (
            <tr>
              <td colSpan={5} className={s.muted}>
                No session with an error in this range.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </PluginPage>
  );
}
