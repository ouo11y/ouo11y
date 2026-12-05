import { dayTime, mmss, n0 } from '../../synthetic/core';
import { errs, type Sess } from '../../synthetic/sessions';
import type { Count } from '../../synthetic/people';
import { A, exploreHref, go } from '../../router';
import { Badge, usePager } from '../../ui';

/** A small bar chart: requests per day or per hour. */
export function Bars({ bars }: { bars: { label: string; n: number }[] }) {
  const max = Math.max(1, ...bars.map((b) => b.n));
  return (
    <div className="bars">
      {bars.map((b) => (
        <div key={b.label} className="b" title={`${b.label}: ${n0(b.n)} requests`}>
          <i style={{ height: `${(b.n / max) * 80}%` }} />
          <span>{b.label}</span>
        </div>
      ))}
    </div>
  );
}

export const hourBars = (byHour: number[]) => byHour.map((n, h) => ({ label: String(h).padStart(2, '0'), n }));

export const Count0 = ({ n, tone }: { n: number; tone: 'orange' | 'red' }) => (n > 0 ? <Badge tone={tone}>{n0(n)}</Badge> : <span className="muted">0</span>);

/** The sessions of one person, newest first; a row opens its replay. */
export function SessionsTable({ sessions, staff }: { sessions: Sess[]; staff?: boolean }) {
  const { shown, pager } = usePager(sessions, 15);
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
                  <A to={to} className="mono">{s.id.slice(0, 8)}</A>
                  {s.replay && <span className="tag">▷ replay</span>}
                </td>
                <td className="mono">{dayTime(s.start)}</td>
                <td className="mono">{mmss(s.lengthMs)}</td>
                <td className="mono">{s.release}</td>
                <td className="num mono">{s.reqs.length}</td>
                <td>
                  {e.c5 > 0 && <Badge tone="red">{e.c5} 5xx</Badge>} {e.c4 > 0 && <Badge tone="orange">{e.c4} 4xx</Badge>}
                  {e.c4 + e.c5 === 0 && <span className="muted">0</span>}
                </td>
                <td className="ellip" style={{ width: '42%', fontSize: 10.5 }} title={paths.join(' → ')}>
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
  if (errors.length === 0) return <div className="empty">No {project} error with this user id in the last 24 hours.</div>;
  return (
    <table className="t">
      <thead>
        <tr>
          <th>Error</th>
          {errors[0]!.platform !== undefined && <th>Platform</th>}
          <th className="num">Events</th>
          <th>Last seen</th>
        </tr>
      </thead>
      <tbody>
        {errors.map((e) => {
          const to = exploreHref('sentry', `project:${project} user.id:${user} "${e.title}"`);
          return (
            <tr key={e.title} className="click" onClick={() => go(to)}>
              <td className="ellip" style={{ width: '60%' }}>
                {e.fatal && <><Badge tone="red">crashed</Badge> </>}
                <A to={to}>{e.title}</A> <span className="muted">{e.culprit}</span>
              </td>
              {e.platform !== undefined && <td><span className="appchip">{e.platform}</span></td>}
              <td className="num mono">{e.events}</td>
              <td className="mono">{dayTime(e.lastSeen)}</td>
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
                <td className="mono ellip" style={{ width: '85%' }} title={c.value}>{c.value}</td>
                <td className="num mono">{n0(c.n)}</td>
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
