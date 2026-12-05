import { n0 } from '../../synthetic/core';
import { PAY_MV, PAY_VIEWS, TABLES, tblTotal } from '../../synthetic/database';
import { A, exploreHref, href } from '../../router';
import { PageHeader, Panel, useClearance } from '../../ui';
import { BarChart, C, ShareBar, Stats, SubTabs } from '../../backend/ui';
import { Caller, DB_TABS } from '../../backend/links';
import { bytes, date, ms, secs, share } from '../../backend/format';

export function PayView() {
  const level = useClearance();
  const mv = TABLES.find((t) => t.name === 'helper_pay_mv')!;
  const all = PAY_VIEWS.reduce((a, v) => a + v.refreshes * v.mean, 0);
  const me = PAY_VIEWS[0]!;
  const callTotal = PAY_MV.callers.reduce((a, c) => a + c.traces, 0);
  return (
    <div className="page">
      <PageHeader title="Table helper_pay_mv" sub="The materialized view behind helper payroll (F4), refreshed CONCURRENTLY every 15 minutes by the job refresh-pay-views. What does refreshing it cost, and who writes and reads it?" />
      <SubTabs tabs={DB_TABS} active="database/tables/helper_pay_mv" />
      <div className="bk-stack">
        <Panel title="Refreshes, refresh time, DB time, size, rows" sub="last 24 hours">
          <Stats
            stats={[
              { label: 'Refreshes', value: me.refreshes, lines: ['96 a day (the */15 job: 96)'] },
              { label: 'Refresh time, mean', value: ms(me.mean), lines: ['this view alone'] },
              { label: 'DB time', value: secs((me.refreshes * me.mean) / 1000), lines: [`${share(me.refreshes * me.mean, all, 0)} of all view refresh time`] },
              { label: 'Size', value: bytes(tblTotal(mv)), lines: [`${bytes(mv.heap)} heap, ${PAY_MV.indexes.length} indexes`] },
              { label: 'Rows ≈', value: n0(mv.rows), lines: ['planner estimate (reltuples)'] },
              { label: 'Dead tuples', value: '2.1 %', lines: ['autovacuum 38 min ago'] },
            ]}
          />
        </Panel>

        <Panel title="All three views the job refreshes" sub="last 24 hours">
          <table className="t">
            <thead>
              <tr><th>View</th><th className="num">Refreshes</th><th className="num">Mean</th><th className="num">Time</th><th className="num">Share</th><th /><th className="num">Size</th><th className="num">Rows ≈</th></tr>
            </thead>
            <tbody>
              {PAY_VIEWS.map((v) => (
                <tr key={v.name}>
                  <td className="mono strong">{v.name}</td>
                  <td className="num mono">{v.refreshes}</td>
                  <td className="num mono">{ms(v.mean)}</td>
                  <td className="num mono">{secs((v.refreshes * v.mean) / 1000)}</td>
                  <td className="num mono">{share(v.refreshes * v.mean, all)}</td>
                  <td><ShareBar pct={(v.mean / me.mean) * 100} /></td>
                  <td className="num mono">{bytes(v.size)}</td>
                  <td className="num mono">{n0(v.rows)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="foot">REFRESH spans of tendlo-api in production (TraceQL metrics, by the statement's view name). The job: <A to="jobs">refresh-pay-views in Jobs →</A></p>
        </Panel>

        <div className="bk-grid2" style={{ marginBottom: 0 }}>
          <Panel title="Refresh duration, 14 days" sub="mean per day, all three views">
            <BarChart labels={PAY_MV.refresh14.map((p) => date(p.t).replace(/ \d{4}$/, ''))} height={180} stacks={[{ name: 'mean refresh', color: C.orange, values: PAY_MV.refresh14.map((p) => p.v) }]} fmt={(v) => ms(v)} />
            <p className="foot">Slowly growing with the months the view holds: it keeps every month since the start. <a href={href(exploreHref('mimir', 'histogram_quantile(0.95, sum by (le) (rate(db_client_operation_duration_bucket{db_operation_name="REFRESH"}[1d])))'))}>Explore ↗</a></p>
          </Panel>
          <Panel title="Who writes and reads it" sub="last 24 hours">
            <table className="t">
              <thead>
                <tr><th>Root span (endpoint or job)</th><th className="num">Traces</th><th className="num">Share</th><th>Typical / slowest</th></tr>
              </thead>
              <tbody>
                {PAY_MV.callers.map((c) => (
                  <tr key={c.route}>
                    <td><Caller name={c.route} /></td>
                    <td className="num mono">{c.traces}</td>
                    <td className="num mono">{share(c.traces, callTotal)}</td>
                    <td className="mono"><a href={href(exploreHref('tempo', `{trace:rootName="${c.route}" && span.db.collection.name="helper_pay_mv"}`))}>{ms(c.typical)} / {ms(c.slowest)} →</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        </div>

        <div className="bk-grid2" style={{ marginBottom: 0 }}>
          <Panel title="Indexes" sub="now, from the replica's catalog">
            <table className="t">
              <thead><tr><th>Index</th><th className="num">Size</th><th className="num">Of the view</th><th>Definition</th></tr></thead>
              <tbody>
                {PAY_MV.indexes.map((x) => (
                  <tr key={x.name}>
                    <td className="mono">{x.name}</td>
                    <td className="num mono">{bytes(x.size)}</td>
                    <td className="num mono">{share(x.size, tblTotal(mv))}</td>
                    <td className="mono" style={{ fontSize: 10 }}>{x.def}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="foot">Every CONCURRENTLY refresh maintains all {PAY_MV.indexes.length}; the unique one is required for CONCURRENTLY. idx_scan on the primary: <code>helper_pay_mv_status_idx</code> 0 scans in 30 days.</p>
          </Panel>
          <Panel title="Columns" sub="names, types, null share, distinct values (planner statistics)">
            <table className="t">
              <thead><tr><th>Column</th><th>Type</th><th className="num">Null</th><th className="num">Distinct ≈</th><th className="num">Avg width</th></tr></thead>
              <tbody>
                {PAY_MV.columns.map(([c, t, nl, d, w]) => (
                  <tr key={c}>
                    <td className="mono">{c}</td>
                    <td className="mono muted">{t}</td>
                    <td className="num mono">{nl}</td>
                    <td className="num mono">{d}</td>
                    <td className="num mono">{w}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        </div>

        <Panel title="Definition" sub={`${n0(PAY_MV.def.length)} characters, from pg_get_viewdef`}>
          {level >= 2 ? <pre className="sqlbox">{PAY_MV.def}</pre> : <p className="muted">The definition needs c2 Telemetry.</p>}
        </Panel>

        <Panel title="Advice" sub="proposals from the last review">
          <ol className="steps">
            <li>Refresh only the open months: closed months never change after payroll export. A partitioned table per month, or a plain table the export writes, takes the refresh from about 3 s to well under 1 s.</li>
            <li>Drop <code className="k">helper_pay_mv_status_idx</code>: no scan in 30 days, and every refresh maintains it.</li>
            <li>Run the job every 15 minutes only in the last 3 days of the month; hourly is enough the rest of the time.</li>
          </ol>
        </Panel>
      </div>
    </div>
  );
}
