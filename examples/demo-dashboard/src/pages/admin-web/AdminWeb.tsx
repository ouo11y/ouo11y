import { DAY, HOUR, NOW, day, n0 } from '../../synthetic/core';
import { platforms } from '../../synthetic/overview';
import { ADMIN_ROUTES, ADMIN_SESSIONS, BUILDS, errorsOf } from '../../synthetic/apps';
import { A, exploreHref, go } from '../../router';
import { PageHeader, Panel } from '../../ui';
import { CategoryChart, StatTiles, Spark } from '../kit-apps';
import { ErrorsTable, SessionRows } from '../helper-app/parts';
import { endpointHref } from '../availability/parts';

export const routeHref = (path: string) => `admin-web/route?path=${encodeURIComponent(path)}`;
const SLOWEST = { method: 'POST', route: '/v2/admin/month-close/confirm-all', p95: 6_200, n: 4 };

function Routes() {
  const total = ADMIN_ROUTES.reduce((n, r) => n + r.views, 0);
  const sessions = new Set(ADMIN_SESSIONS.map((s) => s.id)).size;
  return (
    <>
      <p className="muted small" style={{ marginTop: 0 }}>{ADMIN_ROUTES.length} routes · {total} page views · {sessions} sessions navigated</p>
      <table className="t">
        <thead>
          <tr>
            <th>Route</th>
            <th className="num">Page views</th>
            <th className="num">Views / day</th>
            <th className="num">Sessions</th>
            <th className="num">Staff</th>
            <th>Trend</th>
            <th className="num">Share</th>
          </tr>
        </thead>
        <tbody>
          {ADMIN_ROUTES.slice()
            .sort((a, b) => b.views - a.views)
            .map((r) => (
              <tr key={r.path} className="click" onClick={() => go(routeHref(r.path))}>
                <td><A to={routeHref(r.path)}>{r.path}</A></td>
                <td className="num">{r.views}</td>
                <td className="num">{r.views}</td>
                <td className="num">{r.sessions}</td>
                <td className="num">{r.staff}</td>
                <td><Spark values={r.trend} tone="blue" /></td>
                <td className="num">{((r.views / total) * 100).toFixed(1)} %</td>
              </tr>
            ))}
        </tbody>
      </table>
    </>
  );
}

export function AdminWeb() {
  const cur = BUILDS[0]!;
  const lengths = ADMIN_SESSIONS.map((s) => s.lengthMs).sort((a, b) => a - b);
  const median = lengths[Math.floor(lengths.length / 2)] ?? 0;
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const today = (new Date(NOW).getDay() + 6) % 7;
  const perDay = days.map((label, i) => ({ label, v: i === today ? platforms.admin.staffSessions : i < today ? [9, 11, 8, 12, 10, 3][i] ?? 0 : 0 }));
  return (
    <div className="page">
      <PageHeader title="Admin web" sub="How healthy is the office's admin app, route by route? From the browser SDK's errors, navigation and web vitals, joined to the backend's admin routes." />
      <div className="verline">
        <span className="ver">Version main.{cur.hash}.js</span>
        <span>the newest bundle the error stack traces name, deployed {day(cur.first)}</span>
        <A to="admin-web/releases">Releases →</A>
      </div>
      <StatTiles
        tiles={[
          { title: 'Staff sessions', tone: 'info', value: n0(platforms.admin.staffSessions), lines: [`${ADMIN_SESSIONS.length} in the last hour · median ${(median / 60_000).toFixed(1)} min`, `${ADMIN_SESSIONS.filter((s) => s.replay).length} with a recording`] },
          { title: 'Slowest backend call (p95)', tone: 'warn', value: `${(SLOWEST.p95 / 1000).toFixed(1)} s`, lines: [<A key="a" to={endpointHref(SLOWEST.method, SLOWEST.route)}>{SLOWEST.method} …/month-close/confirm-all</A>, `${SLOWEST.n} requests (routes with ≥ 3)`] },
          { title: 'Error-free sessions', tone: 'good', value: '99.47 %', lines: ['1 of 188 sessions in 7 days with an unhandled error'] },
          { title: 'LCP p75 · INP p75', tone: 'good', value: '1.9 s · 140 ms', lines: ['web vitals of the last 7 days, all routes'] },
        ]}
      />
      <Panel title="Routes" sub="last 24 hours · page views from the navigation spans, ids folded to :id · click a route for its sessions">
        <Routes />
      </Panel>
      <Panel title="Issues" sub="AbortError and network noise folded · last 24 hours" end={<A to={exploreHref('sentry', 'project:tendlo-admin is:unresolved')}>Issues in Sentry ↗</A>}>
        <ErrorsTable groups={errorsOf('admin-web')} filters />
      </Panel>
      <Panel title="Staff sessions" sub="this week" end={<A to="sessions">All staff sessions</A>}>
        <CategoryChart bars={perDay} color="var(--blue)" height={110} />
        <p className="muted small" style={{ marginBottom: 6 }}>Sessions in the last 24 hours, newest first: a row opens the session with its replay.</p>
        <SessionRows ids={ADMIN_SESSIONS.filter((s) => s.start > NOW - DAY - HOUR).map((s) => s.id)} showRelease={false} />
      </Panel>
    </div>
  );
}
