import { Fragment, useMemo, useState } from 'react';
import { Badge, Button, Icon, RadioButtonGroup, type BadgeColor } from '@grafana/ui';
import { NOW, dayTime } from '../../model/core';
import { ROUTES } from '../../model/access';
import { ENV_FILE, FEEDS, PROVISIONING, SECRETS, STORES, VERSIONS, type Feed, type Health, type PageRef } from '../../model/settings';
import { A, exploreHref } from '../../router';
import { PageHeader } from '../../ui';
import { Look, Sect } from '../access/look';

// Settings: is the app healthy, and if not, what to fix. Every store, every feed a page depends on
// and every secret, each checked on load; a red or orange line says what is wrong and where the fix
// is made. Read-only: the app is provisioned from Git, so a fix is a PR, never a form here.

export const HEALTH: Record<Health, { tone: BadgeColor; text: string }> = {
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
  const wired = okCount(STORES) === STORES.length && SECRETS.every((x) => x.set);
  return (
    <Look>
      <PageHeader title="Settings" time={false} sub="Where the app reads from, where its links go, and what it hides. Changed by PR, not here." />

      <Sect
        title="Data sources"
        sub={`app ${VERSIONS.plugin} · Grafana ${VERSIONS.grafana}`}
        tag={<Badge color={wired ? 'green' : 'orange'} text={wired ? 'wired' : 'partly wired'} />}
        end={
          <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
            <span className="muted" style={{ fontSize: 12 }}>checked {dayTime(checked)}</span>
            <Button size="sm" variant="secondary" icon={busy ? 'spinner' : 'sync'} onClick={recheck} disabled={busy}>Check again</Button>
          </span>
        }
      >
        <table className="plain">
          <thead>
            <tr>
              <th>Source</th>
              <th>Used for</th>
              <th>Pages</th>
              <th>Connection</th>
              <th>Version</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {STORES.map((x) => (
              <tr key={x.name} title={x.detail}>
                <td>{x.name}</td>
                <td>{x.usedFor}</td>
                <td><Pages pages={x.pages} /></td>
                <td><code>{x.host}</code></td>
                <td>{x.version}</td>
                <td><Badge color={HEALTH[x.state].tone} text={x.state === 'ok' ? 'answers' : HEALTH[x.state].text} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Secrets (set or not, never their value):{' '}
          {SECRETS.map((x, i) => (
            <span key={x.name}>
              {i > 0 && ' · '}
              <code>{x.name}</code> {x.set ? 'set' : <span className="orange">missing</span>}
            </span>
          ))}
        </p>
        {STORES.filter((x) => x.detail).map((x) => (
          <p key={x.name} className="pending">
            <Icon name="info-circle" />
            <span>{x.name}: {x.detail}</span>
          </p>
        ))}
        <p className="pending">
          <Icon name="info-circle" />
          <span>Every fix is made in <code>{PROVISIONING}</code> or <code>{ENV_FILE}</code>.</span>
        </p>
      </Sect>

      <Sect title="Needs attention" sub={attention.length ? `${attention.length} to fix` : undefined}>
        {attention.length === 0 ? (
          <p className="muted">Nothing to fix: every store answers, every feed is fresh, every secret is set.</p>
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
                  <td><Badge color={HEALTH[i.state].tone} text={HEALTH[i.state].text} /></td>
                  <td>{i.problem ?? '—'}</td>
                  <td className="wrap">{i.fix ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Sect>

      <Feeds checked={checked} />

      <Sect title="Secrets" sub="whether each is set, never its value">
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
                <td><Badge color={x.set ? 'green' : 'orange'} text={x.set ? 'set' : 'missing'} /></td>
                <td className="wrap">{x.fix ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Sect>

      <Sect title="Escape hatches" sub="where the G and S links open" tag={<Badge color="green" text="wired" />}>
        <table className="plain">
          <tbody>
            <tr>
              <th style={{ width: 60 }}>G</th>
              <td>Explore in this Grafana, on the Tendlo data source: the same stores the app reads. Try one: the queries under Feeds above.</td>
            </tr>
            <tr>
              <th>S</th>
              <td>
                Sentry, projects tendlo-helper and tendlo-admin; in the demo, <A to={exploreHref('sentry', 'project:tendlo-helper is:unresolved')}>their events in Explore</A>
              </td>
            </tr>
          </tbody>
        </table>
      </Sect>

      <Sect title="Privacy" sub="what the backend enforces before data leaves it" tag={<Badge color="green" text="wired" />} end={<A to="settings/clearance-groups">Clearance groups →</A>}>
        <ul style={{ margin: 0, paddingLeft: 16 }}>
          <li>Your level is the highest <code>clearance-c&lt;N&gt;</code> Keycloak group in your verified ID token; no token is c1.</li>
          <li>Rows (sessions, replays, example traces, the sessions of an error) need c2: {ROUTES.filter((r) => r.level === 2).length} of {ROUTES.length} routes refuse below that.</li>
          <li>Who a person is (user id, names, staff ids, IPs) needs c3: {ROUTES.filter((r) => r.identity).length} routes remove it below c3, {ROUTES.filter((r) => r.level === 3).length} refuse.</li>
          <li>Money per row needs c4 ({ROUTES.filter((r) => r.level === 4).length} routes), personal data c5 ({ROUTES.filter((r) => r.level === 5).length} route); replays are masked at the source.</li>
          <li>Every c3, c4 and c5 read is written to Loki: <A to="access">Access &amp; clearance · Audit log</A>.</li>
          <li>Pages call the plugin backend only; no page queries a store from your browser.</li>
        </ul>
      </Sect>
    </Look>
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
    <Sect title="Feeds" sub="the telemetry each page reads, and when its newest sample, line or trace arrived">
      <div className="frow2">
        <RadioButtonGroup
          size="sm"
          value={view}
          onChange={setView}
          options={[
            { label: `All (${FEEDS.filter(byStore).length})`, value: 'all' },
            { label: `Not ok (${FEEDS.filter((x) => byStore(x) && x.state !== 'ok').length})`, value: 'problems' },
          ]}
        />
        <RadioButtonGroup size="sm" value={store} onChange={setStore} options={STORE_NAMES.map((st) => ({ label: `${st === 'all' ? 'Every store' : st} (${st === 'all' ? inView.length : inView.filter((x) => x.store === st).length})`, value: st }))} />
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
                    <A to={exploreHref(f.store === 'Loki' ? 'loki' : f.store === 'Mimir' ? 'mimir' : 'tempo', f.query)} title="Open this query in Explore (G)"><code style={{ color: 'inherit' }}>{f.query}</code></A>
                  </td>
                  <td title={dayTime(f.lastSeen)}>{agoS(f.lastSeen, checked)}</td>
                  <td>{f.expect}</td>
                  <td><Badge color={HEALTH[f.state].tone} text={f.state === 'ok' ? 'fresh' : f.problem ?? HEALTH[f.state].text} /></td>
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
    </Sect>
  );
}
