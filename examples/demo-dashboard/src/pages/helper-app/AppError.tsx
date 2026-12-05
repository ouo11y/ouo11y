import { HOUR, dayHm, n0 } from '../../synthetic/core';
import { APP_NAME, PROJECT, RELEASES, errorById, type AppId, type ErrorGroup } from '../../synthetic/apps';
import { A, exploreHref } from '../../router';
import { Building, PageHeader, Panel } from '../../ui';
import { StatTiles, TimeChart, steps, type TileProps } from '../kit-apps';
import { SessionRows, sentryIssues, title } from './parts';

const top = (m: Record<string, number> | undefined, n = 6) => Object.entries(m ?? {}).sort((a, b) => b[1] - a[1]).slice(0, n);
const list = (m?: Record<string, number>) => (top(m).length ? top(m).map(([k, v]) => `${k} (${n0(v)})`).join(' · ') : '—');

function tiles(g: ErrorGroup): TileProps[] {
  const rel = top(g.releases, 1)[0];
  const admin = g.app === 'admin-web';
  return [
    { title: 'Events', tone: g.fatal > 0 ? 'bad' : 'warn', value: n0(g.events), lines: [g.fatal > 0 ? `${n0(g.fatal)} fatal` : 'none fatal', `${n0(g.handled)} handled by the app`] },
    { title: 'Users', tone: 'info', value: n0(g.users), lines: [admin ? 'staff ids, matched to sessions below' : `${n0(g.sessions.length)} sessions carried an id`] },
    { title: admin ? 'Bundle' : 'Release', tone: 'quiet', value: rel ? (admin ? `main.${rel[0]}.js` : rel[0]) : '—', lines: [rel ? `${n0(rel[1])} of ${n0(g.events)} events · ${Object.keys(g.releases).length} ${admin ? 'bundles' : 'releases'}` : 'no release'] },
    { title: 'Platforms', tone: 'quiet', value: Object.keys(g.platforms).join(' · '), lines: top(g.platforms).map(([p, v]) => `${p} ${n0(v)}`) },
    { title: 'Seen', tone: 'quiet', value: dayHm(g.last), lines: [`first ${dayHm(g.first)} in this range`] },
  ];
}

export function AppError({ app, id }: { app: AppId; id: string }) {
  const g = errorById(app, id);
  if (!g) return <Building title={`${APP_NAME[app]} error ${id}`} what="No error group has this id in the last 24 hours. The groups are listed on the app's page." />;
  const series = steps(24 * HOUR, HOUR, (_t, i) => g.trend[Math.min(23, i)] ?? 0).slice(1);
  return (
    <div className="page">
      <PageHeader title={title(g)} sub={`An error group of ${APP_NAME[app]} (${PROJECT[app]}): its error events, grouped by type and message.`} />
      <div className="verline">
        <A to={sentryIssues(app, `${g.type} ${g.message}`.slice(0, 60))}>Search it in Sentry ↗</A>
        <span>·</span>
        <A to={exploreHref('loki', `{service_name="${PROJECT[app]}"} |= "${g.type}"`)}>Its log lines ↗</A>
      </div>
      <StatTiles tiles={tiles(g)} />
      <div className="two">
        <Panel title="Events over time" sub="last 24 hours · this group's events per hour">
          <TimeChart bars series={[{ name: 'events', color: g.fatal ? 'var(--red)' : 'var(--orange)', points: series }]} min={0} height={140} />
        </Panel>
        <Panel title="Sessions with this error" sub="newest first · a row opens the session · rows c2, people c3">
          {g.sessions.length ? <SessionRows ids={g.sessions} showRelease={app === 'helper-app'} events={(sid) => 1 + (sid.charCodeAt(1) % 2)} /> : <p className="muted small">No session carried an id.</p>}
        </Panel>
      </div>
      <Panel title="Where it happens" sub="the newest event's stack, and where the group's events came from">
        <table className="t kv">
          <tbody>
            {g.screen && (
              <tr>
                <td>Screen</td>
                <td>{g.screen}</td>
              </tr>
            )}
            <tr>
              <td>Culprit</td>
              <td className="wrap">{g.culprit ? <span className="mono">{g.culprit}</span> : <span className="muted">no in-app frame in the stack</span>}</td>
            </tr>
            <tr>
              <td>Mechanism</td>
              <td>{list(g.mechanism)}</td>
            </tr>
            {g.os && (
              <tr>
                <td>{app === 'admin-web' ? 'Browsers' : 'OS versions'}</td>
                <td>{list(g.os)}</td>
              </tr>
            )}
            <tr>
              <td>{app === 'admin-web' ? 'Bundles' : 'Releases'}</td>
              <td>
                {top(g.releases).map(([k, v], i) => (
                  <span key={k}>
                    {i > 0 && ' · '}
                    <A to={app === 'admin-web' ? `admin-web/releases/${k}` : `helper-app/releases/${RELEASES.find((r) => r.version === k)?.id ?? k}`}>{app === 'admin-web' ? `main.${k}.js` : k}</A> ({n0(v)})
                  </span>
                ))}
              </td>
            </tr>
            {app === 'admin-web' && (
              <tr>
                <td>Served from</td>
                <td>admin.tendlo.example</td>
              </tr>
            )}
            <tr>
              <td>First seen</td>
              <td>{dayHm(g.first)} (in the last 24 hours)</td>
            </tr>
            <tr>
              <td>Newest event</td>
              <td>{dayHm(g.last)} · {g.handled ? 'handled' : 'unhandled'}</td>
            </tr>
          </tbody>
        </table>
        {g.stack.length > 0 && (
          <>
            <div className="muted small" style={{ marginTop: 10 }}>Stack of the newest event{app === 'admin-web' ? ' (minified: the source maps are in Sentry)' : ''}</div>
            <pre className="stack">{g.stack.join('\n')}</pre>
          </>
        )}
      </Panel>
    </div>
  );
}
