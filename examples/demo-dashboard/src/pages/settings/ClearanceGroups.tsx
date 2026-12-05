import { useMemo, useRef, useState } from 'react';
import { HOLDERS, LEVEL_TEXT, REALM_FILE, ROUTES, holdersAt } from '../../synthetic/access';
import { A } from '../../router';
import { Badge, PageHeader, Panel, useClearance, usePager } from '../../ui';
import { LevelBadge, LockChip, Pending, Tile, Tiles } from '../access/clearance';

// Settings › Clearance groups: what each level unlocks, who holds it (from Git, read-only), where
// each level applies, and every route of the backend with the level it refuses below. Access &
// clearance shows YOUR level; this page shows everyone's. Memberships change only by a PR.

export function ClearanceGroups() {
  const level = useClearance();
  const [routeLevel, setRouteLevel] = useState(0);
  const routesRef = useRef<HTMLDivElement>(null);
  const showRoutes = (l: number) => {
    setRouteLevel(l);
    routesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const held = HOLDERS.filter((h) => h.level > 0);
  return (
    <div className="page">
      <PageHeader title="Clearance groups" time={false} sub="Which identity-provider group is which level, who holds it, and where each level applies. Changed by PR to users-tendlo.yaml." />
      <Tiles>
        <Tile label="People with access" value={held.length} tone="blue">{HOLDERS.length - held.length} revoked entry kept</Tile>
        <Tile label="Hold c3 or more" value={held.filter((h) => h.level >= 3).length} tone="orange">names, money, personal data</Tile>
        <Tile label="Routes" value={ROUTES.length}>{ROUTES.filter((r) => r.level > 1).length} refuse below c2 or more</Tile>
        <Tile label="Realm file" value="synced" tone="green">from Git, read-only</Tile>
      </Tiles>

      <Panel title="Levels, groups and holders" sub={`realm tendlo, from ${REALM_FILE}`}>
        <table className="t">
          <thead>
            <tr>
              <th>Level</th>
              <th style={{ width: '30%' }}>Unlocks</th>
              <th>Group</th>
              <th>Holders</th>
              <th className="num">Routes</th>
              <th>Approvers</th>
              <th>How to get it</th>
            </tr>
          </thead>
          <tbody>
            {LEVEL_TEXT.map((l) => (
              <tr key={l.level}>
                <td>
                  <LevelBadge level={l.level} />
                  {level === l.level && <> <Badge tone="green">you</Badge></>}
                </td>
                <td className="wrap">{l.unlocks}</td>
                <td><code>{l.group}</code></td>
                <td>{l.level === 1 ? 'everyone' : holdersAt(l.level)}</td>
                <td className="num"><a onClick={() => showRoutes(l.level)}>{ROUTES.filter((r) => r.level === l.level).length}</a></td>
                <td>{l.level === 1 ? '—' : l.level === 4 ? 'finance' : l.level === 2 ? 'engineering lead' : 'data protection lead'}</td>
                <td className="wrap">{l.howTo}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Pending what="Time-limited grants and break-glass">Source: grant files with an expiry and the grant, expire and break-glass workflows; today a level is held until a PR removes it.</Pending>
      </Panel>

      <Holders level={level} />
      <WhereItApplies />
      <div ref={routesRef}>
        <Routes level={routeLevel} setLevel={setRouteLevel} />
      </div>

      <Panel title="Audit and oversight" end={<A to="access">Audit log →</A>}>
        <p style={{ margin: 0 }}>
          Every read that needs c3 or more (staff sessions, names, invoices, personal data, exports) writes one line to Loki, <code>{'{service_name="tendlo-grafana-app", kind="clearance-audit"}'}</code>, with who, the level used and the object.
          Access &amp; clearance shows them for the last 24 hours. Membership changes are Git history: the commits to <code>users-tendlo.yaml</code>. Staff pages show employee activity, so staff identity stays c3.
        </p>
      </Panel>
    </div>
  );
}

function Holders({ level }: { level: number }) {
  const [view, setView] = useState<number | 'all'>('all');
  const count = (k: number | 'all') => (k === 'all' ? HOLDERS.length : HOLDERS.filter((p) => p.level === k).length);
  const shown = HOLDERS.filter((p) => view === 'all' || p.level === view);
  const { shown: page, pager, reset } = usePager(shown, 25);
  return (
    <Panel title="Holders" sub={`${HOLDERS.filter((h) => h.level && !h.grafana).length} with a clearance group but no Grafana role (cannot sign in)`} end={<span>Change by PR: edit <code>users-tendlo.yaml</code></span>}>
      {level < 3 ? (
        <p style={{ margin: 0 }}>Names need <LockChip level={3} what="clearance group holders" />. Counts per level are in the table above.</p>
      ) : (
        <>
          <div className="frow2">
            <span className="seg">
              <button className={view === 'all' ? 'on' : ''} onClick={() => { setView('all'); reset(); }}>All ({count('all')})</button>
              {[5, 4, 3, 2, 1].map((l) => (
                <button key={l} className={view === l ? 'on' : ''} onClick={() => { setView(l); reset(); }}>c{l} ({count(l)})</button>
              ))}
              <button className={view === 0 ? 'on' : ''} onClick={() => { setView(0); reset(); }}>No access ({count(0)})</button>
            </span>
          </div>
          {page.length === 0 ? (
            <p className="muted">No one holds this.</p>
          ) : (
            <table className="t">
              <thead>
                <tr>
                  <th>Person</th>
                  <th>Level</th>
                  <th>Grafana role</th>
                  <th>Sentry</th>
                </tr>
              </thead>
              <tbody>
                {page.map((p) => (
                  <tr key={p.name}>
                    <td>{p.name}</td>
                    <td>{p.level ? <LevelBadge level={p.level} /> : <Badge>{p.enabled ? 'no groups' : 'disabled'}</Badge>}</td>
                    <td>{p.grafana || (p.level ? <span className="orange">none: cannot sign in</span> : '—')}</td>
                    <td>{p.sentry ? 'yes' : '—'}</td>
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

function WhereItApplies() {
  const sections = useMemo(() => {
    const m = new Map<string, { path?: string; cells: string[][] }>();
    for (const r of ROUTES) {
      const e = m.get(r.section) ?? { path: r.path, cells: [[], [], [], [], []] };
      e.cells[r.level - 1]!.push(r.what);
      if (r.identity) e.cells[2]!.push(r.identity);
      m.set(r.section, e);
    }
    return [...m.entries()];
  }, []);
  return (
    <Panel title="Where clearance applies" sub="per section, what each level adds (c3: what is removed below it); every line is a route below">
      <table className="t">
        <thead>
          <tr>
            <th>Section</th>
            {[1, 2, 3, 4, 5].map((l) => (
              <th key={l}><LevelBadge level={l} /></th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sections.map(([name, e]) => (
            <tr key={name}>
              <td>{e.path ? <A to={e.path}>{name}</A> : name}</td>
              {e.cells.map((c, i) => (
                <td key={i} className={`wrap ${c.length ? '' : 'muted'}`}>{c.length ? [...new Set(c)].join('; ') : '—'}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

function Routes({ level, setLevel }: { level: number; setLevel: (n: number) => void }) {
  const [section, setSection] = useState('all');
  const sections = [...new Set(ROUTES.map((r) => r.section))];
  const inSection = (r: (typeof ROUTES)[number]) => section === 'all' || r.section === section;
  const shown = ROUTES.filter((r) => inSection(r) && (!level || r.level === level));
  const { shown: page, pager, reset } = usePager(shown, 25);
  const at = (l: number) => ROUTES.filter((r) => inSection(r) && (!l || r.level === l)).length;
  return (
    <Panel title="Every route" sub="the backend's routes and the level each refuses below; CI fails when a route has no line here">
      <div className="frow2">
        <span className="seg">
          {[0, 1, 2, 3, 4, 5].map((l) => (
            <button key={l} className={level === l ? 'on' : ''} onClick={() => { setLevel(l); reset(); }}>{l ? `c${l}` : 'All'} ({at(l)})</button>
          ))}
        </span>
        <select className="inp" value={section} onChange={(e) => { setSection(e.target.value); reset(); }}>
          <option value="all">Every section ({ROUTES.filter((r) => !level || r.level === level).length})</option>
          {sections.map((s) => (
            <option key={s} value={s}>{s} ({ROUTES.filter((r) => r.section === s && (!level || r.level === level)).length})</option>
          ))}
        </select>
      </div>
      {page.length === 0 ? (
        <p className="muted">No route needs this level{section === 'all' ? '' : ' in this section'}.</p>
      ) : (
        <table className="t">
          <thead>
            <tr>
              <th>Route</th>
              <th>Page</th>
              <th>Answers with</th>
              <th>Needs</th>
              <th>Removed below c3</th>
            </tr>
          </thead>
          <tbody>
            {page.map((r) => (
              <tr key={r.route}>
                <td><code>{r.route}</code></td>
                <td>{r.path ? <A to={r.path}>{r.section}</A> : r.section}</td>
                <td className="wrap">{r.what}</td>
                <td><LevelBadge level={r.level} /></td>
                <td>{r.identity ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {pager}
    </Panel>
  );
}
