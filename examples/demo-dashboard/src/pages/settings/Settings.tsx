import { Fragment, useMemo, useState } from 'react';
import { NOW, dayTime } from '../../synthetic/core';
import { ROUTES } from '../../synthetic/access';
import { ENV_FILE, FEEDS, PROVISIONING, SECRETS, STORES, VERSIONS, type Feed, type Health, type PageRef } from '../../synthetic/settings';
import { A, exploreHref } from '../../router';
import { Badge, PageHeader, Panel, type Tone } from '../../ui';
import { LevelBadge, Tile, Tiles } from '../access/clearance';

// Settings: is the app healthy, and if not, what to fix. Every store, every feed a page depends on
// and every secret, each checked on load; a red or orange line says what is wrong and where the fix
// is made. Read-only: the app is provisioned from Git, so a fix is a PR, never a form here.

export const HEALTH: Record<Health, { tone: Tone; text: string }> = {
  ok: { tone: 'green', text: 'ok' },
  'not-set-up': { tone: 'orange', text: 'not set up' },
  stale: { tone: 'orange', text: 'stale' },
  failing: { tone: 'red', text: 'failing' },
};

const okCount = (xs: { state: Health }[]) => xs.filter((x) => x.state === 'ok').length;

function Pages({ pages }: { pages: PageRef[] }) {
  return (
    <>
      {pages.map((p, i) => (
        <Fragment key={p.path}>
          {i > 0 && ', '}
          <A to={p.path}>{p.title}</A>
        </Fragment>
      ))}
    </>
  );
}

const agoS = (ms: number, now: number) => {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  return s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

export function Settings() {
  const [checked, setChecked] = useState(NOW);
  const [busy, setBusy] = useState(false);
  const secretsSet = SECRETS.filter((x) => x.set).length;
  const recheck = () => {
    setBusy(true);
    setTimeout(() => {
      setChecked(Date.now());
      setBusy(false);
    }, 600);
  };
  const attention = [
    ...STORES.filter((x) => x.state !== 'ok').map((x) => ({ what: `${x.name} (store)`, state: x.state, problem: x.problem, fix: x.fix })),
    ...FEEDS.filter((x) => x.state !== 'ok').map((x) => ({ what: `${x.name} (feed)`, state: x.state, problem: x.problem, fix: x.fix })),
    ...SECRETS.filter((x) => !x.set).map((x) => ({ what: `${x.name} (secret)`, state: 'not-set-up' as Health, problem: 'not set', fix: x.fix })),
  ];
  const tone = (ok: boolean) => (ok ? 'green' : 'orange');
  return (
    <div className="page">
      <PageHeader title="Settings" time={false} sub="Is the app healthy, and if not, what to fix. Changed by PR, not here." />
      <Tiles>
        <Tile label="Stores answering" value={<span className={tone(okCount(STORES) === STORES.length)}>{okCount(STORES)} of {STORES.length}</span>} tone="green">{STORES.filter((x) => x.state !== 'ok').map((x) => x.name).join(', ') || 'all of them'}</Tile>
        <Tile label="Feeds arriving" value={<span className={tone(okCount(FEEDS) === FEEDS.length)}>{okCount(FEEDS)} of {FEEDS.length}</span>} tone="orange">{FEEDS.filter((x) => x.state !== 'ok').map((x) => x.name).join(', ') || 'all fresh'}</Tile>
        <Tile label="Secrets set" value={<span className={tone(secretsSet === SECRETS.length)}>{secretsSet} of {SECRETS.length}</span>} tone="orange">set or not, never the value</Tile>
        <Tile label="Clearance check" value={<span className="green">works</span>} tone="green">identity-provider keys load; your token is verified</Tile>
        <Tile label="Running" value={`app ${VERSIONS.plugin}`} tone="blue">Grafana {VERSIONS.grafana} · ouo11y stack</Tile>
      </Tiles>
      <div className="frow2" style={{ justifyContent: 'space-between', marginTop: 8 }}>
        <span className="muted" style={{ fontSize: 10.5 }}>
          Checked {dayTime(checked)} · every fix is made in <code>{PROVISIONING}</code> or <code>{ENV_FILE}</code>
        </span>
        <button className="btn" onClick={recheck} disabled={busy}>{busy ? '◌ Checking' : '↻ Check again'}</button>
      </div>

      <Panel title="Needs attention" sub={attention.length ? `${attention.length} to fix` : undefined}>
        {attention.length === 0 ? (
          <p className="green">Nothing to fix: every store answers, every feed is fresh, every secret is set.</p>
        ) : (
          <table className="t">
            <thead>
              <tr>
                <th>What</th>
                <th>Status</th>
                <th>Problem</th>
                <th style={{ width: '50%' }}>Fix</th>
              </tr>
            </thead>
            <tbody>
              {attention.map((i) => (
                <tr key={i.what}>
                  <td>{i.what}</td>
                  <td><Badge tone={HEALTH[i.state].tone}>{HEALTH[i.state].text}</Badge></td>
                  <td>{i.problem ?? '—'}</td>
                  <td className="wrap">{i.fix ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      <Panel title="Data sources" sub="each probed on load, 5 s each: build info, readiness, or the signing keys">
        <table className="t">
          <thead>
            <tr>
              <th>Source</th>
              <th>Used for</th>
              <th>Pages</th>
              <th>Where</th>
              <th>Version</th>
              <th className="num">Answer</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {STORES.map((x) => (
              <Fragment key={x.name}>
                <tr>
                  <td className="strong">{x.name}</td>
                  <td className="wrap">{x.usedFor}</td>
                  <td className="wrap"><Pages pages={x.pages} /></td>
                  <td><code>{x.host}</code></td>
                  <td className="mono">{x.version}</td>
                  <td className="num mono">{x.ms} ms</td>
                  <td><Badge tone={HEALTH[x.state].tone}>{x.state === 'ok' ? 'answers' : HEALTH[x.state].text}</Badge></td>
                </tr>
                {x.detail && (
                  <tr className="sub">
                    <td />
                    <td colSpan={6}>{x.detail}</td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </Panel>

      <Feeds checked={checked} />

      <Panel title="Secrets" sub="whether each is set, never its value">
        <table className="t">
          <thead>
            <tr>
              <th>Secret</th>
              <th>Comes from</th>
              <th>Without it</th>
              <th>Status</th>
              <th>Fix</th>
            </tr>
          </thead>
          <tbody>
            {SECRETS.map((x) => (
              <tr key={x.name}>
                <td><code>{x.name}</code></td>
                <td><code>{x.env}</code> in <code>{ENV_FILE}</code></td>
                <td className="wrap">{x.unlocks}</td>
                <td>{x.set ? <Badge tone="green">set</Badge> : <Badge tone="orange">missing</Badge>}</td>
                <td className="wrap">{x.fix ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>

      <div className="two">
        <Panel title="Escape hatches" sub="where the G and S links on every page open">
          <table className="t">
            <tbody>
              <tr>
                <th>G opens</th>
                <td className="wrap">Explore in this Grafana, on its data sources <code>loki</code>, <code>mimir</code>, <code>tempo</code>: the same stores the app reads. Try one: the queries under Feeds above.</td>
              </tr>
              <tr>
                <th>S opens</th>
                <td className="wrap">Sentry, projects <code>tendlo-helper-app</code> and <code>tendlo-admin-web</code>; in the demo, <A to={exploreHref('sentry', 'project:tendlo-helper-app is:unresolved')}>their events in Explore</A></td>
              </tr>
            </tbody>
          </table>
        </Panel>
        <Panel title="Privacy" sub="what the backend enforces before data leaves it" end={<A to="settings/clearance-groups">Every route and its level →</A>}>
          <table className="t">
            <tbody>
              <tr><th>Your level</th><td className="wrap">the highest clearance-c&lt;N&gt; group in your verified ID token; no token is c1</td></tr>
              <tr><th>Rows</th><td className="wrap">{ROUTES.filter((r) => r.level === 2).length} of {ROUTES.length} routes refuse below <LevelBadge level={2} /></td></tr>
              <tr><th>Who a person is</th><td className="wrap">{ROUTES.filter((r) => r.identity).length} routes remove names, staff ids and IPs below <LevelBadge level={3} />; {ROUTES.filter((r) => r.level === 3).length} refuse below it</td></tr>
              <tr><th>Money</th><td className="wrap">{ROUTES.filter((r) => r.level === 4).length} routes refuse below <LevelBadge level={4} /></td></tr>
              <tr><th>Personal data</th><td className="wrap">{ROUTES.filter((r) => r.level === 5).length} route refuses below <LevelBadge level={5} />; replays are masked at the source</td></tr>
              <tr><th>Audit</th><td className="wrap">every c3, c4 and c5 read is written to Loki: <A to="access">Access &amp; clearance · Audit log</A></td></tr>
              <tr><th>Browser</th><td className="wrap">pages call the app backend only; no page queries a store from your browser</td></tr>
            </tbody>
          </table>
        </Panel>
      </div>
    </div>
  );
}

type View = 'all' | 'problems';
const STORE_NAMES = ['all', 'Loki', 'Mimir', 'Tempo'] as const;

function Feeds({ checked }: { checked: number }) {
  const [view, setView] = useState<View>('all');
  const [store, setStore] = useState<(typeof STORE_NAMES)[number]>('all');
  const byStore = (x: Feed) => store === 'all' || x.store === store;
  const byView = (x: Feed) => view === 'all' || x.state !== 'ok';
  const rows = useMemo(() => FEEDS.filter((x) => byStore(x) && byView(x)), [view, store]); // eslint-disable-line react-hooks/exhaustive-deps
  const inView = FEEDS.filter(byView);
  return (
    <Panel title="Feeds" sub="the telemetry each page reads, and when its newest sample, line or trace arrived">
      <div className="frow2">
        <span className="seg">
          <button className={view === 'all' ? 'on' : ''} onClick={() => setView('all')}>All ({FEEDS.filter(byStore).length})</button>
          <button className={view === 'problems' ? 'on' : ''} onClick={() => setView('problems')}>Not ok ({FEEDS.filter((x) => byStore(x) && x.state !== 'ok').length})</button>
        </span>
        <span className="seg">
          {STORE_NAMES.map((st) => (
            <button key={st} className={store === st ? 'on' : ''} onClick={() => setStore(st)}>
              {st === 'all' ? 'Every store' : st} ({st === 'all' ? inView.length : inView.filter((x) => x.store === st).length})
            </button>
          ))}
        </span>
      </div>
      {rows.length === 0 ? (
        <p className="muted">No feed here is {view === 'problems' ? 'stale or failing' : 'listed'}.</p>
      ) : (
        <table className="t">
          <thead>
            <tr>
              <th>Feed</th>
              <th>Store</th>
              <th>Query</th>
              <th>Newest</th>
              <th>Expected</th>
              <th>Status</th>
              <th>Pages</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((f) => (
              <Fragment key={f.name}>
                <tr>
                  <td className="strong">{f.name}</td>
                  <td>{f.store}</td>
                  <td className="ellip" style={{ width: '34%' }}>
                    <A to={exploreHref(f.store === 'Loki' ? 'loki' : f.store === 'Mimir' ? 'mimir' : 'tempo', f.query)} title="Open this query in Explore (G)"><code>{f.query}</code></A>
                  </td>
                  <td title={dayTime(f.lastSeen)}>{agoS(f.lastSeen, checked)}</td>
                  <td>{f.expect}</td>
                  <td><Badge tone={HEALTH[f.state].tone}>{f.state === 'ok' ? 'fresh' : f.problem ?? HEALTH[f.state].text}</Badge></td>
                  <td className="wrap"><Pages pages={f.pages} /></td>
                </tr>
                {f.fix && f.state !== 'ok' && (
                  <tr className="sub">
                    <td />
                    <td colSpan={6}>Fix: {f.fix}</td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}
