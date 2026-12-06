import { useState } from 'react';
import { n0 } from '../../synthetic/core';
import { DB, SIGS, SIG_SAMPLE, type Sig } from '../../synthetic/database';
import { findEndpoint, reqs24 } from '../../synthetic/endpoints';
import { A, exploreHref, href } from '../../router';
import { Badge, PageHeader, Panel, useClearance } from '../../ui';
import { Seg, ShareBar, Stats, SubTabs, usePager } from '../../backend/ui';
import { Caller, DB_TABS } from '../../backend/links';
import { ms, share } from '../../backend/format';

export function Signatures() {
  const level = useClearance();
  const [op, setOp] = useState('All');
  const [table, setTable] = useState('');
  const [open, setOpen] = useState<string>('helpers-by-id');
  const ops = ['All', ...Array.from(new Set(SIGS.map((s) => s.op)))];
  const sorted = [...SIGS].sort((a, b) => b.time - a.time);
  const rows = sorted.filter((s) => (op === 'All' || s.op === op) && (!table || s.tables.some((t) => t.includes(table))));
  const pager = usePager(rows, 15);
  const shownTime = rows.reduce((a, s) => a + s.time, 0);
  const top = sorted[0]!;
  const sel = SIGS.find((s) => s.id === open);

  return (
    <div className="page bk dash">
      <PageHeader title="Query signatures" sub="Which SQL costs the database most, and which route do I fix? tendlo-api's statements, literals removed and grouped by shape, ranked by time, from a sample of production traces." />
      <SubTabs tabs={DB_TABS} active="database/signatures" />
      {level < 2 ? (
        <div className="infobox"><b>Query signatures open at clearance c2</b>Statements carry table and column names; switch clearance to c2 or higher.</div>
      ) : (
        <div className="bk-stack">
          <Panel title="Sampled statement time, signatures, top signature, connection cost" sub="last 24 hours">
            <Stats
              stats={[
                { label: 'Statements sampled', value: SIG_SAMPLE.statements, lines: [`in ${SIG_SAMPLE.traces} traces · ${ms(SIG_SAMPLE.time)}`] },
                { label: 'Signatures', value: SIGS.length, lines: ['distinct shapes, literals removed'] },
                { label: 'Top signature', value: share(top.time, SIG_SAMPLE.time, 0), lines: [`${top.op} · ${top.tables.join(', ') || '–'}`] },
                { label: 'db.connect, all of the range', value: `${DB.connectShare} %`, tone: 'red', lines: ['of database time (TraceQL metrics, not sampled)'] },
              ]}
            />
            <p className="foot">
              A sample: Tempo's first {SIG_SAMPLE.traces} production traces with a db span in the range, up to 50 statements each. Shares are of the sample, not of every call; the calls and time of one statement over the whole range are on its own page (<A to="database/queries/helpers-by-id">helpers by id</A>).
            </p>
          </Panel>

          <Panel title="Signatures" sub={`ranked by sampled time · ${rows.length} shown`}>
            <div className="fbar">
              <Seg options={ops.map((o) => ({ label: `${o} ${o === 'All' ? SIGS.length : SIGS.filter((s) => s.op === o).length}`, value: o }))} value={op} onChange={(v) => { setOp(v); pager.reset(); }} />
              <input className="inp" style={{ width: 150 }} placeholder="Filter by table" value={table} onChange={(e) => { setTable(e.target.value); pager.reset(); }} />
              <span className="muted" style={{ fontSize: 10.5 }}>{share(shownTime, SIG_SAMPLE.time, 0)} of the sampled time in the {rows.length} shown</span>
            </div>
            <table className="t" style={{ tableLayout: 'fixed' }}>
              <thead>
                <tr>
                  <th style={{ width: 16 }} />
                  <th style={{ width: '38%' }}>Signature</th>
                  <th>Tables</th>
                  <th className="num" style={{ width: 50 }}>Calls</th>
                  <th className="num" style={{ width: 64 }}>Time</th>
                  <th className="num" style={{ width: 54 }}>Mean</th>
                  <th className="num" style={{ width: 54 }}>Max</th>
                  <th className="num" style={{ width: 50 }}>Share</th>
                  <th style={{ width: 70 }} />
                  <th>Issued by</th>
                </tr>
              </thead>
              <tbody>
                {pager.shown.map((s) => (
                  <tr key={s.id} className="click" onClick={() => setOpen(s.id === open ? '' : s.id)} style={s.id === open ? { background: 'var(--primary-weak)' } : undefined}>
                    <td className="muted">{s.id === open ? '▾' : '›'}</td>
                    <td className="ellip"><code className="sql" title={s.sql}>{s.sql}</code></td>
                    <td className="ellip mono" style={{ fontSize: 10 }}>{s.tables.join(', ') || '–'}</td>
                    <td className="num mono">{s.calls}</td>
                    <td className="num mono">{ms(s.time)}</td>
                    <td className="num mono">{ms(s.time / s.calls)}</td>
                    <td className="num mono"><a href={href(exploreHref('tempo', `{span.db.query.summary="${s.op} ${s.tables[0] ?? ''}"} | max(duration)`))} onClick={(e) => e.stopPropagation()}>{ms(s.max)}</a></td>
                    <td className="num mono">{share(s.time, SIG_SAMPLE.time, 0)}</td>
                    <td><ShareBar pct={(s.time / top.time) * 100} /></td>
                    <td className="ellip" onClick={(e) => e.stopPropagation()}>
                      <Caller name={s.by[0]!.route} />
                      {s.by.length > 1 && <span className="muted"> +{s.by.length - 1}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {pager.pager}
          </Panel>

          {sel && <OneSignature s={sel} />}

          <Panel title="What the numbers say" sub="rules on the sample">
            <ul className="steps">
              <li><b className="strong">The helpers row by id is the commonest statement.</b> Every helper route reads all 26 columns of <code className="k">helpers</code> for its auth check before it does its own work: <A to="database/queries/helpers-by-id">Query helpers by id</A>.</li>
              <li><b className="strong">Confirm-All updates one month at a time.</b> 50 UPDATEs of <code className="k">monthly_visits</code> in one request (N+1): <Caller name="POST /v2/admin/month-close/confirm-all" />.</li>
              <li><b className="strong">One REFRESH is the slowest statement.</b> <code className="k">helper_pay_mv</code> takes about 3 s every 15 minutes: <A to="database/tables/helper_pay_mv">Table helper_pay_mv</A>.</li>
            </ul>
          </Panel>
        </div>
      )}
    </div>
  );
}

function OneSignature({ s }: { s: Sig }) {
  const total = s.by.reduce((a, b) => a + b.calls, 0);
  return (
    <Panel title="One signature: every endpoint and job that runs it" sub="last 24 hours · every trace, not a sample">
      <pre className="sqlbox" style={{ marginBottom: 8 }}>{s.sql}</pre>
      <table className="t">
        <thead>
          <tr><th>Endpoint or job (root span)</th><th className="num">Calls</th><th className="num" title="calls per request of the route">Per request</th><th className="num">Time</th><th className="num">Share</th><th>Example</th></tr>
        </thead>
        <tbody>
          {s.by.map((b) => {
            const e = findEndpoint(b.route);
            // One statement per request, except Confirm-All's N+1 (one UPDATE per month it confirms).
            const perReq = s.id === 'confirm-all-update' ? 164 : 1;
            const calls = e ? Math.round(reqs24(e) * perReq) : b.calls * 96;
            return (
              <tr key={b.route}>
                <td><Caller name={b.route} /></td>
                <td className="num mono">{n0(calls)}</td>
                <td className="num mono">{e ? (calls / Math.max(1, reqs24(e))).toFixed(1) : '–'}</td>
                <td className="num mono">{ms((calls * s.time) / s.calls)}</td>
                <td className="num mono">{share(b.calls, total, 0)}</td>
                <td><a href={href(exploreHref('tempo', `{span.db.query.summary="${s.op} ${s.tables[0] ?? ''}" && trace:rootName="${b.route}"}`))}>trace ↗</a></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {s.id === 'confirm-all-update' && <p className="foot"><Badge tone="red">N+1</Badge> 50 calls in one request: batch them into one UPDATE … WHERE id = ANY($1).</p>}
    </Panel>
  );
}
