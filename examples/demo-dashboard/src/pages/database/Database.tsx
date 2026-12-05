import { useState } from 'react';
import { n0 } from '../../synthetic/core';
import { DB, INDEX_ADVICE, SIGS, SIG_SAMPLE, SIZE14, SPAN_KINDS, STATEMENTS, TABLES, tblTotal } from '../../synthetic/database';
import { A, exploreHref, href } from '../../router';
import { Badge, PageHeader, Panel, useClearance } from '../../ui';
import { BarChart, C, Seg, ShareBar, Stats, SubTabs, usePager } from '../../backend/ui';
import { Caller, DB_SUB, DB_TABS } from '../../backend/links';
import { bytes, date, ms, secs, share } from '../../backend/format';

export function Database() {
  const level = useClearance();
  const spanTotal = SPAN_KINDS.reduce((a, k) => a + k.time, 0);
  const spanCount = SPAN_KINDS.reduce((a, k) => a + k.spans, 0);
  const stTotal = STATEMENTS.reduce((a, s) => a + s.time, 0);
  const stCalls = STATEMENTS.reduce((a, s) => a + s.calls, 0);
  const connect = SPAN_KINDS[0]!;
  const select = SPAN_KINDS[1]!;
  const [tsort, setTsort] = useState<'total' | 'rows' | 'idx'>('total');
  const tables = [...TABLES].sort((a, b) => (tsort === 'rows' ? b.rows - a.rows : tsort === 'idx' ? b.idx - a.idx : tblTotal(b) - tblTotal(a)));
  const tpager = usePager(tables, 10);
  const dbTotal = TABLES.reduce((a, t) => a + tblTotal(t), 0);
  const sigs = [...SIGS].sort((a, b) => b.time - a.time).slice(0, 6);

  return (
    <div className="page">
      <PageHeader title="Database" sub={`Is ${DB.name} healthy, where does database time go, which queries and tables cost the most? ${DB_SUB}`} />
      <SubTabs tabs={DB_TABS} active="database" />

      <div className="bk-stack">
        <Panel title="Size, transactions, connections, replication lag, connection cost" sub="last 24 hours">
          <Stats
            stats={[
              { label: 'Database size', value: bytes(DB.size), lines: [`+${bytes(DB.growth)} since ${date(DB.since)}`] },
              { label: 'Transactions / s', value: DB.tps, lines: [`${n0(DB.commits)} commits, ${DB.rollbacks} rollbacks in the range`] },
              { label: 'Connections', value: `${DB.conns} / ${n0(DB.maxConns)}`, lines: [`peak ${DB.peakConns} in the range`] },
              { label: 'Replication lag, max', value: bytes(DB.lagMax), lines: ['1 replica, now 0 B'] },
              { label: 'Opening connections', value: `${DB.connectShare} %`, tone: 'red', lines: [`of DB time · ${n0(DB.connects)} db.connect, mean ${DB.connectMean} ms`] },
              { label: 'WAL archive', value: '41 s ago', tone: 'green', lines: ['0 failures in the range'] },
            ]}
          />
          <p className="foot">Receiver up (SELECT 1 answers). WAL archive from <code>pg_stat_archiver</code> on the primary.</p>
        </Panel>

        <Panel title="Where database time goes" sub="by span kind, as tendlo-api's traces record it, last 24 hours">
          <p style={{ margin: '0 0 6px', fontSize: 11 }}>
            {n0(Math.round(spanTotal))} s of database time in {n0(spanCount)} spans on api-1 and api-2. <span className="red">{share(connect.time, spanTotal, 0)}</span> of it is opening connections (db.connect, p50 74 ms, p95 221 ms, p99 254 ms), time no statement histogram sees.
          </p>
          <table className="t">
            <thead>
              <tr><th>Span kind</th><th className="num">Spans</th><th className="num">Time</th><th className="num">Mean</th><th className="num">Share</th><th /></tr>
            </thead>
            <tbody>
              {SPAN_KINDS.map((k) => (
                <tr key={k.kind}>
                  <td>
                    <span className="mono strong">{k.kind}</span>
                    {k.kind === 'db.connect' && <> <Badge tone="red">opening connections</Badge></>}
                    {k.note && <div className="muted" style={{ fontSize: 10 }}>{k.note}</div>}
                  </td>
                  <td className="num mono">{n0(k.spans)}</td>
                  <td className="num mono">{secs(k.time)}</td>
                  <td className="num mono">{ms((k.time * 1000) / k.spans)}</td>
                  <td className="num mono">{share(k.time, spanTotal)}</td>
                  <td><ShareBar pct={(k.time / spanTotal) * 100} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="foot">
            Opening connections costs more database time than every SELECT together ({secs(connect.time)} against {secs(select.time)}): {n0(connect.spans)} new connections in the range, one per {Math.round(spanCount / connect.spans)} spans. The pool closes quiet connections after 10 s and opens them again (advice on <A to="database/queries/helpers-by-id">Query helpers by id</A>). Example traces:{' '}
            <a href={href(exploreHref('tempo', '{span:name="db.connect" && resource.service.name="tendlo-api"}'))}>db.connect spans ↗</a>
          </p>
        </Panel>

        <div className="bk-grid2" style={{ marginBottom: 0 }}>
          <Panel title="Statements, p95" sub="the backend's statement histogram, last 24 hours">
            <table className="t">
              <thead>
                <tr><th>Statement</th><th className="num">Calls</th><th className="num">Time</th><th className="num">Mean</th><th className="num">p95 ≈</th><th className="num">Share</th></tr>
              </thead>
              <tbody>
                {STATEMENTS.map((s) => (
                  <tr key={s.op}>
                    <td className="mono strong">{s.op}</td>
                    <td className="num mono">{n0(s.calls)}</td>
                    <td className="num mono">{secs(s.time)}</td>
                    <td className="num mono">{ms((s.time * 1000) / s.calls)}</td>
                    <td className={`num mono ${s.p95 >= 1000 ? 'orange' : ''}`}>{ms(s.p95)}</td>
                    <td className="num mono">{share(s.time, stTotal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="foot">
              <code>db_client_operation_duration</code>, production, <code>db_namespace</code> {DB.name}, by operation: {n0(Math.round(stTotal))} s in {n0(stCalls)} statements. Statements only: it has no db.connect.
            </p>
          </Panel>
          <Panel title="Size, last 14 days" sub={`since ${date(SIZE14[0]!.t)}`}>
            <BarChart labels={SIZE14.map((p) => date(p.t).replace(/ \d{4}$/, ''))} height={200} stacks={[{ name: 'size', color: C.blue, values: SIZE14.map((p) => p.v) }]} fmt={(v) => bytes(v)} />
            <p className="foot">
              <code>postgresql_db_size</code>, daily. <a href={href(exploreHref('mimir', `postgresql_db_size{postgresql_database_name="${DB.name}"}`))}>Explore ↗</a>
            </p>
          </Panel>
        </div>

        <Panel title="Top queries by time" sub={level >= 2 ? `${SIG_SAMPLE.statements} statements in ${SIG_SAMPLE.traces} sampled traces` : 'sampled (c2)'} end={<A to="database/signatures">All query signatures →</A>}>
          {level < 2 ? (
            <p className="muted">SQL text needs c2 Telemetry: literals are removed, but table and column names stay.</p>
          ) : (
            <table className="t" style={{ tableLayout: 'fixed' }}>
              <thead>
                <tr><th style={{ width: '52%' }}>Signature</th><th className="num">Calls</th><th className="num">Time</th><th className="num">Mean</th><th className="num">Share</th><th>Issued most by</th></tr>
              </thead>
              <tbody>
                {sigs.map((s) => (
                  <tr key={s.id}>
                    <td className="ellip"><code className="sql" title={s.sql}>{s.sql}</code></td>
                    <td className="num mono">{s.calls}</td>
                    <td className="num mono">{ms(s.time)}</td>
                    <td className="num mono">{ms(s.time / s.calls)}</td>
                    <td className="num mono">{share(s.time, SIG_SAMPLE.time)}</td>
                    <td className="ellip"><Caller name={s.by[0]!.route} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel title="Tables: size" sub="now, largest first" end={<A to="database/flows">Tables by flow →</A>}>
          <div className="fbar">
            <Seg options={[{ label: 'Total size', value: 'total' }, { label: 'Rows', value: 'rows' }, { label: 'Indexes', value: 'idx' }]} value={tsort} onChange={(v) => { setTsort(v); tpager.reset(); }} />
            <span className="muted" style={{ fontSize: 10.5 }}>{TABLES.length} largest of 96 relations · {bytes(dbTotal)} of {bytes(DB.size)}</span>
          </div>
          <table className="t">
            <thead>
              <tr><th>Table</th><th className="num">Total</th><th className="num">Share</th><th>Flow</th><th className="num">Rows ≈</th><th className="num">Heap</th><th className="num">Indexes</th><th className="num">TOAST</th><th /></tr>
            </thead>
            <tbody>
              {tpager.shown.map((t) => (
                <tr key={t.name}>
                  <td className="mono strong">{t.name === 'helper_pay_mv' ? <A to="database/tables/helper_pay_mv">{t.name}</A> : t.name}</td>
                  <td className="num mono">{bytes(tblTotal(t))}</td>
                  <td className="num mono">{share(tblTotal(t), DB.size)}</td>
                  <td className="muted">{t.flows.join(' ')}</td>
                  <td className="num mono">{n0(t.rows)}</td>
                  <td className="num mono">{bytes(t.heap)}</td>
                  <td className="num mono">{bytes(t.idx)}</td>
                  <td className="num mono">{t.toast ? bytes(t.toast) : '–'}</td>
                  <td><ShareBar pct={(tblTotal(t) / tblTotal(tables[0]!)) * 100} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          {tpager.pager}
          <p className="foot">The replica's catalog: <code>pg_total_relation_size</code>, <code>reltuples</code>. Row counts are the planner's estimate.</p>
        </Panel>

        <Panel title="Index advice" sub="now, from the catalog">
          <div className="bk-grid3" style={{ marginBottom: 0 }}>
            <div>
              <h4 style={{ margin: '0 0 4px', fontSize: 11, fontWeight: 500 }}>Duplicate indexes: {INDEX_ADVICE.duplicates.length}</h4>
              <table className="t">
                <thead><tr><th>Table</th><th>Indexes on the same columns</th><th className="num">Together</th></tr></thead>
                <tbody>
                  {INDEX_ADVICE.duplicates.map((d) => (
                    <tr key={d.table}>
                      <td className="mono">{d.table}</td>
                      <td className="wrap mono" style={{ fontSize: 10 }}>{d.indexes.join(', ')}</td>
                      <td className="num mono">{bytes(d.size)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <h4 style={{ margin: '0 0 4px', fontSize: 11, fontWeight: 500 }}>Never analyzed: {INDEX_ADVICE.neverAnalyzed.length}</h4>
              <p style={{ fontSize: 11, margin: 0 }}>
                {INDEX_ADVICE.neverAnalyzed.map((t) => <code key={t} className="k" style={{ marginRight: 6 }}>{t}</code>)}
              </p>
              <p className="foot">The planner guesses their row counts until autovacuum or ANALYZE reads them.</p>
            </div>
            <div>
              <h4 style={{ margin: '0 0 4px', fontSize: 11, fontWeight: 500 }}>Largest indexes</h4>
              <table className="t">
                <thead><tr><th>Index</th><th className="num">Size</th><th className="num">Of heap</th></tr></thead>
                <tbody>
                  {INDEX_ADVICE.largest.map((x) => (
                    <tr key={x.name}>
                      <td className="ellip mono" style={{ maxWidth: 180, fontSize: 10 }} title={`${x.name} on ${x.table} · ${x.kind}`}>{x.name}</td>
                      <td className="num mono">{bytes(x.size)}</td>
                      <td className="num mono">{Math.round(x.of * 100)} %</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </Panel>
      </div>
    </div>
  );
}
