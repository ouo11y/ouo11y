import { useState } from 'react';
import { Icon, Input, RadioButtonGroup } from '@grafana/ui';
import { COMPANY, n0 } from '../../model/core';
import { ALERTS, OWNERS, overText, sinceOf, thresholdText, type AlertState, type Owner } from '../../model/alerts';
import { featureOf } from '../../model/features';
import { flowOf } from '../../model/flows';
import { A, go } from '../../router';
import { BPanel, Dot, Page, Spark, StateBadge, Tile, Tiles, alertHref, featureHref, flowHref } from './parts';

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
    <Page
      title="Business alerts"
      sub="Outcomes of the money chain that should exist but do not, counted in the production database (read-only replica) and the backend logs. Each rule has a threshold, an owner and its own window."
      time={false}
      right={<span className="tp" style={{ border: '1px solid var(--border-weak)', borderRadius: 4, height: 24 }}>◷ each rule has its own window</span>}
    >
      <Tiles kind="top">
        <Tile label="Rules" value={ALERTS.length} >one per money-chain outcome</Tile>
        <Tile label="Firing" value={count('firing')} tone="red" vtone="red">above threshold now</Tile>
        <Tile label="Watch" value={count('watch')} tone="orange">no agreed threshold yet</Tile>
        <Tile label="OK" value={count('ok')} tone="green" vtone="green">zero or below threshold</Tile>
        <Tile label="Firing all along" value={allAlong} tone="red">above the line in every one of the last 26 weeks</Tile>
      </Tiles>

      <BPanel
        title="All alerts"
        sub={
          <>
            {rows.length} of {ALERTS.length} · <Dot tone="red" small /> firing <Dot tone="orange" small /> watch <Dot tone="green" small /> ok · thresholds and owners are proposals for {COMPANY} to confirm
          </>
        }
      >
        <div className="filters">
          <Input width={30} prefix={<Icon name="search" />} placeholder="alert, owner, feature or f1…f9" value={q} onChange={(e) => setQ(e.currentTarget.value)} />
          <RadioButtonGroup<'all' | AlertState>
            size="sm"
            value={st}
            onChange={setSt}
            options={(['all', 'firing', 'watch', 'ok'] as const).map((s) => ({ value: s, label: s === 'all' ? `All ${ALERTS.length}` : `${s === 'ok' ? 'OK' : s[0]!.toUpperCase() + s.slice(1)} ${count(s)}` }))}
          />
          <RadioButtonGroup<'all' | Owner> size="sm" value={owner} onChange={setOwner} options={(['all', ...OWNERS] as const).map((o) => ({ value: o, label: o === 'all' ? 'All owners' : o }))} />
          <span className="s muted">Sort</span>
          <RadioButtonGroup<SortBy> size="sm" value={sort} onChange={setSort} options={[{ value: 'number', label: 'Number' }, { value: 'longest', label: 'Longest firing' }, { value: 'over', label: 'Furthest over' }]} />
        </div>
        <table className="bt">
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
                    <span className="s muted">{a.n} · {a.about}</span>
                  </td>
                  <td>{f ? <A to={featureHref(f.id)}>{f.name}</A> : '—'}</td>
                  <td className="nw"><A to={flowHref(a.flow)}>{a.flow} {fl.title}</A></td>
                  <td className="num">
                    <span className={a.state === 'firing' ? 'red' : 'green'}>{n0(a.now)}</span>
                    <span className="s muted">{a.window}</span>
                  </td>
                  <td>
                    {thresholdText(a)}
                    <span className="s muted">{overText(a)}</span>
                  </td>
                  <td>{a.owner}</td>
                  <td>
                    {since.text}
                    <span className="s muted">{since.sub}</span>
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
    </Page>
  );
}
