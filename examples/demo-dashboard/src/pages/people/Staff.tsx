import { Badge } from '@grafana/ui';
import { dayHm, dayTime, n0 } from '../../model/core';
import { staffById } from '../../model/people';
import { A, exploreHref, go, href } from '../../router';
import { Building, PageHeader, useClearance } from '../../ui';
import { Count0, NeedsLevel, Tile, Tiles } from '../access/clearance';
import { Ext, Look, Note, Sect } from '../access/look';
import { CountList, DayBars, ErrorsTable, HourBars, SessionsTable } from './parts';

// One staff member's Admin web activity: who they are, what they used, what failed for them, and
// their sessions. Staff data: c3 only, every view audit-logged.

export function Staff({ id }: { id: string }) {
  const level = useClearance();
  const p = staffById(id);
  if (!p) return <Building title={`staff ${id}`} what="No staff id like this in the demo. The People page lists the four that were active." />;
  const active = p.days.filter((d) => d.n > 0).length;
  const errEvents = p.errors.reduce((n, e) => n + e.events, 0);
  return (
    <Look>
      <PageHeader title={level >= 3 ? `${p.name} (staff ${id})` : `staff ${id}`} sub="What did this person do on the Admin web, and what failed for them? Staff data: c3, every view is audited." />
      {level < 3 ? (
        <NeedsLevel level={3}>A staff member's page is staff data. Your clearance does not reach it.</NeedsLevel>
      ) : (
        <>
          <p className="jcount" style={{ margin: 0 }}>
            {p.name} · {p.team} · <span className="mono">{p.email}</span>
          </p>
          <Tiles>
            <Tile label="Last seen" value={dayHm(p.lastSeen)} tone="blue">first seen {dayHm(p.firstSeen)} (to the hour)</Tile>
            <Tile label="Requests" value={n0(p.requests)}>active on {active} of {p.days.length} days</Tile>
            <Tile label="Failed requests" value={p.errors4xx + p.errors5xx} tone={p.errors5xx ? 'red' : p.errors4xx ? 'orange' : 'grey'}>{p.errors4xx} 4xx · {p.errors5xx} 5xx</Tile>
            <Tile label="Sessions" value={p.sessions.length}>Admin web sessions in the newest hour</Tile>
            <Tile label="Admin web errors" value={errEvents} tone={errEvents ? 'red' : 'grey'}>{p.errors.length} kinds</Tile>
          </Tiles>
          <Note>The demo holds the backend logs of the last 24 hours: older activity is not counted.</Note>

          <div className="two">
            <Sect title="Requests per day" sub="last 24 hours, Berlin">
              <DayBars days={p.days} />
            </Sect>
            <Sect title="Requests by hour of day" sub="last 24 hours, Berlin">
              <HourBars byHour={p.byHour} />
            </Sect>
          </div>

          <Sect title="Sessions" sub="Admin web · newest first · click a row for its replay and timeline" end={<Ext href={href(exploreHref('sentry', `project:tendlo-admin user.id:${id} has:replay`))}>Replays in Sentry</Ext>}>
            <SessionsTable sessions={p.sessions} staff />
          </Sect>

          <Sect title="Runs and changes this person started" sub="bulk runs they triggered and rows whose actor column names them · last 24 hours">
            {p.runs.length === 0 ? (
              <div className="empty">No bulk run started by {id} in the last 24 hours.</div>
            ) : (
              <table className="t">
                <thead>
                  <tr>
                    <th>Run</th>
                    <th>Started (Berlin)</th>
                    <th>Status</th>
                    <th>What</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {p.runs.map((r) => (
                    <tr key={r.id}>
                      <td><A to="jobs" className="mono">{r.id}</A></td>
                      <td className="mono">{dayTime(r.at)}</td>
                      <td><Badge color={r.status === 'done' ? 'green' : r.status === 'failed' ? 'red' : 'blue'} text={r.status} /></td>
                      <td>{r.what}</td>
                      <td>{r.result}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Sect>

          <div className="two">
            <Sect title="What they used" sub="API routes · last 24 hours · ids folded">
              <table className="t">
                <thead>
                  <tr>
                    <th>Route</th>
                    <th className="num">Requests</th>
                    <th>Failed</th>
                  </tr>
                </thead>
                <tbody>
                  {p.routes.map((r) => {
                    const [method, path] = r.value.split(' ');
                    const failed = p.failed.filter((f) => f.path.split(' ')[1]?.split('?')[0]?.replace(/\d+/g, '{id}') === path!.split('?')[0]).length;
                    return (
                      <tr key={r.value}>
                        <td className="small"><span className="mono">{method}</span> {path}</td>
                        <td className="mono num">{n0(r.n)}</td>
                        <td><Count0 n={failed} tone="orange" /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Sect>
            <Sect title="Failed requests" sub="newest 4xx and 5xx answers · last 24 hours">
              {p.failed.length === 0 ? (
                <div className="empty">No failed request in this time range.</div>
              ) : (
                <table className="t">
                  <thead>
                    <tr>
                      <th>Time (Berlin)</th>
                      <th>Status</th>
                      <th>Request</th>
                      <th>Trace</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.failed.map((f, i) => {
                      const to = exploreHref('tempo', f.trace, { view: 'trace', name: f.path });
                      return (
                        <tr key={i} className="click" onClick={() => go(to)}>
                          <td className="mono">{dayTime(f.at)}</td>
                          <td><Badge color={f.status >= 500 ? 'red' : 'orange'} text={String(f.status)} /></td>
                          <td className="ellip" style={{ width: '55%' }}>{f.path}</td>
                          <td><Ext href={href(to)}>{f.trace.slice(0, 8)}</Ext></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </Sect>
          </div>

          <Sect title="Errors in the Admin web" sub="Sentry error events with this user id · last 24 hours">
            <ErrorsTable errors={p.errors} user={id} project="tendlo-admin" />
          </Sect>

          <Sect title="Networks and devices" sub="requests per IP address and user agent · last 24 hours">
            <div className="two">
              <CountList title="IP addresses" counts={p.ips} />
              <CountList title="User agents" counts={p.userAgents} />
            </div>
          </Sect>
          <p className="foot">This view was written to the audit log: <A to="access">Access &amp; clearance · Audit log</A>.</p>
        </>
      )}
    </Look>
  );
}
