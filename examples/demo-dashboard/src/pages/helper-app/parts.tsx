import { useMemo, useState } from 'react';
import { dayHm, dayTime, mmss, n0 } from '../../synthetic/core';
import { PROJECT, type AppId, type ErrorGroup } from '../../synthetic/apps';
import { sessionById } from '../../synthetic/sessions';
import { A, exploreHref, go } from '../../router';
import { Badge, useClearance, usePager } from '../../ui';
import { Chip, Ext, Spark } from '../kit-apps';

export const errorHref = (g: ErrorGroup) => `${g.app}/errors/${g.id}`;
export const sentryIssues = (app: AppId, q: string) => exploreHref('sentry', `project:${PROJECT[app]} is:unresolved ${q}`);
export const title = (g: ErrorGroup) => `${g.type}${g.message ? `: ${g.message}` : ''}`;

/**
 * Error groups: the real ones paged, network noise folded into one row at the end. With
 * `filters`, a platform choice and "fatal only". `release` narrows to one release or bundle.
 */
export function ErrorsTable({ groups, filters, release, size = 10 }: { groups: ErrorGroup[]; filters?: boolean; release?: string; size?: number }) {
  const [platform, setPlatform] = useState('');
  const [fatal, setFatal] = useState(false);
  const scoped = useMemo(() => groups.map((g) => ({ g, n: release ? (g.releases[release] ?? 0) : g.events })).filter((x) => x.n > 0), [groups, release]);
  const real = scoped.filter((x) => !x.g.noise);
  const plats = Array.from(new Set(real.flatMap((x) => Object.keys(x.g.platforms))));
  const ev = (x: { g: ErrorGroup; n: number }) => (platform ? (x.g.platforms[platform] ?? 0) : x.n);
  const rows = real.filter((x) => !platform || x.g.platforms[platform]).filter((x) => !fatal || x.g.fatal > 0).sort((a, b) => ev(b) - ev(a));
  const noise = fatal ? [] : scoped.filter((x) => x.g.noise && (!platform || x.g.platforms[platform]));
  const { shown, pager } = usePager(rows, size);
  const fatalN = real.filter((x) => (!platform || x.g.platforms[platform]) && x.g.fatal > 0).length;
  return (
    <>
      {filters && (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 6 }}>
          {plats.length > 1 && (
            <span className="seg">
              <button className={platform === '' ? 'on' : ''} onClick={() => setPlatform('')}>All platforms · {real.length}</button>
              {plats.map((p) => (
                <button key={p} className={platform === p ? 'on' : ''} onClick={() => setPlatform(p)}>{p} · {real.filter((x) => x.g.platforms[p]).length}</button>
              ))}
            </span>
          )}
          <span className={`tog ${fatal ? 'on' : ''}`} onClick={() => setFatal(!fatal)}>Fatal only · {fatalN} <i /></span>
          <span className="muted small">{rows.length} groups · {n0(rows.reduce((a, x) => a + ev(x), 0))} events · trend over the last 24 hours</span>
        </div>
      )}
      {rows.length === 0 && noise.length === 0 ? (
        <p className="muted small">No error{release ? ' carries this release' : ''} in the last 24 hours.</p>
      ) : (
        <table className="t">
          <thead>
            <tr>
              <th>Error</th>
              <th>Platform</th>
              <th className="num">Events</th>
              <th className="num">Users</th>
              <th>Trend</th>
              <th>Last seen</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map(({ g, n }) => (
              <tr key={g.id} className="vtop click" onClick={() => go(errorHref(g))}>
                <td className="wrap" style={{ maxWidth: 520 }}>
                  <A to={errorHref(g)}>{title(g)}</A>
                  {g.culprit && <span className="sub mono">{g.culprit}</span>}
                </td>
                <td>{Object.keys(g.platforms).map((p) => <Chip key={p}>{p}</Chip>)}</td>
                <td className="num">{n0(platform ? (g.platforms[platform] ?? 0) : n)} {g.fatal > 0 && <Badge tone="red">{g.fatal} fatal</Badge>}</td>
                <td className="num">{n0(g.users)}</td>
                <td><Spark values={g.trend} /></td>
                <td className="mono">{dayHm(g.last)}</td>
                <td onClick={(e) => e.stopPropagation()}><Ext to={sentryIssues(g.app, `${g.type} ${g.message}`.slice(0, 60))} title="The issue in Sentry" /></td>
              </tr>
            ))}
            {noise.map(({ g, n }) => (
              <tr key={g.id} className="dim">
                <td className="wrap" colSpan={2}>{title(g)} <span className="muted">· network noise, folded</span></td>
                <td className="num">{n0(n)}</td>
                <td className="num">{n0(g.users)}</td>
                <td><Spark values={g.trend} /></td>
                <td className="mono">{dayHm(g.last)}</td>
                <td><Ext to={sentryIssues(g.app, g.type)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {pager}
    </>
  );
}

/** Sessions, newest first; a row opens the session (with its replay when it has one). */
export function SessionRows({ ids, showRelease = true, events }: { ids: string[]; showRelease?: boolean; events?: (id: string) => number }) {
  const level = useClearance();
  const rows = ids.map((id) => sessionById(id)!).filter(Boolean).sort((a, b) => b.start - a.start);
  const { shown, pager } = usePager(rows, 10);
  if (level < 2) return <p className="muted small">Session rows need c2 Telemetry.</p>;
  return (
    <>
      <table className="t">
        <thead>
          <tr>
            <th>Session</th>
            <th>Person</th>
            <th>Platform</th>
            {showRelease && <th>Release</th>}
            <th>Started (Berlin)</th>
            <th>Length</th>
            <th>Replay</th>
            {events && <th className="num">Events</th>}
          </tr>
        </thead>
        <tbody>
          {shown.map((s) => {
            const to = `sessions/replay/${s.id}`;
            return (
              <tr key={s.id} className="click" onClick={() => go(to)}>
                <td><A to={to} className="mono">{s.id.slice(0, 8)}</A></td>
                <td>{level >= 3 || s.person.kind !== 'helper' ? s.person.id : 'helper ••••'}</td>
                <td><Chip>{s.os}</Chip></td>
                {showRelease && <td className="mono">{s.release}</td>}
                <td className="mono">{dayTime(s.start)}</td>
                <td className="mono">{mmss(s.lengthMs)}</td>
                <td>{s.replay ? <A to={to}>▷ watch</A> : <span className="muted">—</span>}</td>
                {events && <td className="num">{events(s.id)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      {pager}
    </>
  );
}
