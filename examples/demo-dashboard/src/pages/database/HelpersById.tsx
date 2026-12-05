import { DAY, NOW, n0 } from '../../synthetic/core';
import { DB, HELPERS_BY_ID as H, SIGS } from '../../synthetic/database';
import { A, exploreHref, href } from '../../router';
import { PageHeader, Panel } from '../../ui';
import { BarChart, C, Stats, SubTabs, usePager } from '../../backend/ui';
import { Caller, DB_TABS } from '../../backend/links';
import { ms, secs, weekday } from '../../backend/format';

export function HelpersById() {
  const sig = SIGS.find((s) => s.id === 'helpers-by-id')!;
  const traces = H.callers.reduce((a, c) => a + c.traces, 0);
  const pager = usePager(H.callers, 10);
  const days = H.perDay.map((_, i) => weekday(NOW - (6 - i) * DAY));
  return (
    <div className="page">
      <PageHeader title="Query helpers by id" sub="The most-called query: SELECT of the full helpers row by id, which the auth middleware runs before every helper route. Who issues it, and what does it cost?" />
      <SubTabs tabs={DB_TABS} active="database/queries/helpers-by-id" />
      <div className="bk-stack">
        <Panel title="Calls, time, app-side latency, share of query time" sub="last 24 hours">
          <Stats
            stats={[
              { label: 'Calls', value: n0(H.calls), lines: [`${n0(Math.round(H.calls / 24))} an hour`] },
              { label: 'App-side time', value: secs(H.appTime), lines: [`mean ${ms((H.appTime * 1000) / H.calls)}`] },
              { label: 'Latency', value: ms(H.p95), lines: [`p95 · p50 ${ms(H.p50)} · p99 ${ms(H.p99)}`] },
              { label: 'Share of query time', value: `${H.shareOfQueryTime} %`, tone: 'orange', lines: ['of every db query span’s time'] },
              { label: 'Columns read', value: H.columns, lines: ['every column of helpers, for an auth check that needs three'] },
            ]}
          />
          <p className="foot">
            TraceQL metrics over the db spans whose <code>db.query.summary</code> is this signature, every span, not a sample. App-side: the time tendlo-api waits, pooler and network included. Server-side time from <code>pg_stat_statements</code>: mean 0.08 ms, 1 shared block hit per call.
          </p>
        </Panel>

        <div className="bk-grid2" style={{ marginBottom: 0 }}>
          <Panel title="Calls and time per day" sub="the last 7 days, Berlin">
            <BarChart labels={days} height={180} stacks={[{ name: 'calls', color: C.blue, values: H.perDay }]} fmt={(v) => n0(Math.round(v))} />
          </Panel>
          <Panel title="Signature" sub="from the code: column names, no values">
            <pre className="sqlbox">{sig.sql}</pre>
            <p className="foot">
              Issued by <code>auth/requireHelper.ts</code> → <code>HelperRepo.byId</code> on every <code>/v2/helpers/*</code>, <code>/v2/visits/*</code> and <code>/v2/notifications/*</code> route; the model has no column list. All signatures: <A to="database/signatures">Query signatures →</A>
            </p>
          </Panel>
        </div>

        <Panel title="Who issues it" sub={`${n0(traces)} traces, last 24 hours`}>
          <table className="t">
            <thead>
              <tr><th>Root span (endpoint or job)</th><th className="num">Traces</th><th className="num">Share</th><th>Trace typical / slowest</th></tr>
            </thead>
            <tbody>
              {pager.shown.map((c) => (
                <tr key={c.route}>
                  <td><Caller name={c.route} /></td>
                  <td className="num mono">{c.traces}</td>
                  <td className="num mono">{((c.traces / traces) * 100).toFixed(1)} %</td>
                  <td className="mono">
                    <a href={href(exploreHref('tempo', `{trace:rootName="${c.route}" && span.db.query.summary="SELECT helpers"}`))}>{ms(c.typical)} / {ms(c.slowest)} →</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {pager.pager}
          <p className="foot">Production traces in Tempo that ran this query, grouped by root span. Calls per day per caller come from span metrics (<code>traces_spanmetrics_calls_total</code>).</p>
        </Panel>

        <Panel title="Plan notes and fixes" sub="advice, from the last review">
          <ol className="steps">
            <li>Plan: index scan on <code className="k">helpers_pkey</code> (1 row). The cost is the round trip through the pooler, pool waits, and 26 columns on the wire.</li>
            <li>Fix 1: the auth check reads only <code className="k">id, status, rate_level</code>.</li>
            <li>Fix 2: cache the auth row for 30 s per helper.</li>
            <li>Fix 3: <code className="k">DB_POOL_MIN=4</code> and <code className="k">DB_POOL_IDLE_MS=60000</code>, so fewer new connections precede it ({n0(DB.connects)} db.connect at a mean of {DB.connectMean} ms in the range, <A to="database">Database overview</A>).</li>
          </ol>
        </Panel>
      </div>
    </div>
  );
}
