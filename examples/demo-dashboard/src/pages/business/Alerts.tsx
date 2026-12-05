import { useState } from 'react';
import { COMPANY, n0 } from '../../synthetic/core';
import { ALERTS, OWNERS, overText, sinceOf, thresholdText, type AlertState, type Owner } from '../../synthetic/alerts';
import { featureOf } from '../../synthetic/features';
import { flowOf } from '../../synthetic/flows';
import { A, go } from '../../router';
import { Dot, PageHeader } from '../../ui';
import { BPanel, Spark, Stat, StateBadge, Stats, alertHref, featureHref, flowHref } from './parts';

type SortBy = 'number' | 'longest' | 'over';

export function Alerts() {
  const [q, setQ] = useState('');
  const [st, setSt] = useState<'all' | AlertState>('all');
  const [owner, setOwner] = useState<'all' | Owner>('all');
  const [sort, setSort] = useState<SortBy>('number');
  const count = (s: AlertState) => ALERTS.filter((a) => a.state === s).length;
  const allAlong = ALERTS.filter((a) => a.state === 'firing' && a.weeks >= 26).length;
  const ql = q.trim().toLowerCase();
  const rows = ALERTS.filter(
    (a) =>
      (st === 'all' || a.state === st) &&
      (owner === 'all' || a.owner === owner) &&
      (!ql || [a.name, a.about, a.owner, a.flow, featureOf(a.feature)?.name ?? ''].join(' ').toLowerCase().includes(ql)),
  ).sort((a, b) =>
    sort === 'longest' ? b.weeks - a.weeks || a.n - b.n : sort === 'over' ? b.now / Math.max(1, b.threshold) - a.now / Math.max(1, a.threshold) : a.n - b.n,
  );

  return (
    <div className="page">
      <PageHeader
        title="Business alerts"
        sub="Outcomes of the money chain that should exist but do not, counted in the production database (read-only replica) and the backend logs. Each rule has a threshold, an owner and its own window."
        time={false}
        right={<span className="tp" style={{ border: '1px solid var(--border-weak)' }}>◷ each rule has its own window</span>}
      />
      <Stats>
        <Stat label="Rules" value={ALERTS.length} tone="blue">one per money-chain outcome</Stat>
        <Stat label="Firing" value={count('firing')} tone="red" vtone="red">above threshold now</Stat>
        <Stat label="Watch" value={count('watch')} tone="orange">no agreed threshold yet</Stat>
        <Stat label="OK" value={count('ok')} tone="green" vtone="green">zero or below threshold</Stat>
        <Stat label="Firing all along" value={allAlong} tone="red">above the line in every one of the last 26 weeks</Stat>
      </Stats>

      <BPanel
        title="All alerts"
        sub={
          <>
            {rows.length} of {ALERTS.length} · <Dot tone="red" /> firing <Dot tone="orange" /> watch <Dot tone="green" /> ok · thresholds and owners are proposals for {COMPANY} to confirm
          </>
        }
      >
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', margin: '2px 0 6px' }}>
          <input className="inp" style={{ width: 200 }} placeholder="⌕ alert, owner, feature or f1…f9" value={q} onChange={(e) => setQ(e.target.value)} />
          <span className="seg">
            {(['all', 'firing', 'watch', 'ok'] as const).map((s) => (
              <button key={s} className={st === s ? 'on' : ''} onClick={() => setSt(s)}>
                {s === 'all' ? `All ${ALERTS.length}` : `${s === 'ok' ? 'OK' : s[0]!.toUpperCase() + s.slice(1)} ${count(s)}`}
              </button>
            ))}
          </span>
          <span className="seg">
            {(['all', ...OWNERS] as const).map((o) => (
              <button key={o} className={owner === o ? 'on' : ''} onClick={() => setOwner(o)}>{o === 'all' ? 'All owners' : o}</button>
            ))}
          </span>
          <span className="muted" style={{ fontSize: 10.5 }}>Sort</span>
          <span className="seg">
            {([['number', 'Number'], ['longest', 'Longest firing'], ['over', 'Furthest over']] as const).map(([k, l]) => (
              <button key={k} className={sort === k ? 'on' : ''} onClick={() => setSort(k)}>{l}</button>
            ))}
          </span>
        </div>
        <table className="t tall">
          <thead>
            <tr>
              <th>Status</th>
              <th>Alert</th>
              <th>Feature</th>
              <th>Flow</th>
              <th className="num">Now</th>
              <th>Threshold</th>
              <th>Owner</th>
              <th>Since</th>
              <th>Last 26 weeks</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => {
              const f = featureOf(a.feature);
              const since = sinceOf(a);
              const fl = flowOf(a.flow)!;
              return (
                <tr key={a.n} className="click" onClick={() => go(alertHref(a.n))}>
                  <td><StateBadge s={a.state} /></td>
                  <td style={{ width: '24%' }}>
                    <A to={alertHref(a.n)}>{a.name}</A>
                    <span className="s2">{a.n} · {a.about}</span>
                  </td>
                  <td>{f ? <A to={featureHref(f.id)}>{f.name}</A> : '—'}</td>
                  <td><A to={flowHref(a.flow)}>{a.flow} {fl.title}</A></td>
                  <td className="num">
                    <span className={a.state === 'firing' ? 'red' : 'green'}>{n0(a.now)}</span>
                    <span className="s2">{a.window}</span>
                  </td>
                  <td>
                    {thresholdText(a)}
                    <span className="s2">{overText(a)}</span>
                  </td>
                  <td>{a.owner}</td>
                  <td>
                    {since.text}
                    <span className="s2">{since.sub}</span>
                  </td>
                  <td><Spark values={a.history} color={(i) => (a.history[i]! > a.threshold ? '#d10e5c' : '#1a7f4b')} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <div className="empty">No alert matches.</div>}
      </BPanel>
      <div className="foot">
        Now: each rule's own query on the production database (read-only replica), cached 5 minutes. Since and the last 26 weeks: each rule re-run as of every week back, coloured by the state it gave then. Slack routing goes through the business-alert gauge in Mimir and its Grafana alert rule.
      </div>
    </div>
  );
}
