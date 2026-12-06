import { useState } from 'react';
import { Pagination } from '@grafana/ui';
import { COMPANY, DAY, NOW, day, dayHm, n0 } from '../../model/core';
import { ALERTS, alertOf, overText, sinceOf, thresholdText, type Alert, type Cell } from '../../model/alerts';
import { ROUTES, featureOf } from '../../model/features';
import { flowOf } from '../../model/flows';
import { A } from '../../router';
import { useClearance } from '../../ui';
import { BPanel, NotFound, Page, RoutesTable, StateBadge, Tile, Tiles, WeekBars, alertHref, featureHref, flowHref, helperHref } from './parts';

const PAGE = 25;
const cell = (c: Cell) => (typeof c === 'string' ? c : <A to={helperHref(c.helper)}>helper {c.helper}</A>);

export function AlertPage({ n }: { n: string }) {
  const a = alertOf(n);
  const level = useClearance();
  const [page, setPage] = useState(1);
  if (!a) return <NotFound title="Business alerts" what={`No business alert ${n}.`} back="All business alerts" backTo="business-alerts" />;
  const f = featureOf(a.feature);
  const fl = flowOf(a.flow)!;
  const next = ALERTS.find((x) => x.n === a.n + 1) ?? ALERTS[0]!;
  const since = sinceOf(a);
  const above = a.history.filter((v) => v > a.threshold).length;
  const max = Math.max(...a.history);
  const maxAt = NOW - (25 - a.history.indexOf(max)) * 7 * DAY;
  const routes = ROUTES.filter((r) => a.routes.includes(r.key));
  const tone = a.state === 'firing' ? 'red' : 'green';
  const rows = a.affected.rows;
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const p = Math.min(page, pages);

  return (
    <Page title={a.name} sub={a.about}>
      <div className="strip" style={{ alignItems: 'center', marginTop: -12 }}>
        <span className="s muted" style={{ textTransform: 'uppercase' }}>Business alert {a.n} · {a.flow} {fl.title}</span>
        <StateBadge s={a.state} />
        <span className="nav"><A to={alertHref(next.n)}>{next.name} →</A></span>
      </div>

      <Tiles kind="top">
        <Tile label="Now" value={n0(a.now)} tone={tone} vtone={tone}>
          {a.extra && <div>{a.extra}</div>}
          {a.unit} · {a.window}
        </Tile>
        <Tile label="Threshold" value={thresholdText(a)}>
          {a.state === 'firing' ? `${overText(a)} (over a threshold of ${n0(a.threshold)})` : `under the threshold of ${n0(a.threshold)}`}
          <div>proposal; {COMPANY} decides</div>
        </Tile>
        <Tile label="Owner" value={a.owner} tone="grey">gets the Slack alert through the business-alert gauge</Tile>
        <Tile label={a.state === 'firing' ? 'Firing since' : 'State'} value={since.text} tone={tone}>{since.sub}</Tile>
      </Tiles>

      <BPanel title="Why it fires" sub="the rule, in words, against its history">
        <ul style={{ margin: 0, paddingLeft: 20, lineHeight: '26px' }}>
          <li>{n0(a.now)} {a.unit} now: {a.about.charAt(0).toLowerCase() + a.about.slice(1)}. Window: {a.window}.</li>
          <li>{a.threshold === 0 ? `Fires on the first one: the threshold is 0 ${a.unit}.` : `Fires above ${n0(a.threshold)} ${a.unit}.`}</li>
          <li>{a.state === 'firing' ? `Today that is ${overText(a)} (over a threshold of ${n0(a.threshold)}).` : 'Today it is under the threshold.'}</li>
          <li>Of the last 26 weeks, it was above the threshold in {above}; the highest was {n0(max)} {a.unit} in the week to {day(maxAt)}.</li>
        </ul>
      </BPanel>

      <BPanel title="Trend, last 26 weeks" sub="the rule re-run as of each week, from the rows' own timestamps" end={<span className="s muted">read {dayHm(NOW)}</span>}>
        <WeekChart a={a} />
      </BPanel>

      <BPanel title="Who is affected" sub="counts at c1 · rows by id at c2 · names at c3">
        <div style={{ marginBottom: 8 }}>{n0(a.now)} {a.unit}{a.extra ? ` · ${a.extra}` : ''}</div>
        {a.now === 0 ? (
          <div className="empty">Nobody: the rule counts zero right now.</div>
        ) : level < 2 ? (
          <div className="locked">The rows need c2 Telemetry. Switch clearance in the header to see them.</div>
        ) : (
          <>
            <div className="s muted" style={{ marginBottom: 8 }}>
              {a.now > rows.length ? `The first ${rows.length} of ${n0(a.now)}, oldest first.` : `All ${n0(a.now)}, oldest first.`} A helper links to their People page (sessions, traces, errors). Clients are plain ids: they do not use an app.
            </div>
            <table className="bt">
              <thead>
                <tr>{a.affected.cols.map((c) => <th key={c}>{c}</th>)}</tr>
              </thead>
              <tbody>
                {rows.slice((p - 1) * PAGE, p * PAGE).map((row, i) => (
                  <tr key={i}>{row.map((c, k) => <td key={k}>{cell(c)}</td>)}</tr>
                ))}
              </tbody>
            </table>
            {pages > 1 && (
              <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 12, marginTop: 8 }}>
                <span className="s muted">{(p - 1) * PAGE + 1}–{Math.min(rows.length, p * PAGE)} of {rows.length}</span>
                <Pagination currentPage={p} numberOfPages={pages} onNavigate={setPage} hideWhenSinglePage />
              </div>
            )}
          </>
        )}
        <div className="note">Names and contact details: {level >= 3 ? 'open a helper for their People page.' : 'need c3 Identity.'}</div>
      </BPanel>

      <BPanel title="Rule">
        <table className="bt tc mid">
          <tbody>
            <tr><td className="muted" style={{ width: 140 }}>Missing outcome</td><td>{a.about}</td></tr>
            <tr><td className="muted">Counted by</td><td>SQL on the production database read-only replica, on page load (cached 5 minutes), and hourly into the gauge <code>tendlo_business_alert{'{'}rule="{a.n}"{'}'}</code> in Mimir.</td></tr>
            <tr><td className="muted">Window</td><td>{a.window}</td></tr>
            <tr><td className="muted">Threshold</td><td>{thresholdText(a)} · {a.threshold === 0 ? `Fires on the first one: the threshold is 0 ${a.unit}.` : `Fires above ${n0(a.threshold)} ${a.unit}.`}</td></tr>
            <tr><td className="muted">Channel</td><td>This page, and Slack #ops-alerts through the gauge's Grafana alert rule.</td></tr>
            <tr><td className="muted">Owner</td><td>{a.owner} (proposal)</td></tr>
            <tr><td className="muted">Feature</td><td>{f ? <A to={featureHref(f.id)}>{f.name}</A> : '—'}</td></tr>
            <tr><td className="muted">Flow</td><td><A to={flowHref(a.flow)}>{a.flow} {fl.title}</A></td></tr>
            <tr>
              <td className="muted">Query</td>
              <td>
                <details>
                  <summary style={{ cursor: 'pointer', color: '#6e9fff' }}>SQL</summary>
                  <pre className="sql">select count(*) from {a.sql}</pre>
                </details>
              </td>
            </tr>
          </tbody>
        </table>
      </BPanel>

      {routes.length > 0 && (
        <BPanel title="Backend routes" sub="the routes that make or fix this outcome · last 24 hours · open a row for its traces">
          <RoutesTable routes={routes} />
        </BPanel>
      )}

      <div className="foot">
        <A to="business-alerts">← All business alerts</A> · <A to={flowHref(a.flow)}>{a.flow} {fl.title}</A>
        {f && <> · <A to={featureHref(f.id)}>{f.name}</A></>} · Business numbers keep the rule's own window; the time range drives only the routes. Times are Europe/Berlin.
      </div>
    </Page>
  );
}

function WeekChart({ a }: { a: Alert }) {
  const max = Math.max(a.threshold, ...a.history);
  const yr = (ms: number) => new Date(ms).getFullYear();
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '40px 1fr', gap: 8 }}>
      <div className="s muted" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', textAlign: 'right', height: 160 }}>
        <span>{n0(max)}</span>
        <span>0</span>
      </div>
      <div>
        <WeekBars values={a.history} threshold={a.threshold} />
        <div className="s muted" style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
          <span>{day(NOW - 25 * 7 * DAY)} {yr(NOW - 25 * 7 * DAY)}</span>
          <span>- - - threshold {n0(a.threshold)}</span>
          <span>{day(NOW)} {yr(NOW)} (now)</span>
        </div>
      </div>
    </div>
  );
}
