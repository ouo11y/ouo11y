import { HOUR, n0 } from '../../synthetic/core';
import { ADMIN_SESSIONS, adminRoute, routeOfSession } from '../../synthetic/apps';
import { A } from '../../router';
import { Building, PageHeader, Panel } from '../../ui';
import { StatTiles, TimeChart, steps } from '../kit-apps';
import { SessionRows } from '../helper-app/parts';
import { endpointHref } from '../availability/parts';
import { routeHref } from './AdminWeb';

function Flow({ rows, here }: { rows: { value: string; n: number }[]; here: string }) {
  const total = rows.reduce((a, r) => a + r.n, 0);
  if (rows.length === 0) return <p className="muted small">Nothing before {here}: it is where a session starts.</p>;
  return (
    <table className="t">
      <thead>
        <tr>
          <th>Route</th>
          <th className="num">Views</th>
          <th className="num">Share</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.value}>
            <td>{adminRoute(r.value) ? <A to={routeHref(r.value)}>{r.value}</A> : r.value}</td>
            <td className="num">{r.n}</td>
            <td className="num">{((r.n / total) * 100).toFixed(0)} %</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function AdminRoute({ path }: { path: string }) {
  const r = adminRoute(path);
  if (!r) return <Building title={path ? `Route ${path}` : 'Admin web route'} what="No Admin web route has this path in the last 24 hours. Open a route from the Admin web page." />;
  const series = steps(24 * HOUR, HOUR, (_t, i) => r.trend[Math.min(23, i)] ?? 0).slice(1);
  const sessions = ADMIN_SESSIONS.filter((s) => routeOfSession(s) === r.path).map((s) => s.id);
  return (
    <div className="page">
      <PageHeader title={r.path} sub="Who uses this page of the admin app, how often, and how fast? From the Admin web's navigation spans (ids folded to :id) and web vitals." />
      <StatTiles
        tiles={[
          { title: 'Page views', tone: 'info', value: n0(r.views), lines: [`${n0(r.views)} a day · last 24 hours`] },
          { title: 'Sessions', tone: 'info', value: n0(r.sessions), lines: ['Admin web sessions that opened it'] },
          { title: 'Staff', tone: 'quiet', value: n0(r.staff), lines: ['distinct staff ids (who: c3)'] },
          { title: 'LCP · INP · errors / 100 views', tone: 'good', value: `${(1.4 + (r.views % 7) / 10).toFixed(1)} s · ${90 + r.views * 4} ms · ${r.path === '/admin/month-close' ? '21' : '0'}`, lines: ['p75 over the last 7 days'] },
        ]}
      />
      <Panel title="Page views over time" sub="last 24 hours">
        <TimeChart bars series={[{ name: 'page views', color: 'var(--blue)', points: series }]} min={0} height={120} />
      </Panel>
      <div className="two">
        <Panel title="Came from" sub="the route the staff member was on before">
          <Flow rows={r.from} here={r.path} />
        </Panel>
        <Panel title="Went to" sub="the route opened next from this one">
          <Flow rows={r.to} here={r.path} />
        </Panel>
      </div>
      <Panel title="Sessions on this route" sub="newest first · last 24 hours · a row opens the session with its replay · rows c2, staff c3">
        {sessions.length ? <SessionRows ids={sessions} showRelease={false} /> : <p className="muted small">No session in the demo's last hour opened this route.</p>}
      </Panel>
      <Panel title="Actions and backend calls" sub="the buttons used on this page, and the backend calls it made">
        <div className="two" style={{ marginTop: 0 }}>
          <table className="t">
            <thead>
              <tr>
                <th>Action</th>
                <th className="num">Clicks</th>
              </tr>
            </thead>
            <tbody>
              {r.actions.map((a) => (
                <tr key={a.name}>
                  <td>{a.name}</td>
                  <td className="num">{a.n}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="t">
            <thead>
              <tr>
                <th>Backend call</th>
                <th className="num">Requests</th>
                <th className="num">p95</th>
              </tr>
            </thead>
            <tbody>
              {r.calls.map((c) => (
                <tr key={c.method + c.route}>
                  <td><A to={endpointHref(c.method, c.route)}>{c.method} {c.route}</A></td>
                  <td className="num">{c.n}</td>
                  <td className={`num ${c.p95 > 1000 ? 'orange' : ''}`}>{c.p95 >= 1000 ? `${(c.p95 / 1000).toFixed(1)} s` : `${c.p95} ms`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
