import { useMemo, useState } from 'react';
import { NOW, dayHm, n0 } from '../../synthetic/core';
import { ANONYMOUS, HELPERS, SOME_CLIENTS, STAFF, summary } from '../../synthetic/people';
import { SESSIONS } from '../../synthetic/sessions';
import { A, exploreHref, go } from '../../router';
import { PageHeader, Panel, useClearance, usePager } from '../../ui';
import { NeedsLevel, Tile, Tiles } from '../access/clearance';
import { Count0, parseLookup } from './parts';

// People: who is affected, and what is known about one id? Helpers and staff active in the time
// range, errors first. Counts are c1; a person by id c2; staff, names and IPs c3.

type Kind = '' | 'helper' | 'staff';

interface Row {
  kind: 'helper' | 'staff';
  id: string;
  name: string;
  lastSeen: number;
  sessions: number;
  requests: number;
  e4: number;
  e5: number;
  app: number;
  release: string;
}

const pctOf = (part: number, all: number) => `${((part / all) * 100).toFixed(1)} %`;

export function People() {
  const level = useClearance();
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<Kind>('');
  const [errors, setErrors] = useState(false);
  const open = parseLookup(q);

  const rows = useMemo(() => {
    const all: Row[] = [
      ...HELPERS.map((h): Row => ({ kind: 'helper', id: h.id, name: `helper ${h.id}`, lastSeen: h.lastSeen, sessions: h.sessions.length, requests: h.requests, e4: h.errors4xx, e5: h.errors5xx, app: h.appErrors, release: h.versions[0]!.value })),
      ...(level >= 3 ? STAFF.map((s): Row => ({ kind: 'staff', id: s.id, name: `staff ${s.id}`, lastSeen: s.lastSeen, sessions: s.sessions.length, requests: s.requests, e4: s.errors4xx, e5: s.errors5xx, app: s.errors.reduce((n, e) => n + e.events, 0), release: '2026.12.1' })) : []),
    ];
    const needle = q.trim().toLowerCase();
    return all
      .filter((p) => !kind || p.kind === kind)
      .filter((p) => !errors || p.e4 + p.e5 + p.app > 0)
      .filter((p) => !needle || open || p.name.includes(needle) || p.release.includes(needle))
      .sort((a, b) => b.e5 - a.e5 || b.app - a.app || b.e4 - a.e4 || b.lastSeen - a.lastSeen || a.name.localeCompare(b.name));
  }, [q, kind, errors, open, level]);
  const pager = usePager(rows, 50);
  const oldest = SESSIONS[SESSIONS.length - 1]!.start;

  return (
    <div className="page">
      <PageHeader title="People" sub="Who is affected, and what is known about one id? From the backend's access log. Counts are c1; a person by id c2; staff, names and IPs c3." />
      <Tiles>
        <Tile label="Helpers active" value={n0(summary.helpers)} tone="blue">distinct helper ids on app requests · the list below</Tile>
        <Tile label="Staff active" value={summary.admins} tone="blue">distinct staff ids on the Admin web</Tile>
        <Tile label="Helper logins" value={summary.logins} tone="orange">{summary.loginsFailed} failed ({pctOf(summary.loginsFailed, summary.logins)})</Tile>
        <Tile label="Anonymous" value={summary.anonymousSessions}>sessions without a login · {n0(summary.anonymousRequests)} requests</Tile>
      </Tiles>

      <Panel title="People" sub="everyone active in the demo's newest hour · errors first · click a row for the person's page">
        <form
          className="frow2"
          onSubmit={(e) => {
            e.preventDefault();
            if (open) go(open);
          }}
        >
          <input className="inp" style={{ width: 380 }} placeholder="⌕ filter by id or release · helper:23376, staff:billing, a replay or trace:<id> opens it" value={q} onChange={(e) => { setQ(e.target.value); pager.reset(); }} />
          <span className="seg">
            <button type="button" className={kind === '' ? 'on' : ''} onClick={() => setKind('')}>Everyone</button>
            <button type="button" className={kind === 'helper' ? 'on' : ''} onClick={() => setKind('helper')}>Helpers</button>
            <button type="button" className={kind === 'staff' ? 'on' : ''} onClick={() => setKind('staff')}>Staff</button>
          </span>
          <label className="chk"><input type="checkbox" checked={errors} onChange={(e) => setErrors(e.target.checked)} /> With errors</label>
          {open && <span className="muted">→ Enter opens {open.startsWith('explore') ? 'the trace in Explore' : open.replace(/^people\/|^sessions\//, '').replace('/', ' ')}</span>}
        </form>
        {level < 2 ? (
          <NeedsLevel level={2}>A row names a person by id. Your clearance shows the counts above only.</NeedsLevel>
        ) : (
          <>
            <p className="muted" style={{ fontSize: 10.5, margin: '0 0 6px' }}>
              {rows.length} people active between {dayHm(oldest)} and {dayHm(NOW)} (Berlin){level < 3 ? ' · helpers only (staff are c3)' : ''}
            </p>
            {kind === 'staff' && level < 3 && <NeedsLevel level={3}>Staff rows are staff data. Your clearance shows helpers only.</NeedsLevel>}
            {rows.length === 0 ? (
              <div className="empty">Nobody matches these filters.</div>
            ) : (
              <table className="t">
                <thead>
                  <tr>
                    <th>Person</th>
                    <th>Last seen (Berlin)</th>
                    <th className="num">Sessions</th>
                    <th className="num">Requests</th>
                    <th className="num">4xx</th>
                    <th className="num">5xx</th>
                    <th className="num">App errors</th>
                    <th>Release</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {pager.shown.map((p) => {
                    const to = `people/${p.kind}/${p.id}`;
                    const sentry = exploreHref('sentry', `project:${p.kind === 'helper' ? 'tendlo-helper-app' : 'tendlo-admin-web'} user.id:${p.id} has:replay`);
                    return (
                      <tr key={p.name} className="click" onClick={() => go(to)}>
                        <td>
                          <A to={to}>{p.name}</A>
                          {p.kind === 'staff' && <span className="tag">Admin web</span>}
                        </td>
                        <td className="mono">≈ {dayHm(p.lastSeen)}</td>
                        <td className="num mono">{p.sessions}</td>
                        <td className="num mono">{n0(p.requests)}</td>
                        <td className="num"><Count0 n={p.e4} tone="orange" /></td>
                        <td className="num"><Count0 n={p.e5} tone="red" /></td>
                        <td className="num"><Count0 n={p.app} tone="red" /></td>
                        <td className="mono">{p.release}</td>
                        <td><A to={sentry}>Replays ↗</A></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {pager.pager}
          </>
        )}
      </Panel>

      <p className="foot">
        Clients use no app, so they are not in this list: open one with the box above (<code>client:&lt;id&gt;</code>) or from a helper's page, e.g.{' '}
        {SOME_CLIENTS.map((c, i) => (
          <span key={c}>{i > 0 && ', '}<A to={`people/client/${c}`}>client {c}</A></span>
        ))}
        . Phones without a login:{' '}
        {ANONYMOUS.length
          ? ANONYMOUS.map((s, i) => (
              <span key={s.id}>{i > 0 && ', '}<A to={`people/anonymous/${s.id}`}>anonymous {s.id.slice(0, 8)}</A></span>
            ))
          : 'none in the newest hour'}{' '}
        · all of them are on the <A to="sessions">Sessions</A> page.
      </p>
    </div>
  );
}
