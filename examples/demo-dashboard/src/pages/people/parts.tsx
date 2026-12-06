import { Bars as BarChart, Ext, usePages } from '../access/look';
import { Count0 } from '../access/clearance';
import { TZ, dayHm, dayTime, mmss, n0 } from '../../model/core';
import { errs, type Sess } from '../../model/sessions';
import type { Count } from '../../model/people';
import { A, exploreHref, go, href } from '../../router';

export { Count0 };

const fDay = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, month: '2-digit', day: '2-digit' });

/** Requests per day ("12-05") and by hour of day (0–23), Grafana's bar chart. */
export const DayBars = ({ days }: { days: { at: number; n: number }[] }) => <BarChart labels={days.map((d) => fDay.format(d.at))} values={days.map((d) => d.n)} />;
export const HourBars = ({ byHour }: { byHour: number[] }) => <BarChart labels={byHour.map((_, h) => String(h))} values={byHour} />;

/** The sessions of one person, newest first; a row opens its replay. */
export function SessionsTable({ sessions, staff }: { sessions: Sess[]; staff?: boolean }) {
  const { shown, pager } = usePages(sessions, 15);
  if (sessions.length === 0) return <div className="empty">No session in the demo's newest hour.</div>;
  return (
    <>
      <table className="t">
        <thead>
          <tr>
            <th>Session</th>
            <th>Started (Berlin)</th>
            <th>Length</th>
            <th>Release</th>
            <th className="num">Requests</th>
            <th>Errors</th>
            <th>{staff ? 'Last call' : 'Path'}</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((s) => {
            const e = errs(s);
            const to = `sessions/replay/${s.id}`;
            const paths = s.reqs.map((r) => r.path.split('?')[0]);
            return (
              <tr key={s.id} className="click" onClick={() => go(to)}>
                <td>
                  <A to={to}>{s.id.slice(0, 8)}</A>
                  {s.replay && <span className="pill" style={{ marginLeft: 6 }}>replay</span>}
                </td>
                <td className="mono">{dayTime(s.start)}</td>
                <td className="mono">{mmss(s.lengthMs)}</td>
                <td className="mono">{s.release.split('+')[0]}</td>
                <td className="mono num">{s.reqs.length}</td>
                <td>
                  {e.c5 > 0 && <Count0 n={e.c5} tone="red" />} {e.c4 > 0 && <Count0 n={e.c4} tone="orange" />}
                  {e.c4 + e.c5 === 0 && <span className="zero">0</span>}
                </td>
                <td className="small ellip" style={{ width: '45%' }} title={paths.join(' → ')}>
                  {staff ? paths[paths.length - 1] : paths.join(' → ')}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {pager}
    </>
  );
}

/** Errors of one person in the app, each opening its Sentry events in Explore. */
export function ErrorsTable({ errors, user, project }: { errors: { title: string; culprit: string; platform?: string; events: number; lastSeen: number; fatal?: boolean }[]; user: string; project: string }) {
  const platform = errors[0]?.platform ?? (project === 'tendlo-admin' ? 'Web' : undefined);
  return (
    <table className="t">
      <thead>
        <tr>
          <th>Error</th>
          <th>Platform</th>
          <th className="num">Events</th>
          <th className="num">Users</th>
          <th>Last seen</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {errors.length === 0 && (
          <tr>
            <td colSpan={6} className="muted">No error group matches.</td>
          </tr>
        )}
        {errors.map((e) => {
          const to = exploreHref('sentry', `project:${project} user.id:${user} "${e.title}"`);
          return (
            <tr key={e.title} className="click" onClick={() => go(to)}>
              <td className="ellip" style={{ width: '55%' }} title={`${e.title} · ${e.culprit}`}>
                {e.fatal && <span className="red">crashed · </span>}
                <A to={to}>{e.title}</A> <span className="muted">{e.culprit}</span>
              </td>
              <td><span className="pill">{e.platform ?? platform}</span></td>
              <td className="mono num">{e.events}</td>
              <td className="mono num">1</td>
              <td className="mono">{dayHm(e.lastSeen)}</td>
              <td><Ext href={href(exploreHref('sentry', `project:${project} user.id:${user}`))}>S</Ext></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Requests per value (an IP address, a user agent, a route). */
export function CountList({ title, counts }: { title: string; counts: Count[] }) {
  return (
    <div>
      <h6 className="h6">{title}</h6>
      {counts.length === 0 ? (
        <span className="muted">—</span>
      ) : (
        <table className="t">
          <tbody>
            {counts.map((c) => (
              <tr key={c.value}>
                <td className="mono ellip" style={{ width: '75%' }} title={c.value}>{c.value}</td>
                <td className="mono num">{n0(c.n)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** "helper:23376", "client:41234", "staff:billing", "anonymous:<hex>", a replay id or "trace:<hex>" → the page it opens. */
export function parseLookup(text: string): string | undefined {
  const t = text.trim();
  const m = /^(helper|client|admin|staff|replay|trace|anonymous)\s*[:\s]\s*([0-9a-zA-Z-]+)$/.exec(t);
  const kind = m?.[1];
  const id = (m?.[2] ?? t).toLowerCase();
  if ((kind === 'helper' || kind === 'client') && /^[0-9]{1,10}$/.test(id)) return `people/${kind}/${id}`;
  if ((kind === 'admin' || kind === 'staff') && /^[a-z-]{2,30}$/.test(id)) return `people/staff/${id}`;
  if (kind === 'trace' && /^[0-9a-f]{16,32}$/.test(id)) return exploreHref('tempo', id, { view: 'trace' });
  if (kind === 'anonymous' && /^[0-9a-f]{32}$/.test(id)) return `people/anonymous/${id}`;
  if ((kind === 'replay' || kind === undefined) && /^[0-9a-f]{32}$/.test(id)) return `sessions/replay/${id}`;
  return undefined;
}
