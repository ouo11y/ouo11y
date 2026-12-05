import { useMemo, useState } from 'react';
import { dayTime } from '../../synthetic/core';
import { AUDIT, LEVEL_TEXT, ROUTES, holdersAt } from '../../synthetic/access';
import { A } from '../../router';
import { PageHeader, Panel, useClearance, usePager } from '../../ui';
import { LevelBadge, LockChip, Pending, Tile, Tiles, requestHref } from './clearance';

// Access & clearance: your level and where it comes from, what each level unlocks and what is
// locked for you, how to get more, and the audit log of reads that needed c3 or more. In the demo
// your level is the switch in the header.

export function Access() {
  const level = useClearance();
  const open = ROUTES.filter((r) => r.level <= level).length;
  return (
    <div className="page">
      <PageHeader title="Access & clearance" sub="What you can see in this app, why, and how to get more." />
      <Tiles>
        <Tile label="Your clearance" value={<LevelBadge level={level} />} tone="green">from your identity-provider groups: clearance-c{level} (in the demo: the switch above)</Tile>
        <Tile label="Signed in as" value="demo guest">Grafana role Viewer</Tile>
        <Tile label="Routes open to you" value={`${open} of ${ROUTES.length}`}>every backend route; the rest answer 403</Tile>
        <Tile label="Audited reads, 24 hours" value={AUDIT.length}>{AUDIT.filter((a) => a.you).length} by you</Tile>
        <Tile label="Active grants" value="none">a level is held until a PR removes it</Tile>
      </Tiles>
      <Levels level={level} />
      <Locked level={level} />
      <Panel title="Active grants and break-glass">
        <Pending what="Time-limited grants and break-glass">Source: grant files with an expiry and an on-call break-glass workflow. Today a level is a permanent group, changed by PR.</Pending>
      </Panel>
      <AuditLog level={level} />
      <div className="links">
        <A to={requestHref(Math.min(5, level + 1))}>Request escalation →</A>
        <A to="settings/clearance-groups">Clearance groups, holders and every route →</A>
      </div>
    </div>
  );
}

function Levels({ level }: { level: number }) {
  return (
    <Panel title="Clearance levels" sub="aggregate anything · rows need clearance · a level includes the ones below" end={<A to="settings/clearance-groups">Clearance groups and holders →</A>}>
      <table className="t">
        <thead>
          <tr>
            <th>Level</th>
            <th style={{ width: '38%' }}>Unlocks</th>
            <th>Holders</th>
            <th>How to get it</th>
            <th>You</th>
          </tr>
        </thead>
        <tbody>
          {LEVEL_TEXT.map((l) => (
            <tr key={l.level}>
              <td><LevelBadge level={l.level} /></td>
              <td className="wrap">{l.unlocks}</td>
              <td>{l.level === 1 ? 'everyone' : `${holdersAt(l.level)} at c${l.level}`}</td>
              <td className="wrap">{l.howTo}</td>
              <td>{l.level <= level ? <span className="badge green">✓ yours</span> : <LockChip level={l.level} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

function Locked({ level }: { level: number }) {
  const locked = useMemo(() => {
    const m = new Map<string, { path?: string; level: number; whats: string[] }>();
    for (const r of ROUTES) {
      if (r.level <= level) continue;
      const e = m.get(r.section) ?? { path: r.path, level: r.level, whats: [] };
      e.whats.push(r.what);
      e.level = Math.min(e.level, r.level);
      m.set(r.section, e);
    }
    return [...m.entries()];
  }, [level]);
  return (
    <Panel title="Locked for you" sub={locked.length ? `${locked.length} sections have rows above c${level}` : undefined}>
      {locked.length === 0 ? (
        <p className="green" style={{ margin: 0 }}>Nothing: your level opens every route the backend has.</p>
      ) : (
        <table className="t">
          <thead>
            <tr>
              <th>Section</th>
              <th>Locked</th>
              <th>Needs</th>
            </tr>
          </thead>
          <tbody>
            {locked.map(([name, e]) => (
              <tr key={name}>
                <td>{e.path ? <A to={e.path}>{name}</A> : name}</td>
                <td className="wrap">{[...new Set(e.whats)].join('; ')}</td>
                <td><LockChip level={e.level} what={`${name}: ${e.whats[0]}`} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

function AuditLog({ level }: { level: number }) {
  const [lv, setLv] = useState(0);
  const [mine, setMine] = useState(false);
  const match = (r: (typeof AUDIT)[number], skip?: 'lv' | 'who') => (skip === 'lv' || !lv || r.level === lv) && (skip === 'who' || !mine || r.you);
  const shown = AUDIT.filter((r) => match(r));
  const { shown: page, pager, reset } = usePager(shown, 25);
  const levels = [...new Set(AUDIT.map((r) => r.level))].sort();
  return (
    <Panel title="Audit log" sub={`${AUDIT.length} reads that needed c3 or more, in the last 24 hours`}>
      {level < 3 ? (
        <p style={{ margin: 0 }}>
          {AUDIT.length} reads ({levels.map((l) => `c${l}: ${AUDIT.filter((r) => r.level === l).length}`).join(', ')}). The rows (what was read, by whom) need <LockChip level={3} what="the audit log's rows" />.
        </p>
      ) : (
        <>
          <div className="frow2">
            <span className="seg">
              <button className={!mine ? 'on' : ''} onClick={() => { setMine(false); reset(); }}>Everyone ({AUDIT.filter((r) => match(r, 'who')).length})</button>
              <button className={mine ? 'on' : ''} onClick={() => { setMine(true); reset(); }}>You ({AUDIT.filter((r) => match(r, 'who') && r.you).length})</button>
            </span>
            <span className="seg">
              <button className={!lv ? 'on' : ''} onClick={() => { setLv(0); reset(); }}>Any level ({AUDIT.filter((r) => match(r, 'lv')).length})</button>
              {levels.map((l) => (
                <button key={l} className={lv === l ? 'on' : ''} onClick={() => { setLv(l); reset(); }}>c{l} ({AUDIT.filter((r) => match(r, 'lv') && r.level === l).length})</button>
              ))}
            </span>
          </div>
          {shown.length === 0 ? (
            <p className="muted">No read with these filters.</p>
          ) : (
            <table className="t">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Who</th>
                  <th>Level used</th>
                  <th>Their level</th>
                  <th>Object</th>
                  <th>Route</th>
                </tr>
              </thead>
              <tbody>
                {page.map((r, i) => (
                  <tr key={i}>
                    <td className="mono">{dayTime(r.at)}</td>
                    <td>{r.you ? <b className="strong">you</b> : r.who}</td>
                    <td><LevelBadge level={r.level} /></td>
                    <td>c{r.viewerLevel}</td>
                    <td><A to={r.to}>{r.object}</A></td>
                    <td><code>{r.path}</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {pager}
        </>
      )}
    </Panel>
  );
}
