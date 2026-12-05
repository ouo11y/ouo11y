import { useMemo, useState, type ReactNode } from 'react';
import '../business/business.css';
import { DAY, HOUR, NOW, dayTime, n0, rng } from '../../synthetic/core';
import { ACTIONS, ADMIN_WRITES, CAUSES, EXPORTERS, LAST_MONTH, RECALC_TOP, STAFF, THIS_MONTH, changesOf, eur, invoiceOf, monthLabel, perHour, type Cause } from '../../synthetic/audit';
import { A, exploreHref, go, href } from '../../router';
import { PageHeader, useClearance, usePager } from '../../ui';
import { BPanel, HourStack, Stat, Stats, helperHref } from '../business/parts';
import { Feed, storyHref } from './Feed';

export type Tab = 'changes' | 'export' | 'jobs' | 'visits' | 'admins';
const TABS: [Tab, string, string][] = [
  ['changes', 'Changes', 'invoice-audit'],
  ['export', 'Export & payroll', 'invoice-audit/export'],
  ['jobs', 'Jobs & recalculations', 'invoice-audit/jobs'],
  ['visits', 'Visits', 'invoice-audit/visits'],
  ['admins', 'Admins', 'invoice-audit/admins'],
];
const SUB: Record<Tab, string> = {
  changes: "Why did a helper's pay change? Every change to visits, monthly visits and helper invoices, who made it, through which request, and the screen recording of it. From the backend's change log. Counts c1 · changes c2 · admins c3 · money c4.",
  export: "One pay month: where every helper's invoice stands, who exported it to payroll, where the payroll provider's total disagrees with ours, and which invoices changed after they were exported. The database as it is now.",
  jobs: 'Are the background jobs that write helper invoices failing, and which invoice numbers do recalculations keep changing? Jobs from the job log; recalculations from the change log.',
  visits: "Who created, changed and deleted visits, and which helpers lost the most. A visit's hours are a helper's pay: a deleted visit is money gone from an invoice.",
  admins: 'Every write the office made through the admin web (successful POST, PUT, PATCH and DELETE), with its body, and links to what it changed. Admin names: c3, every view audited.',
};

export function Audit({ tab }: { tab: Tab }) {
  return (
    <div className="page">
      <PageHeader title="Money audit" sub={SUB[tab]} time={tab !== 'export'} right={tab === 'export' ? <span className="tp" style={{ border: '1px solid var(--border-weak)' }}>◷ pay month {monthLabel(LAST_MONTH)}</span> : undefined} />
      <div className="ptabs">
        {TABS.map(([k, l, to]) => (
          <a key={k} href={`#/${to}`} className={tab === k ? 'on' : ''}>{l}</a>
        ))}
        <span className="end">one tab per money-audit dashboard</span>
      </div>
      {tab === 'changes' && <Changes />}
      {tab === 'export' && <Export />}
      {tab === 'jobs' && <Jobs />}
      {tab === 'visits' && <Visits />}
      {tab === 'admins' && <Admins />}
    </div>
  );
}

const total = (as = ACTIONS) => as.reduce((n, a) => n + changesOf(a), 0);
function Rows({ level, need, children }: { level: number; need: number; children: ReactNode }) {
  return level >= need ? <>{children}</> : <div className="locked">These rows need c{need}. Switch clearance in the header to see them.</div>;
}

function Changes() {
  const level = useClearance();
  const [cause, setCause] = useState<'all' | Cause>('all');
  const [kind, setKind] = useState('all');
  const [helper, setHelper] = useState('');
  const [month, setMonth] = useState('');
  const [late, setLate] = useState(false);
  const all = total();
  const byCause = (c: Cause) => total(ACTIONS.filter((a) => a.cause === c));
  const lateN = total(ACTIONS.filter((a) => a.late));
  const rows = useMemo(
    () =>
      ACTIONS.filter(
        (a) =>
          (cause === 'all' || a.cause === cause) &&
          (kind === 'all' || a.records.some((r) => r.kind === kind)) &&
          (!helper || a.records.some((r) => String(r.helper).includes(helper.trim()))) &&
          (!month || a.records.some((r) => r.month === month.trim())) &&
          (!late || a.late),
      ),
    [cause, kind, helper, month, late],
  );
  const pager = usePager(rows, 50);
  const kinds = ['visit', 'monthly visit', 'invoice totals'];

  return (
    <>
      <Stats>
        <Stat label="Changes" value={n0(all)} tone="blue">in {n0(ACTIONS.length)} actions (one request or job run each)</Stat>
        <Stat label="By an admin" value={byCause('Admin web')} tone="blue">{((byCause('Admin web') / all) * 100).toFixed(1)} % of all · through the admin web</Stat>
        <Stat label="Late" value={lateN} tone="orange">after the helper-month ended · {total(ACTIONS.filter((a) => a.late && a.cause === 'Admin web'))} by an admin</Stat>
        <Stat label="Payroll exports" value={0}>no export in the range</Stat>
        <Stat label="Recalculations" value={byCause('Recalculation')} tone="blue">invoice totals the backend refreshed</Stat>
      </Stats>
      <div className="two">
        <BPanel title="Who changes the money" sub="changes per 1 h by cause · last 24 hours">
          <HourStack series={perHour()} />
          <div className="pills2">
            {CAUSES.map((c) => (
              <span key={c}>{c} {n0(byCause(c))}</span>
            ))}
          </div>
        </BPanel>
        <BPanel title="Recalculated most often" sub="helper-months whose invoice totals the backend refreshed most · c2">
          <Rows level={level} need={2}>
            <table className="t">
              <thead>
                <tr><th>Helper</th><th>Month</th><th className="num">Recalculations</th><th /></tr>
              </thead>
              <tbody>
                {RECALC_TOP.map((x) => (
                  <tr key={`${x.helper}/${x.month}`} className="click" onClick={() => go(storyHref(x.helper, x.month))}>
                    <td className="mono">helper {x.helper}</td>
                    <td>{monthLabel(x.month)}</td>
                    <td className="num">{x.n}</td>
                    <td><A to={storyHref(x.helper, x.month)}>Invoice story</A></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Rows>
        </BPanel>
      </div>
      <BPanel title="Changes" sub="newest first · one row per action (a request or a job run) · last 24 hours" end={`${n0(total(rows))} changes in ${n0(rows.length)} actions match`}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', margin: '2px 0 6px' }}>
          <span className="seg">
            <button className={cause === 'all' ? 'on' : ''} onClick={() => setCause('all')}>Every cause {n0(all)}</button>
            {CAUSES.map((c) => (
              <button key={c} className={cause === c ? 'on' : ''} onClick={() => setCause(c)}>{c} {n0(byCause(c))}</button>
            ))}
          </span>
          <select className="sel" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="all">Every record type · {n0(all)}</option>
            {kinds.map((k) => (
              <option key={k} value={k}>{k}</option>
            ))}
          </select>
          <input className="inp" style={{ width: 100 }} placeholder="helper id" value={helper} onChange={(e) => setHelper(e.target.value)} />
          <input className="inp" style={{ width: 110 }} placeholder="month MM_YYYY" value={month} onChange={(e) => setMonth(e.target.value)} />
          <span className={`tog ${late ? 'on' : ''}`} onClick={() => setLate(!late)}>Late only · {lateN} <i /></span>
        </div>
        <div className="muted" style={{ fontSize: 10.5, margin: '4px 0' }}>Admins by name at c3, amounts at c4.</div>
        <Rows level={level} need={2}>
          <Feed actions={pager.shown} />
          {pager.pager}
        </Rows>
      </BPanel>
    </>
  );
}

function Export() {
  const level = useClearance();
  const r = rng(LAST_MONTH.length * 991);
  const exported = 3061;
  const billed = 2987;
  const helpers = Array.from({ length: 40 }, () => r.int(3000, 24999)).sort((a, b) => a - b);
  const changed = helpers.map((h) => ({ h, inv: invoiceOf(h, LAST_MONTH) })).filter((x) => x.inv.changedAfter);
  const mismatches = helpers.slice(0, 3).map((h) => ({ h, diff: r.pick([-32, 16, 48.5]), status: r.pick(['ISSUE', 'ISSUE', 'RESOLVED']) }));
  const money = (v: number) => (level >= 4 ? eur(v) : '•••');
  const who = (s: string) => (level >= 3 ? s : 'admin ••••');
  return (
    <>
      <div style={{ marginBottom: 10 }}>
        <select className="sel" defaultValue={LAST_MONTH}>
          <option value={LAST_MONTH}>{monthLabel(LAST_MONTH)}</option>
        </select>
      </div>
      <Stats>
        <Stat label="Unconfirmed" value={41} tone="orange">helpers</Stat>
        <Stat label="Confirmed, not exported" value={12} tone="blue">helpers</Stat>
        <Stat label="Exported or billed" value={n0(exported)} tone="green">{n0(billed)} billed</Stat>
        <Stat label="Payroll mismatch open" value={mismatches.filter((m) => m.status === 'ISSUE').length} tone="red">{mismatches.filter((m) => m.status === 'RESOLVED').length} resolved</Stat>
      </Stats>
      <div className="two">
        <BPanel title={`Invoices for ${monthLabel(LAST_MONTH)} by status`} sub="helper invoices now · counts c1">
          <table className="t">
            <thead><tr><th>Status</th><th className="num">Helpers</th><th className="num">Hours</th></tr></thead>
            <tbody>
              <tr><td className="mono">UNCONFIRMED</td><td className="num">41</td><td className="num">318.5</td></tr>
              <tr><td className="mono">CONFIRMED</td><td className="num">12</td><td className="num">104.0</td></tr>
              <tr><td className="mono">EXPORTED</td><td className="num">74</td><td className="num">1,212.3</td></tr>
              <tr><td className="mono">BILLED</td><td className="num">{n0(billed)}</td><td className="num">44,108.7</td></tr>
            </tbody>
          </table>
        </BPanel>
        <BPanel title="Exports by admin" sub="helper invoices · admin names c3">
          <table className="t">
            <thead><tr><th>Exported by</th><th className="num">Invoices</th><th className="num">Incl. re-exports</th><th>Last</th><th className="num">Billed</th></tr></thead>
            <tbody>
              <tr><td>{who(EXPORTERS[0]!.by)}</td><td className="num">{n0(2904)}</td><td className="num">{n0(2911)}</td><td className="mono">{dayTime(EXPORTERS[0]!.at)}</td><td className="num">{n0(2850)}</td></tr>
              <tr><td>{who(EXPORTERS[1]!.by)}</td><td className="num">157</td><td className="num">163</td><td className="mono">{dayTime(EXPORTERS[1]!.at)}</td><td className="num">137</td></tr>
            </tbody>
          </table>
        </BPanel>
      </div>
      <BPanel title="Payroll mismatches" sub="status ISSUE (open) or RESOLVED (closed) · the provider's total − ours · c4">
        <Rows level={level} need={2}>
          <table className="t">
            <thead><tr><th>Helper</th><th>Status</th><th className="num">Difference</th><th /></tr></thead>
            <tbody>
              {mismatches.map((m) => (
                <tr key={m.h}>
                  <td><A to={helperHref(m.h)}>helper {m.h}</A></td>
                  <td className={m.status === 'ISSUE' ? 'red' : 'green'}>{m.status}</td>
                  <td className="num mono">{money(m.diff)}</td>
                  <td><A to={storyHref(m.h, LAST_MONTH)}>Invoice story</A></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Rows>
      </BPanel>
      <BPanel title="Changed after export" sub="the live invoice no longer matches what was exported · c4">
        <Rows level={level} need={2}>
          <table className="t">
            <thead><tr><th>Helper</th><th>Status</th><th className="num">Hours exported</th><th className="num">Hours now</th><th className="num">Visits exported</th><th className="num">Visits now</th><th className="num">Amount exported</th><th className="num">Amount now</th><th /></tr></thead>
            <tbody>
              {changed.map(({ h, inv }) => (
                <tr key={h}>
                  <td><A to={helperHref(h)}>helper {h}</A></td>
                  <td className="mono">{inv.live.status}</td>
                  <td className="num">{inv.exp!.hours.toFixed(1)}</td>
                  <td className="num orange">{inv.live.hours.toFixed(1)}</td>
                  <td className="num">{inv.exp!.visits}</td>
                  <td className="num orange">{inv.live.visits}</td>
                  <td className="num mono">{money(inv.exp!.amount)}</td>
                  <td className="num mono orange">{money(inv.live.amount)}</td>
                  <td><A to={storyHref(h, LAST_MONTH)}>Invoice story</A></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Rows>
      </BPanel>
    </>
  );
}

const QUEUES = [
  ['invoice-totals-refresh', 'visits → invoice totals', 96, 0, 0, 212, 1890],
  ['ranking-points', 'ranking points → rank and prize', 4, 0, 0, 38, 61],
  ['payroll-docs-reminder', 'payroll documents to-do', 1, 1, 0, 4120, 4120],
  ['confirm-all', 'monthly visits → confirmed', 0, 0, 0, 0, 0],
  ['budget-hours-run', 'clients → budget rows', 0, 0, 0, 0, 0],
] as const;

function Jobs() {
  const level = useClearance();
  const recalc = ACTIONS.filter((a) => a.cause === 'Recalculation');
  const fields = new Map<string, number>();
  recalc.forEach((a) => a.records.forEach((r) => r.changes.forEach((c) => fields.set(c.k, (fields.get(c.k) ?? 0) + 1))));
  const fl = [...fields.entries()].sort((a, b) => b[1] - a[1]);
  const fmax = Math.max(1, ...fl.map((x) => x[1]));
  const ok = QUEUES.reduce((n, q) => n + q[2], 0);
  const failed = QUEUES.reduce((n, q) => n + q[3], 0);
  return (
    <>
      <Stats>
        <Stat label="Invoice jobs succeeded" value={ok} tone="green">last 24 hours</Stat>
        <Stat label="Failed" value={failed} tone="red" vtone={failed ? 'red' : undefined}>jobs</Stat>
        <Stat label="No result after 1 h" value={0} tone="green">incl. delayed</Stat>
        <Stat label="Recalculations that changed something" value={recalc.length} tone="blue">invoice totals refreshed</Stat>
      </Stats>
      <BPanel title="Invoice-related background jobs" sub="per queue · what each one changes · counts c1">
        <table className="t">
          <thead><tr><th>Queue</th><th>Affects</th><th className="num">Succeeded</th><th className="num">Failed</th><th className="num">No result yet</th><th className="num">Avg ms</th><th className="num">Max ms</th><th>Last run</th></tr></thead>
          <tbody>
            {QUEUES.map(([q, aff, s, f, nr, avg, max], i) => (
              <tr key={q}>
                <td className="mono"><A to="jobs">{q}</A></td>
                <td className="mono" style={{ fontSize: 10.5 }}>{aff}</td>
                <td className="num">{s}</td>
                <td className={`num ${f ? 'red' : ''}`}>{f}</td>
                <td className="num">{nr}</td>
                <td className="num">{avg || '—'}</td>
                <td className="num">{max || '—'}</td>
                <td className="mono">{s + f ? dayTime(NOW - (i * 3 + 1) * 37 * 60_000) : <span className="muted">not in the range</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </BPanel>
      <div className="two">
        <BPanel title="Recalculations that changed something" sub="per 1 h · last 24 hours" end={<A to="invoice-audit">the recalculations →</A>}>
          <HourStack series={perHour((a) => a.cause === 'Recalculation')} />
        </BPanel>
        <BPanel title="Which fields recalculations change" sub="recalculations that changed the field">
          <div className="hbars">
            {fl.map(([k, v]) => (
              <div key={k} style={{ display: 'contents' }}>
                <span>{k}</span>
                <span className="b"><i style={{ width: `${(v / fmax) * 100}%` }} /></span>
                <span className="num">{v}</span>
              </div>
            ))}
          </div>
        </BPanel>
      </div>
      <BPanel title="Failed invoice-related jobs" sub="newest first, at most 200 · errors name records: c2">
        <Rows level={level} need={2}>
          <table className="t">
            <thead><tr><th>When</th><th>Queue</th><th>Error</th><th>Trace</th></tr></thead>
            <tbody>
              <tr>
                <td className="mono">{dayTime(NOW - 7 * HOUR - 12 * 60_000)}</td>
                <td className="mono">payroll-docs-reminder</td>
                <td className="mono" style={{ fontSize: 10.5 }}>mail provider timeout after 4,000 ms, helper {ACTIONS[3]!.records[0]!.helper}</td>
                <td><a href={href(exploreHref('tempo', 'e41c0a9b77d24f1a', { view: 'trace', name: 'job payroll-docs-reminder', ms: '4120' }))}>e41c0a9b</a></td>
              </tr>
            </tbody>
          </table>
        </Rows>
      </BPanel>
      <div className="foot">The helper-months recalculated most often are on the Changes tab, each with its invoice story.</div>
    </>
  );
}

function Visits() {
  const level = useClearance();
  const recs = ACTIONS.flatMap((a) => a.records.filter((r) => r.kind === 'visit').map((r) => ({ a, r })));
  const n = (op: string, cause?: Cause) => recs.filter((x) => x.r.op === op && (!cause || x.a.cause === cause)).length;
  const isVisit = (op: string) => (a: (typeof ACTIONS)[number]) => a.records.some((r) => r.kind === 'visit' && r.op === op);
  const created = perHour(isVisit('create')).map((s) => ({ ...s, name: `created · ${s.name}`, color: '#3d71d9' }));
  const deleted = perHour(isVisit('delete')).map((s) => ({ ...s, name: `deleted · ${s.name}`, color: '#2e4a8f' }));
  const byHelper = new Map<number, { n: number; hours: number; last: number; month: string }>();
  recs.filter((x) => x.r.op === 'delete').forEach(({ a, r }) => {
    const e = byHelper.get(r.helper) ?? { n: 0, hours: 0, last: 0, month: r.month };
    e.n++;
    e.hours += 1 + (a.id % 3);
    e.last = Math.max(e.last, a.at);
    byHelper.set(r.helper, e);
  });
  const top = [...byHelper.entries()].sort((a, b) => b[1].n - a[1].n || b[1].hours - a[1].hours);
  const pager = usePager(top, 25);
  return (
    <>
      <Stats>
        <Stat label="Visits created" value={n('create')} tone="blue">Helper app {n('create', 'Helper app')}</Stat>
        <Stat label="Visits deleted" value={n('delete')} tone="orange">Helper app {n('delete', 'Helper app')}</Stat>
        <Stat label="Visits updated" value={n('update')} tone="blue">Helper app {n('update', 'Helper app')} · Admin web {n('update', 'Admin web')}</Stat>
        <Stat label="Deleted by an admin" value={n('delete', 'Admin web')} tone="green">of {n('delete')} deletions</Stat>
      </Stats>
      <div className="two">
        <BPanel title="Visits created and deleted" sub="per 1 h by cause · last 24 hours" end={<A to="invoice-audit">every deletion →</A>}>
          <HourStack series={[...created, ...deleted]} />
        </BPanel>
        <BPanel title="Visit updates" sub="per 1 h by cause" end={<A to="invoice-audit">every update →</A>}>
          <HourStack series={perHour(isVisit('update'))} />
        </BPanel>
      </div>
      <BPanel title="Helpers with the most deleted visits" sub="deletions in the range · a helper opens their invoice story · c2" end={<A to="invoice-audit">deletions after the month ended →</A>}>
        <Rows level={level} need={2}>
          <table className="t">
            <thead><tr><th>Helper</th><th className="num">Deleted visits</th><th className="num">Hours deleted</th><th>Last delete</th><th>Month</th></tr></thead>
            <tbody>
              {pager.shown.map(([h, e]) => (
                <tr key={h} className="click" onClick={() => go(storyHref(h, e.month))}>
                  <td><A to={storyHref(h, e.month)}>{h}</A></td>
                  <td className="num">{e.n}</td>
                  <td className="num">{e.hours}</td>
                  <td className="mono">{dayTime(e.last)}</td>
                  <td className="mono">{e.month}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {pager.pager}
        </Rows>
      </BPanel>
    </>
  );
}

function Admins() {
  const level = useClearance();
  const [who, setWho] = useState('all');
  const rows = ADMIN_WRITES.filter((w) => who === 'all' || w.staff === who);
  const by = STAFF.map((s) => ({ s, n: ADMIN_WRITES.filter((w) => w.staff === s).length })).filter((x) => x.n);
  const name = (s: string) => (level >= 3 ? s : 'admin ••••');
  return (
    <>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 8 }}>
        <select className="sel" value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="all">Every admin · {by.length}</option>
          {by.map((b) => (
            <option key={b.s} value={b.s}>{name(b.s)}</option>
          ))}
        </select>
      </div>
      <div style={{ fontSize: 11, marginBottom: 10 }}>
        <span className="muted">What these writes changed: </span>
        <A to="invoice-audit">every change made through the admin web →</A> · <A to="invoice-audit">admin changes after the month ended →</A> · <A to="invoice-audit/visits">visit changes →</A>
      </div>
      <BPanel title="Writes by admin" sub={`${rows.length} successful writes · last 24 hours`}>
        <table className="t">
          <thead><tr><th>Admin</th><th className="num">Writes</th><th>Most used</th></tr></thead>
          <tbody>
            {by.filter((b) => who === 'all' || b.s === who).map((b) => (
              <tr key={b.s} className="click" onClick={() => setWho(b.s)}>
                <td><a>{name(b.s)}</a></td>
                <td className="num">{b.n}</td>
                <td className="mono">PATCH /v2/admin/visits/{'{id}'} {b.n}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </BPanel>
      <BPanel title="Latest writes" sub="newest first, at most 100 · body cut at 300 characters">
        <Rows level={level} need={2}>
          <table className="t">
            <thead><tr><th>When</th><th>Admin</th><th>Endpoint</th><th>Body</th><th>Trace</th></tr></thead>
            <tbody>
              {rows.slice(0, 100).map((w) => (
                <tr key={w.trace}>
                  <td className="mono">{dayTime(w.at)}</td>
                  <td>{name(w.staff)}</td>
                  <td className="mono">{w.endpoint}</td>
                  <td className="mono ellip" style={{ width: '45%', fontSize: 10 }}>{w.body.slice(0, 300)}</td>
                  <td><a href={href(exploreHref('tempo', w.trace, { view: 'trace', name: w.endpoint, ms: '120' }))} className="mono">{w.trace.slice(0, 8)}</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Rows>
      </BPanel>
    </>
  );
}

