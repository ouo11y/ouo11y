import { dayHm, dayTime, n0 } from '../../synthetic/core';
import { staffById } from '../../synthetic/people';
import { A, exploreHref, go } from '../../router';
import { Badge, Building, PageHeader, Panel, useClearance } from '../../ui';
import { NeedsLevel, Tile, Tiles } from '../access/clearance';
import { Bars, CountList, ErrorsTable, SessionsTable, hourBars } from './parts';

// One staff member's Admin web activity: who they are, what they used, what failed for them, and
// their sessions. Staff data: c3 only, every view audit-logged.

export function Staff({ id }: { id: string }) {
  const level = useClearance();
  const p = staffById(id);
  if (!p) return <Building title={`staff ${id}`} what="No staff id like this in the demo. The People page lists the four that were active." />;
  const active = p.days.filter((d) => d.n > 0).length;
  const errEvents = p.errors.reduce((n, e) => n + e.events, 0);
  return (
    <div className="page">
      <PageHeader title={level >= 3 ? `${p.name} (staff ${id})` : `staff ${id}`} sub="What did this person do on the Admin web, and what failed for them? Staff data: c3, every view is audited." />
      {level < 3 ? (
        <NeedsLevel level={3}>A staff member's page is staff data. Your clearance does not reach it.</NeedsLevel>
      ) : (
        <>
          <p className="muted" style={{ margin: '0 0 8px', fontSize: 11 }}>
            {p.name} · {p.team} · <span className="mono">{p.email}</span>
          </p>
          <Tiles>
            <Tile label="Last seen" value={dayHm(p.lastSeen)} tone="blue">first seen {dayHm(p.firstSeen)} (to the hour)</Tile>
            <Tile label="Requests" value={n0(p.requests)}>active on {active} of {p.days.length} days</Tile>
            <Tile label="Failed requests" value={p.errors4xx + p.errors5xx} tone={p.errors5xx ? 'red' : p.errors4xx ? 'orange' : 'grey'}>{p.errors4xx} 4xx · {p.errors5xx} 5xx</Tile>
            <Tile label="Sessions" value={p.sessions.length}>Admin web sessions in the newest hour</Tile>
            <Tile label="Admin web errors" value={errEvents} tone={errEvents ? 'red' : 'grey'}>{p.errors.length} kinds</Tile>
          </Tiles>

          <div className="two">
            <Panel title="Requests per day" sub="last 24 hours, Berlin">
              <Bars bars={p.days} />
            </Panel>
            <Panel title="Requests by hour of day" sub="last 24 hours, Berlin">
              <Bars bars={hourBars(p.byHour)} />
            </Panel>
          </div>

          <Panel title="Sessions" sub="Admin web · newest first · click a row for its replay and timeline" end={<A to={exploreHref('sentry', `project:tendlo-admin-web user.id:${id} has:replay`)}>Replays in Sentry ↗</A>}>
            <SessionsTable sessions={p.sessions} staff />
          </Panel>

          <Panel title="Runs and changes this person started" sub="bulk runs they triggered and rows whose actor column names them · last 24 hours">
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
                      <td><Badge tone={r.status === 'done' ? 'green' : r.status === 'failed' ? 'red' : 'blue'}>{r.status}</Badge></td>
                      <td>{r.what}</td>
                      <td>{r.result}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>

          <div className="two">
            <Panel title="What they used" sub="API routes · last 24 hours · ids folded">
              <CountList title="Route" counts={p.routes} />
            </Panel>
            <Panel title="Failed requests" sub="newest 4xx and 5xx answers · last 24 hours">
              {p.failed.length === 0 ? (
                <div className="empty">No failed request.</div>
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
                          <td><Badge tone={f.status >= 500 ? 'red' : 'orange'}>{f.status}</Badge></td>
                          <td className="ellip" style={{ width: '55%' }}>{f.path}</td>
                          <td><A to={to} className="mono">{f.trace.slice(0, 8)}</A></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </Panel>
          </div>

          <Panel title="Errors in the Admin web" sub="Sentry error events with this user id · last 24 hours">
            <ErrorsTable errors={p.errors} user={id} project="tendlo-admin-web" />
          </Panel>

          <Panel title="Networks and devices" sub="requests per IP address and user agent · last 24 hours">
            <div className="two" style={{ marginTop: 0 }}>
              <CountList title="IP addresses" counts={p.ips} />
              <CountList title="User agents" counts={p.userAgents} />
            </div>
          </Panel>
          <p className="foot">This view was written to the audit log: <A to="access">Access &amp; clearance · Audit log</A>.</p>
        </>
      )}
    </div>
  );
}
