import type { ReactNode } from 'react';
import { COMPANY, DAY, NOW, day, dayHm, n0, rng } from '../../synthetic/core';
import { ALERTS, alertOf, overText, sinceOf, thresholdText, type Alert } from '../../synthetic/alerts';
import { ROUTES, featureOf } from '../../synthetic/features';
import { flowOf } from '../../synthetic/flows';
import { A } from '../../router';
import { PageHeader, useClearance, usePager } from '../../ui';
import { BPanel, RoutesTable, Stat, StateBadge, Stats, WeekBars, alertHref, featureHref, flowHref, helperHref } from './parts';

const MONTH_FMT = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' });
const lastMonthLabel = () => {
  const d = new Date(NOW);
  return MONTH_FMT.format(new Date(d.getFullYear(), d.getMonth() - 1, 15));
};

/** The rows behind the count: generated from the rule, the same on every load. */
function affected(a: Alert): { cols: string[]; rows: ReactNode[][] } {
  const r = rng(7000 + a.n);
  const n = Math.min(a.now, 400);
  const helper = () => {
    const id = r.int(3000, 24999);
    return <A to={helperHref(id)}>helper {id}</A>;
  };
  const client = () => `client ${r.int(1000, 19999)}`;
  const t = (from: number, to: number) => NOW - r.int(from, to) * 60_000;
  const lm = lastMonthLabel();
  const make = (cols: string[], row: (i: number) => ReactNode[]) => ({ cols, rows: Array.from({ length: n }, (_, i) => row(i)) });
  switch (a.kind) {
    case 'visit':
      return make(['Visit', 'Helper', 'Client', 'Start', 'End'], (i) => {
        const d = new Date(a.n === 6 ? NOW - (105 - (i / n) * 90) * DAY : t(60 * 24, 60 * 24 * 7));
        const s = new Date(d.getFullYear(), d.getMonth(), d.getDate(), r.int(8, 17), r.pick([0, 15, 30, 45])).getTime();
        const h = r.int(1, 4);
        return [String(410_000 + i * 97 + r.int(0, 90)), helper(), client(), dayHm(s), dayHm(s + h * 3_600_000)];
      });
    case 'month':
      return make(['Helper', 'Client', 'Month', 'Status', 'Visits'], () => [helper(), client(), lm, a.n === 9 ? 'EXPORTED' : a.n === 21 ? 'BILLED' : 'UNCONFIRMED', String(r.int(1, 14))]);
    case 'client':
      return make(['Client', 'Helper', 'Month', 'Detail'], () => [client(), helper(), a.window === 'this month' ? MONTH_FMT.format(NOW) : lm, a.n === 14 ? `${r.int(21, 40)} h signed of ${r.int(12, 20)} h budget` : a.n === 8 ? 'no budget row' : `${r.int(2, 18)} visits, no invoice`]);
    case 'helper':
      return make(['Helper', 'Detail', 'Since'], () => [helper(), a.n === 5 ? 'payroll documents to-do open' : a.n === 10 ? 'contract expired' : a.n === 15 ? '2 exported pay rows' : a.n === 17 ? 'tax id unchecked' : 'email bounced', day(t(60 * 24 * 8, 60 * 24 * 60))]);
    case 'invoice':
      return make(['Invoice', 'Client', 'Amount', 'Date'], () => [`TL-${r.int(240000, 259999)}`, client(), `€${n0(r.int(80, 900))}.00`, day(t(60 * 24, 60 * 24 * 30))]);
    case 'request':
      return make(['Request', 'Client', 'Area', 'Waiting'], () => [`R-${r.int(60000, 79999)}`, client(), `${r.pick(['10', '12', '13', '20', '22', '40', '50', '60', '80'])}xxx`, `${r.int(11, 34)} days`]);
    case 'letter':
      return make(['Letter', 'Client', 'Sent', 'Status'], () => [`L-${r.int(900000, 999999)}`, client(), day(t(60 * 24 * 3, 60 * 24 * 7)), 'RETURNED']);
  }
}

export function AlertPage({ n }: { n: string }) {
  const a = alertOf(n);
  const level = useClearance();
  const rows = a ? affected(a) : { cols: [], rows: [] };
  const pager = usePager(rows.rows, 25);
  if (!a) {
    return (
      <div className="page">
        <PageHeader title="Business alerts" time={false} />
        <BPanel title="Not found">
          <p>No business alert {n}.</p>
          <A to="business-alerts">← All business alerts</A>
        </BPanel>
      </div>
    );
  }
  const f = featureOf(a.feature);
  const fl = flowOf(a.flow)!;
  const next = ALERTS.find((x) => x.n === a.n + 1) ?? ALERTS[0]!;
  const since = sinceOf(a);
  const above = a.history.filter((v) => v > a.threshold).length;
  const max = Math.max(...a.history);
  const maxAt = NOW - (25 - a.history.indexOf(max)) * 7 * DAY;
  const routes = ROUTES.filter((r) => a.routes.includes(r.key));
  const tone = a.state === 'firing' ? 'red' : 'green';

  return (
    <div className="page">
      <PageHeader title={a.name} sub={a.about} />
      <div className="strip" style={{ alignItems: 'center', marginTop: -4 }}>
        <span className="eyebrow">
          Business alert {a.n} · {a.flow} {fl.title}
        </span>
        <StateBadge s={a.state} />
        <span className="nav"><A to={alertHref(next.n)}>{next.name} →</A></span>
      </div>

      <Stats>
        <Stat label="Now" value={n0(a.now)} tone={tone} vtone={tone}>
          {a.extra && <div>{a.extra}</div>}
          {a.unit} · {a.window}
        </Stat>
        <Stat label="Threshold" value={thresholdText(a)} tone="blue">
          {a.state === 'firing' ? `${overText(a)} (over a threshold of ${n0(a.threshold)})` : `under the threshold of ${n0(a.threshold)}`}
          <div>proposal; {COMPANY} decides</div>
        </Stat>
        <Stat label="Owner" value={a.owner}>gets the Slack alert through the business-alert gauge</Stat>
        <Stat label={a.state === 'firing' ? 'Firing since' : 'State'} value={since.text} tone={tone}>{since.sub}</Stat>
      </Stats>

      <BPanel title="Why it fires" sub="the rule, in words, against its history">
        <ul style={{ margin: '2px 0', paddingLeft: 18, lineHeight: 1.8, fontSize: 11.5 }}>
          <li><b className="strong">{n0(a.now)} {a.unit}</b> now: {a.about.charAt(0).toLowerCase() + a.about.slice(1)}. Window: {a.window}.</li>
          <li>{a.threshold === 0 ? `Fires on the first one: the threshold is 0 ${a.unit}.` : `Fires above ${n0(a.threshold)} ${a.unit}.`}</li>
          <li>{a.state === 'firing' ? `Today that is ${overText(a)}.` : 'Today it is under the threshold.'}</li>
          <li>Of the last 26 weeks, it was above the threshold in {above}; the highest was {n0(max)} {a.unit} in the week to {day(maxAt)}.</li>
        </ul>
      </BPanel>

      <BPanel title="Trend, last 26 weeks" sub="the rule re-run as of each week, from the rows' own timestamps" end={`read ${dayHm(NOW)}`}>
        <WeekChart a={a} />
      </BPanel>

      <BPanel title="Who is affected" sub="counts at c1 · rows by id at c2 · names at c3">
        <div className="strong" style={{ fontSize: 13, margin: '0 0 4px' }}>
          {n0(a.now)} {a.unit}{a.extra ? ` · ${a.extra}` : ''}
        </div>
        {a.now === 0 ? (
          <div className="empty">Nobody: the rule counts zero right now.</div>
        ) : level < 2 ? (
          <div className="locked">The rows need c2 Telemetry. Switch clearance in the header to see them.</div>
        ) : (
          <>
            <div className="muted" style={{ fontSize: 10.5, marginBottom: 6 }}>
              {a.now > rows.rows.length ? `The first ${rows.rows.length} of ${n0(a.now)}, oldest first.` : `All ${n0(a.now)}, oldest first.`} A helper opens their People page (sessions, traces, errors). Clients are plain ids: they do not use an app.
            </div>
            <table className="t">
              <thead>
                <tr>{rows.cols.map((c) => <th key={c}>{c}</th>)}</tr>
              </thead>
              <tbody>
                {pager.shown.map((row, i) => (
                  <tr key={i}>{row.map((c, k) => <td key={k}>{c}</td>)}</tr>
                ))}
              </tbody>
            </table>
            {pager.pager}
          </>
        )}
        <div className="muted" style={{ fontSize: 10.5, marginTop: 6 }}>
          Names and contact details: {level >= 3 ? 'open a helper for their People page.' : 'need c3 Identity.'}
        </div>
      </BPanel>

      <BPanel title="Rule">
        <div className="kv">
          <span className="k">Missing outcome</span><span>{a.about}</span>
          <span className="k">Counted by</span><span>SQL on the production database read-only replica, on page load (cached 5 minutes), and hourly into the gauge <code>tendlo_business_alert{'{'}rule="{a.n}"{'}'}</code> in Mimir.</span>
          <span className="k">Window</span><span>{a.window}</span>
          <span className="k">Threshold</span><span>{thresholdText(a)}</span>
          <span className="k">Channel</span><span>This page, and Slack #ops-alerts through the gauge's Grafana alert rule.</span>
          <span className="k">Owner</span><span>{a.owner} (proposal)</span>
          <span className="k">Feature</span><span>{f ? <A to={featureHref(f.id)}>{f.name}</A> : '—'}</span>
          <span className="k">Flow</span><span><A to={flowHref(a.flow)}>{a.flow} {fl.title}</A></span>
        </div>
        <div className="muted" style={{ fontSize: 10.5, marginTop: 10 }}>Query</div>
        <pre className="sql">select count(*) from {a.sql}</pre>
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
    </div>
  );
}

function WeekChart({ a }: { a: Alert }) {
  const max = Math.max(a.threshold, ...a.history);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '34px 1fr', gap: 6 }}>
      <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', fontSize: 9.5, color: 'var(--text-muted)', textAlign: 'right', height: 150 }}>
        <span>{n0(max)}</span>
        <span>0</span>
      </div>
      <div>
        <WeekBars values={a.history} threshold={a.threshold} />
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: 'var(--text-muted)', marginTop: 2 }}>
          <span>{day(NOW - 25 * 7 * DAY)} {new Date(NOW - 25 * 7 * DAY).getFullYear()}</span>
          <span>- - - - threshold {n0(a.threshold)}</span>
          <span>{day(NOW)} {new Date(NOW).getFullYear()} (now)</span>
        </div>
      </div>
    </div>
  );
}

