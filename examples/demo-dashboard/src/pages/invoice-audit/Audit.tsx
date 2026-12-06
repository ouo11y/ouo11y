import { useMemo, useState, type ReactNode } from 'react';
import { Icon, InlineSwitch, Input, RadioButtonGroup, Select } from '@grafana/ui';
import { NOW, dayTime, n0 } from '../../model/core';
import { ACTIONS, ADMIN_WRITES, CAUSES, CHANGED_AFTER_EXPORT, EXPORTERS, FAILED_JOB, LAST_MONTH, MISMATCHES, RECALC_TOP, STAFF, changesOf, eur, monthLabel, perHour, type Cause } from '../../model/audit';
import { A, go } from '../../router';
import { useClearance, usePager } from '../../ui';
import { BPanel, HourStack, Page, PageTabs, Tile, Tiles, helperHref, traceHref } from '../business/parts';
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

/** Filters the Changes tab starts with, from the link that opened it: ?cause=Admin web&kind=visit&op=delete&late=1 */
export interface Preset {
  cause?: string;
  kind?: string;
  op?: string;
  late?: boolean;
}
export const changesHref = (p: Preset) => `invoice-audit?${new URLSearchParams(Object.entries(p).filter(([, v]) => v).map(([k, v]) => [k, v === true ? '1' : String(v)])).toString()}`;

export function Audit({ tab, query }: { tab: Tab; query?: URLSearchParams }) {
  const preset: Preset = { cause: query?.get('cause') ?? undefined, kind: query?.get('kind') ?? undefined, op: query?.get('op') ?? undefined, late: query?.get('late') === '1' };
  return (
    <Page title="Money audit" sub={SUB[tab]} time={tab !== 'export'} right={tab === 'export' ? <span className="tp" style={{ border: '1px solid var(--border-weak)', borderRadius: 4, height: 24 }}>◷ pay month {monthLabel(LAST_MONTH)}</span> : undefined}>
      <PageTabs active={tab} tabs={TABS} end="one tab per money-audit dashboard" />
      {tab === 'changes' && <Changes key={query?.toString()} preset={preset} />}
      {tab === 'export' && <Export />}
      {tab === 'jobs' && <Jobs />}
      {tab === 'visits' && <Visits />}
      {tab === 'admins' && <Admins />}
    </Page>
  );
}

const total = (as = ACTIONS) => as.reduce((n, a) => n + changesOf(a), 0);
function Rows({ level, need, children }: { level: number; need: number; children: ReactNode }) {
  return level >= need ? <>{children}</> : <div className="locked">These rows need c{need}. Switch clearance in the header to see them.</div>;
}

function Changes({ preset }: { preset: Preset }) {
  const level = useClearance();
  const [cause, setCause] = useState<'all' | Cause>(CAUSES.includes(preset.cause as Cause) ? (preset.cause as Cause) : 'all');
  const [kind, setKind] = useState(preset.kind ?? 'all');
  const [helper, setHelper] = useState('');
  const [month, setMonth] = useState('');
  const [late, setLate] = useState(!!preset.late);
  const op = preset.op;
  const all = total();
  const byCause = (c: Cause) => total(ACTIONS.filter((a) => a.cause === c));
  const lateN = total(ACTIONS.filter((a) => a.late));
  const rows = useMemo(
    () =>
      ACTIONS.filter(
        (a) =>
          (cause === 'all' || a.cause === cause) &&
          (kind === 'all' || a.records.some((r) => r.kind === kind && (!op || r.op === op))) &&
          (!op || a.records.some((r) => r.op === op)) &&
          (!helper || a.records.some((r) => String(r.helper).includes(helper.trim()))) &&
          (!month || a.records.some((r) => r.month === month.trim())) &&
          (!late || a.late),
      ),
    [cause, kind, helper, month, late, op],
  );
  const pager = usePager(rows, 50);
  const kinds = ['visit', 'monthly visit', 'invoice totals'];

  return (
    <>
      <Tiles kind="top" fill>
        <Tile label="Changes" value={n0(all)}>in {n0(ACTIONS.length)} actions (one request or job run each)</Tile>
        <Tile label="By an admin" value={byCause('Admin web')}>{((byCause('Admin web') / all) * 100).toFixed(1)} % of all · through the admin web</Tile>
        <Tile label="Late" value={lateN} tone="orange">after the helper-month ended · {total(ACTIONS.filter((a) => a.late && a.cause === 'Admin web'))} by an admin</Tile>
        <Tile label="Payroll exports" value={0} tone="grey">no export in the range</Tile>
        <Tile label="Recalculations" value={byCause('Recalculation')}>invoice totals the backend refreshed</Tile>
      </Tiles>
      <div className="two wide">
        <BPanel title="Who changes the money" sub="changes per 1 h by cause · last 24 hours">
          <HourStack series={perHour()} />
          <div className="chips" style={{ marginTop: 8 }}>
            {CAUSES.map((c) => (
              <span key={c} className="pill">{c} {n0(byCause(c))}</span>
            ))}
          </div>
        </BPanel>
        <BPanel title="Recalculated most often" sub="helper-months whose invoice totals the backend refreshed most · c2">
          <Rows level={level} need={2}>
            <table className="bt mid">
              <thead>
                <tr><th>Helper</th><th>Month</th><th className="num">Recalculations</th><th /></tr>
              </thead>
              <tbody>
                {RECALC_TOP.map((x) => (
                  <tr key={`${x.helper}/${x.month}`} className="click" onClick={() => go(storyHref(x.helper, x.month))}>
                    <td className="mono">helper {x.helper}</td>
                    <td>{monthLabel(x.month)}</td>
                    <td className="num">{x.n}</td>
                    <td><A to={storyHref(x.helper, x.month)} className="plain">Invoice story</A></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Rows>
        </BPanel>
      </div>
      <BPanel title="Changes" sub="newest first · one row per action (a request or a job run) · last 24 hours" end={<span className="s muted">{n0(total(rows))} changes in {n0(rows.length)} actions match</span>}>
        <div className="filters">
          <RadioButtonGroup<'all' | Cause>
            size="sm"
            value={cause}
            onChange={setCause}
            options={[{ value: 'all', label: `Every cause ${n0(all)}` }, ...CAUSES.map((c) => ({ value: c, label: `${c} ${n0(byCause(c))}` }))]}
          />
          <Select width={26} value={kind} onChange={(v) => setKind(v.value!)} options={[{ value: 'all', label: `Every record type · ${n0(all)}` }, ...kinds.map((k) => ({ value: k, label: k }))]} />
          <Input width={14} placeholder="helper id" value={helper} onChange={(e) => setHelper(e.currentTarget.value)} />
          <Input width={16} placeholder="month MM_YYYY" value={month} onChange={(e) => setMonth(e.currentTarget.value)} />
          <InlineSwitch showLabel label={`Late only · ${lateN}`} value={late} onChange={() => setLate(!late)} transparent />
          {op && <span className="pill">only {op}d records · <A to="invoice-audit">clear</A></span>}
        </div>
        <div className="s muted" style={{ marginBottom: 4 }}>Actions {rows.length ? 1 : 0}–{Math.min(50, rows.length)} of {n0(rows.length)} · admins by name at c3, amounts at c4.</div>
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
  const exported = 3061;
  const billed = 2987;
  const money = (v: number) => (level >= 4 ? eur(v) : '•••');
  const who = (x: string) => (level >= 3 ? x : 'admin ••••');
  const open = MISMATCHES.filter((m) => m.status === 'ISSUE').length;
  return (
    <>
      <div>
        <Select width={24} value={LAST_MONTH} onChange={() => {}} options={[{ value: LAST_MONTH, label: monthLabel(LAST_MONTH) }]} />
      </div>
      <Tiles kind="top" fill>
        <Tile label="Unconfirmed" value={41} tone="orange">helpers</Tile>
        <Tile label="Confirmed, not exported" value={12}>helpers</Tile>
        <Tile label="Exported or billed" value={n0(exported)} tone="green">{n0(billed)} billed</Tile>
        <Tile label="Payroll mismatch open" value={open} tone={open ? 'red' : 'grey'}>{MISMATCHES.length - open} resolved</Tile>
      </Tiles>
      <div className="two">
        <BPanel title={`Invoices for ${monthLabel(LAST_MONTH)} by status`} sub="helper invoices now · counts c1">
          <table className="bt">
            <thead><tr><th>Status</th><th>Helpers</th><th>Hours</th></tr></thead>
            <tbody>
              <tr><td className="mono">UNCONFIRMED</td><td>41</td><td className="mono">318.5</td></tr>
              <tr><td className="mono">CONFIRMED</td><td>12</td><td className="mono">104.0</td></tr>
              <tr><td className="mono">EXPORTED</td><td>74</td><td className="mono">1,212.3</td></tr>
              <tr><td className="mono">BILLED</td><td>{n0(billed)}</td><td className="mono">44,108.7</td></tr>
            </tbody>
          </table>
        </BPanel>
        <BPanel title="Exports by admin" sub="helper invoices · admin names c3">
          <table className="bt">
            <thead><tr><th>Exported by</th><th>Invoices</th><th>Incl. re-exports</th><th>Last</th><th>Billed</th></tr></thead>
            <tbody>
              <tr><td>{who(EXPORTERS[0]!.by)}</td><td>{n0(2904)}</td><td>{n0(2911)}</td><td className="mono">{dayTime(EXPORTERS[0]!.at)}</td><td>{n0(2850)}</td></tr>
              <tr><td>{who(EXPORTERS[1]!.by)}</td><td>157</td><td>163</td><td className="mono">{dayTime(EXPORTERS[1]!.at)}</td><td>137</td></tr>
            </tbody>
          </table>
        </BPanel>
      </div>
      <BPanel title="Payroll mismatches" sub="status ISSUE (open) or RESOLVED (closed) · the provider's total − ours · c4">
        <Rows level={level} need={2}>
          <table className="bt">
            <thead><tr><th>Helper</th><th>Status</th><th className="num">Difference</th><th /></tr></thead>
            <tbody>
              {MISMATCHES.map((m) => (
                <tr key={m.helper}>
                  <td><A to={helperHref(m.helper)}>helper {m.helper}</A></td>
                  <td className={`mono ${m.status === 'ISSUE' ? 'red' : 'green'}`}>{m.status}</td>
                  <td className="num mono">{money(m.diff)}</td>
                  <td className="num"><A to={storyHref(m.helper, LAST_MONTH)} className="plain">Invoice story</A></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Rows>
      </BPanel>
      <BPanel title="Changed after export" sub="the live invoice no longer matches what was exported · c4" end={<A to={changesHref({ late: true })}>invoice record changes this month →</A>}>
        <Rows level={level} need={2}>
          <table className="bt">
            <thead><tr><th>Helper</th><th>Status</th><th>Hours exported</th><th>Hours now</th><th>Visits exported</th><th>Visits now</th><th>Rate exported</th><th>Rate now</th><th>Amount exported</th><th>Amount now</th><th>Bonus now</th></tr></thead>
            <tbody>
              {CHANGED_AFTER_EXPORT.map(({ h, inv }) => (
                <tr key={h}>
                  <td><A to={storyHref(h, LAST_MONTH)}>{h}</A></td>
                  <td className="mono">{inv.live.status}</td>
                  <td>{inv.exp!.hours.toFixed(1)}</td>
                  <td className="orange">{inv.live.hours.toFixed(1)}</td>
                  <td>{inv.exp!.visits}</td>
                  <td className="orange">{inv.live.visits}</td>
                  <td className="mono">{money(inv.exp!.rate)}</td>
                  <td className="mono">{money(inv.live.rate)}</td>
                  <td className="mono">{money(inv.exp!.amount)}</td>
                  <td className="mono orange">{money(inv.live.amount)}</td>
                  <td className="mono">{money(inv.live.bonus)}</td>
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
  ['refresh-helper-pay-view', 'visits → invoice totals', 96, 0, 0, 212, 1890],
  ['ranking-points', 'ranking points → rank and prize', 4, 0, 0, 38, 61],
  ['transactional-mail', 'payroll documents to-do mail', 1, 1, 0, 4120, 4120],
  ['confirm-all-months', 'monthly visits → confirmed', 0, 0, 0, 0, 0],
  ['set-client-budget-hours', 'clients → budget rows', 0, 0, 0, 0, 0],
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
      <Tiles kind="top" fill>
        <Tile label="Invoice jobs succeeded" value={ok} tone="green">last 24 hours</Tile>
        <Tile label="Failed" value={failed} tone="red" vtone={failed ? 'red' : undefined}>jobs</Tile>
        <Tile label="No result after 1 h" value={0} tone="grey">incl. delayed</Tile>
        <Tile label="Recalculations that changed something" value={recalc.length}>invoice totals refreshed</Tile>
      </Tiles>
      <BPanel title="Invoice-related background jobs" sub="per queue · what each one changes · counts c1">
        <table className="bt">
          <thead><tr><th>Queue</th><th>Affects</th><th>Succeeded</th><th>Failed</th><th>No result yet</th><th>Avg ms</th><th>Max ms</th><th>Last run</th></tr></thead>
          <tbody>
            {QUEUES.map(([q, aff, s, f, nr, avg, max], i) => (
              <tr key={q}>
                <td className="mono"><A to={q === 'ranking-points' ? 'jobs' : `jobs/run?queue=${q}`} className="plain">{q}</A></td>
                <td className="mono">{aff}</td>
                <td>{s}</td>
                <td className={f ? 'red' : ''}>{f}</td>
                <td>{nr}</td>
                <td>{avg ? n0(avg) : '—'}</td>
                <td>{max ? n0(max) : '—'}</td>
                <td className="mono">{s + f ? dayTime(NOW - (i * 3 + 1) * 37 * 60_000) : <span className="muted">not in the range</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </BPanel>
      <div className="two">
        <BPanel title="Recalculations that changed something" sub="per 1h · last 24 hours" end={<A to={changesHref({ cause: 'Recalculation' })}>the recalculations →</A>}>
          <HourStack series={perHour((a) => a.cause === 'Recalculation')} />
        </BPanel>
        <BPanel title="Which fields recalculations change" sub="recalculations that changed the field">
          <div className="hbars">
            {fl.map(([k, v]) => (
              <div key={k} style={{ display: 'contents' }}>
                <span>{k}</span>
                <span className="b"><i style={{ width: `${(v / fmax) * 100}%` }} /></span>
                <span style={{ textAlign: 'right' }}>{v}</span>
              </div>
            ))}
          </div>
        </BPanel>
      </div>
      <BPanel title="Failed invoice-related jobs" sub="newest first, at most 200 · errors name records: c2">
        <Rows level={level} need={2}>
          <table className="bt">
            <thead><tr><th>When</th><th>Queue</th><th>Error</th><th>Trace</th></tr></thead>
            <tbody>
              <tr>
                <td className="mono">{dayTime(FAILED_JOB.at)}</td>
                <td className="mono">{FAILED_JOB.queue}</td>
                <td className="mono">mail provider 429 Too Many Requests after 4 retries, <A to={helperHref(FAILED_JOB.helper)}>helper {FAILED_JOB.helper}</A></td>
                <td><A to={traceHref(FAILED_JOB.trace, FAILED_JOB.endpoint, FAILED_JOB.ms)} className="mono">{FAILED_JOB.trace.slice(0, 8)}</A></td>
              </tr>
            </tbody>
          </table>
        </Rows>
      </BPanel>
      <div className="foot">The helper-months recalculated most often are on the <A to="invoice-audit">Changes</A> tab, each with its invoice story.</div>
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
      <Tiles kind="top" fill>
        <Tile label="Visits created" value={n('create')}>Helper app {n('create', 'Helper app')}</Tile>
        <Tile label="Visits deleted" value={n('delete')} tone="orange">Helper app {n('delete', 'Helper app')}</Tile>
        <Tile label="Visits updated" value={n('update')}>Helper app {n('update', 'Helper app')} · Admin web {n('update', 'Admin web')}</Tile>
        <Tile label="Deleted by an admin" value={n('delete', 'Admin web')} tone="grey">of {n('delete')} deletions</Tile>
      </Tiles>
      <div className="two">
        <BPanel title="Visits created and deleted" sub="per 1 h by cause · last 24 hours" end={<A to={changesHref({ kind: 'visit', op: 'delete' })}>every deletion →</A>}>
          <HourStack series={[...created, ...deleted]} />
        </BPanel>
        <BPanel title="Visit updates" sub="per 1 h by cause" end={<A to={changesHref({ kind: 'visit', op: 'update' })}>every update →</A>}>
          <HourStack series={perHour(isVisit('update'))} />
        </BPanel>
      </div>
      <BPanel title="Helpers with the most deleted visits" sub="deletions in the range · a helper opens their invoice story · c2" end={<A to={changesHref({ kind: 'visit', op: 'delete', late: true })}>deletions after the month ended →</A>}>
        <Rows level={level} need={2}>
          <table className="bt">
            <thead><tr><th>Helper</th><th>Deleted visits</th><th>Hours deleted</th><th>Last delete</th><th>Month</th></tr></thead>
            <tbody>
              {pager.shown.map(([h, e]) => (
                <tr key={h} className="click" onClick={() => go(storyHref(h, e.month))}>
                  <td><A to={storyHref(h, e.month)}>{h}</A></td>
                  <td>{e.n}</td>
                  <td>{e.hours}</td>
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
      <div>
        <Select width={30} value={who} onChange={(v) => setWho(v.value!)} options={[{ value: 'all', label: `Every admin · ${by.length}` }, ...by.map((b) => ({ value: b.s, label: name(b.s) }))]} />
        <div className="s" style={{ marginTop: 12 }}>
          <span className="muted">What these writes changed: </span>
          <A to={changesHref({ cause: 'Admin web' })}>every change made through the admin web</A> › <A to={changesHref({ cause: 'Admin web', late: true })}>admin changes after the month ended</A> › <A to={changesHref({ cause: 'Admin web', kind: 'visit', late: true })}>visit changes after the month ended</A> ›
        </div>
      </div>
      <BPanel title="Writes by admin" sub={`${rows.length} successful writes · last 24 hours`}>
        <table className="bt">
          <thead><tr><th>Admin</th><th>Writes</th><th>Most used</th></tr></thead>
          <tbody>
            {by.filter((b) => who === 'all' || b.s === who).map((b) => (
              <tr key={b.s} className="click" onClick={() => setWho(b.s)}>
                <td><a>{name(b.s)}</a></td>
                <td>{b.n}</td>
                <td className="mono">PATCH /v2/admin/visits/{'{id}'} {b.n}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </BPanel>
      <BPanel title="Latest writes" sub="newest first, at most 100 · body cut at 300 characters">
        <Rows level={level} need={2}>
          <table className="bt">
            <thead><tr><th>When</th><th>Admin</th><th>Endpoint</th><th>Body</th><th>Trace</th></tr></thead>
            <tbody>
              {rows.slice(0, 100).map((w) => (
                <tr key={w.trace}>
                  <td className="mono nw">{dayTime(w.at)}</td>
                  <td>{name(w.staff)}</td>
                  <td className="mono">{w.endpoint}</td>
                  <td className="mono" style={{ width: '45%', wordBreak: 'break-all' }}>{w.body.slice(0, 300)}</td>
                  <td><A to={traceHref(w.trace, w.endpoint, 120)} className="mono">{w.trace.slice(0, 8)}</A></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Rows>
      </BPanel>
    </>
  );
}

