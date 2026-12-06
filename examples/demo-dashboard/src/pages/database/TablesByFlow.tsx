import { useState } from 'react';
import { n0 } from '../../synthetic/core';
import { DB, FLOW_ENTRY, FLOW_NAMES, TABLES, tblTotal } from '../../synthetic/database';
import { A } from '../../router';
import { PageHeader, Panel } from '../../ui';
import { Seg, ShareBar, SubTabs } from '../../backend/ui';
import { Caller, DB_TABS } from '../../backend/links';
import { bytes, share } from '../../backend/format';

const FLOWS = Object.keys(FLOW_NAMES);

export function TablesByFlow() {
  const [flow, setFlow] = useState('All');
  const chain = TABLES.filter((t) => t.chain && (flow === 'All' || t.flows.includes(flow)));
  const per = FLOWS.map((f) => {
    const ts = TABLES.filter((t) => t.flows.includes(f));
    return { f, ts, size: ts.reduce((a, t) => a + tblTotal(t), 0) };
  }).filter((x) => x.ts.length && (flow === 'All' || x.f === flow));
  const touched = new Set(TABLES.filter((t) => t.flows.length).map((t) => t.name));
  const max = Math.max(...per.map((p) => p.size));
  return (
    <div className="page bk dash">
      <PageHeader
        title="Tables by flow"
        sub="If a flow breaks, which tables are involved, and how does a visit become an invoice? The tables each business flow writes, from tendlo-api's models and the db span statements, with their size now."
        time={false}
      />
      <SubTabs tabs={DB_TABS} active="database/flows" aside="now (catalog)" />
      <div className="fbar">
        <Seg options={['All', ...FLOWS].map((f) => ({ label: `${f} ${f === 'All' ? FLOWS.length : TABLES.filter((t) => t.flows.includes(f)).length}`, value: f }))} value={flow} onChange={setFlow} />
      </div>
      <div className="bk-stack">
        <Panel title="Money chain: match → visit → month → invoice / payroll" sub={`schema only: column names, no values · ${chain.length} of ${TABLES.filter((t) => t.chain).length} tables`}>
          <table className="t">
            <thead>
              <tr><th>Table</th><th>Flow</th><th>Keys the code joins and filters on</th><th className="num">Size</th><th className="num">Rows ≈</th></tr>
            </thead>
            <tbody>
              {chain.map((t) => (
                <tr key={t.name}>
                  <td className="mono strong">{t.name === 'helper_pay_mv' ? <A to="database/tables/helper_pay_mv">{t.name}</A> : t.name}</td>
                  <td className="muted">{t.flows.join(' ')}</td>
                  <td className="wrap" style={{ fontSize: 10.5 }}>{t.keys}</td>
                  <td className="num mono">{bytes(tblTotal(t))}</td>
                  <td className="num mono">{n0(t.rows)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="foot">Read from tendlo-api's models and the table names in db span statements.</p>
        </Panel>

        <Panel title="Tables per flow" sub={`the 9 flows and the jobs touch ${touched.size} of 96 relations, ${share(TABLES.filter((t) => t.flows.length).reduce((a, t) => a + tblTotal(t), 0), DB.size, 0)} of the database`}>
          <table className="t">
            <thead>
              <tr><th>Flow</th><th>Tables it writes</th><th className="num">Size</th><th className="num">Share</th><th /><th>Entry point</th></tr>
            </thead>
            <tbody>
              {per.map((p) => (
                <tr key={p.f}>
                  <td className="strong" style={{ whiteSpace: 'nowrap' }}>{p.f === 'Jobs' ? <A to="jobs">Jobs</A> : <A to={`flows/${p.f}`}>{p.f} {FLOW_NAMES[p.f]}</A>}</td>
                  <td className="wrap" style={{ fontSize: 10.5 }}>{p.ts.map((t) => `${t.name} (${bytes(tblTotal(t))})`).join(', ')}</td>
                  <td className="num mono">{bytes(p.size)}</td>
                  <td className="num mono">{share(p.size, DB.size)}</td>
                  <td><ShareBar pct={(p.size / max) * 100} /></td>
                  <td>{FLOW_ENTRY[p.f]!.startsWith('job') ? <span className="mono muted" style={{ fontSize: 10 }}>{FLOW_ENTRY[p.f]}</span> : <Caller name={FLOW_ENTRY[p.f]!} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </div>
    </div>
  );
}
