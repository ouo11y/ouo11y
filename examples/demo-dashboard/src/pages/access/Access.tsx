import { useMemo, useState } from 'react';
import { Badge, RadioButtonGroup } from '@grafana/ui';
import { dayTime } from '../../model/core';
import { AUDIT, LEVEL_TEXT, ROUTES } from '../../model/access';
import { A } from '../../router';
import { PageHeader, useClearance } from '../../ui';
import { KeyValues, LevelBadge, LockChip, Pending, requestHref } from './clearance';
import { Look, Sect, usePages } from './look';

// Access & clearance: your level and where it comes from, what each level unlocks and what is
// locked for you, how to get more, and the audit log of reads that needed c3 or more. In the demo
// your level is the switch in the header.

export function Access() {
  const level = useClearance();
  const open = ROUTES.filter((r) => r.level <= level).length;
  return (
    <Look>
      <PageHeader title="Access & clearance" sub="What you can see in this app, why, and how to get more." time={false} />
      <Sect title="You">
        <KeyValues
          rows={[
            ['User', 'demo guest'],
            ['Grafana role', 'Viewer'],
            ['Clearance', `c${level}`],
            ['From', 'your Keycloak ID token, verified (in the demo: the clearance pill above)'],
            ['Keycloak groups', `clearance-c${level}, grafana-viewers`],
            ['Routes open to you', `${open} of ${ROUTES.length} backend routes; the rest answer 403`],
            ['Audited reads, 24 hours', `${AUDIT.length}, ${AUDIT.filter((a) => a.you).length} by you`],
          ]}
        />
      </Sect>
      <Levels level={level} />
      <Locked level={level} />
      <Sect title="Active grants and break-glass">
        <Pending what="Time-limited grants and break-glass">Source: grant files with an expiry and an on-call break-glass workflow. Today a level is a permanent group, changed by PR.</Pending>
      </Sect>
      <AuditLog level={level} />
      <p style={{ margin: 0, display: 'flex', gap: 24 }}>
        <A to={requestHref(Math.min(5, level + 1))}>Request escalation →</A>
        <A to="settings/clearance-groups">Clearance groups, holders and every route →</A>
      </p>
    </Look>
  );
}

function Levels({ level }: { level: number }) {
  return (
    <Sect title="Levels" sub="your level is the highest clearance-c<N> group you are in; none is c1" end={<A to="settings/clearance-groups">Clearance groups and holders →</A>}>
      <table className="plain">
        <thead>
          <tr>
            <th>Level</th>
            <th>Unlocks</th>
            <th>Keycloak group</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {LEVEL_TEXT.map((l) => (
            <tr key={l.level}>
              <td>c{l.level}</td>
              <td>{l.unlocks}</td>
              <td><code>{l.group}</code></td>
              <td>{l.level <= level ? <Badge color="green" text="yours" /> : <LockChip level={l.level} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Sect>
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
    <Sect title="Locked for you" sub={locked.length ? `${locked.length} sections have rows above c${level}` : undefined}>
      {locked.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>Nothing: your level opens every route the backend has.</p>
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
    </Sect>
  );
}

function AuditLog({ level }: { level: number }) {
  const [lv, setLv] = useState(0);
  const [mine, setMine] = useState(false);
  const match = (r: (typeof AUDIT)[number], skip?: 'lv' | 'who') => (skip === 'lv' || !lv || r.level === lv) && (skip === 'who' || !mine || r.you);
  const shown = AUDIT.filter((r) => match(r));
  const { shown: page, pager, reset } = usePages(shown, 25);
  const levels = [...new Set(AUDIT.map((r) => r.level))].sort();
  return (
    <Sect title="Audit log" sub={`${AUDIT.length} reads that needed c3 or more, in the last 24 hours`}>
      {level < 3 ? (
        <p style={{ margin: 0 }}>
          {AUDIT.length} reads ({levels.map((l) => `c${l}: ${AUDIT.filter((r) => r.level === l).length}`).join(', ')}). The rows (what was read, by whom) need <LockChip level={3} what="the audit log's rows" />.
        </p>
      ) : (
        <>
          <div className="frow2">
            <RadioButtonGroup
              size="sm"
              value={mine}
              onChange={(v) => { setMine(v); reset(); }}
              options={[
                { label: `Everyone (${AUDIT.filter((r) => match(r, 'who')).length})`, value: false },
                { label: `You (${AUDIT.filter((r) => match(r, 'who') && r.you).length})`, value: true },
              ]}
            />
            <RadioButtonGroup
              size="sm"
              value={lv}
              onChange={(v) => { setLv(v); reset(); }}
              options={[{ label: `Any level (${AUDIT.filter((r) => match(r, 'lv')).length})`, value: 0 }, ...levels.map((l) => ({ label: `c${l} (${AUDIT.filter((r) => match(r, 'lv') && r.level === l).length})`, value: l }))]}
            />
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
    </Sect>
  );
}
