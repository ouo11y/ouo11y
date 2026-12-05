import '../business/business.css';
import { DAY, HOUR, NOW, dayTime, rng } from '../../synthetic/core';
import { ACTIONS, CAUSES, STAFF, THIS_MONTH, changesOf, eur, invoiceOf, monthLabel, type Action } from '../../synthetic/audit';
import { A } from '../../router';
import { PageHeader, useClearance } from '../../ui';
import { BPanel, Stat, Stats, helperHref } from '../business/parts';
import { Feed } from './Feed';

/** Older changes of one helper-month, before the 24 hours the feed holds: generated from the ids. */
function older(helper: number, month: string): Action[] {
  const r = rng(helper + month.length * 7);
  const n = r.int(3, 8);
  return Array.from({ length: n }, (_, i) => {
    const at = NOW - (n - i) * r.int(10, 30) * HOUR;
    const id = String(r.int(590000, 611000));
    const sign = i % 2 === 1;
    return {
      id: -1 - i,
      at,
      cause: 'Helper app',
      title: sign ? `Signed visit ${id}` : `Created visit ${id}`,
      actor: { helper },
      method: 'POST',
      path: sign ? `/v2/visits/${id}/signature` : '/v2/visits',
      status: 200,
      trace: r.hex(32),
      late: false,
      records: [{ op: sign ? 'update' : 'create', kind: 'visit', id, helper, month, changes: sign ? [{ k: 'status', from: 'PLANNED', to: 'CONFIRMED' }] : [{ k: 'status', from: '', to: 'PLANNED' }] }],
    } satisfies Action;
  });
}

export function Story({ helper, month }: { helper: string; month: string }) {
  const level = useClearance();
  const h = Number(helper);
  if (!Number.isInteger(h) || !/^\d{2}_\d{4}$/.test(month)) {
    return (
      <div className="page">
        <PageHeader title="Money audit" time={false} />
        <BPanel title="Not found">
          <p>No invoice for helper {helper}, month {month}.</p>
          <A to="invoice-audit">← Money audit</A>
        </BPanel>
      </div>
    );
  }
  const inv = invoiceOf(h, month);
  const recent = ACTIONS.filter((a) => a.records.some((r) => r.helper === h && r.month === month)).reverse();
  const timeline = [...older(h, month), ...recent];
  const changes = timeline.reduce((n, a) => n + changesOf(a), 0);
  const after = inv.exp ? timeline.filter((a) => a.at > inv.exp!.at) : [];
  const money = (v: number) => (level >= 4 ? eur(v) : '•••');
  const who = (s?: string) => (!s ? '—' : level >= 3 ? s : 'admin ••••');
  const label = monthLabel(month);
  const statusTxt = inv.live.status[0] + inv.live.status.slice(1).toLowerCase();
  const fields: [string, string, string][] = [
    ['Status', inv.live.status, inv.exp ? 'EXPORTED' : 'NOT EXPORTED YET'],
    ['Hours', inv.live.hours.toFixed(1), inv.exp ? inv.exp.hours.toFixed(1) : '—'],
    ['Hourly rate', money(inv.live.rate), inv.exp ? money(inv.exp.rate) : '—'],
    ['Hours amount', money(inv.live.amount), inv.exp ? money(inv.exp.amount) : '—'],
    ['Visits', String(inv.live.visits), inv.exp ? String(inv.exp.visits) : '—'],
    ['Clients', String(inv.live.clients), inv.exp ? String(inv.exp.clients) : '—'],
    ['Bonus', money(inv.live.bonus), inv.exp ? money(inv.exp.bonus) : '—'],
    ['Boost', money(inv.live.boost), inv.exp ? money(inv.exp.boost) : '—'],
    ['Ranking prize', money(inv.live.prize), inv.exp ? money(inv.exp.prize) : '—'],
    ['Exported by', '', inv.exp ? who(inv.exp.by) : '—'],
    ['Last exported', '', inv.exp ? dayTime(inv.exp.at) : '—'],
  ];
  const diff = inv.exp ? inv.live.amount - inv.exp.amount : 0;

  return (
    <div className="page">
      <PageHeader title={`Helper ${h} · ${label}`} sub="The invoice as it is now, as it was exported to payroll, what differs, and every change that led there: who, through which request, and the recording." time={false} />
      <Stats>
        <Stat label="Status now" value={statusTxt} tone="blue">exported: {inv.exp ? dayTime(inv.exp.at) : 'NOT EXPORTED YET'}</Stat>
        <Stat label="Live minus exported" value={inv.exp ? money(diff) : '—'} tone={diff ? 'orange' : 'green'} vtone={diff ? 'orange' : undefined}>{inv.exp ? (diff ? 'the invoice changed after export' : 'no difference') : 'not exported yet'}</Stat>
        <Stat label="Changes after export" value={inv.exp ? after.length : '—'} tone={after.length ? 'orange' : 'green'}>{inv.exp ? 'actions since the export' : 'no export yet'}</Stat>
        <Stat label="Changes" value={changes} tone="blue">in {timeline.length} actions since {dayTime(timeline[0]?.at ?? NOW - DAY)}</Stat>
      </Stats>
      <div style={{ fontSize: 11, marginBottom: 10 }}>
        <A to={helperHref(h)}>helper {h}</A> · <A to="invoice-audit">these changes in the Money audit feed</A>
      </div>
      <div className="two">
        <BPanel title="Live vs exported" sub="helper invoice now − helper invoice at export">
          {inv.exp ? (
            <table className="t">
              <thead><tr><th>Field</th><th className="num">Exported</th><th className="num">Now</th><th className="num">Difference</th></tr></thead>
              <tbody>
                <tr><td>Hours</td><td className="num">{inv.exp.hours.toFixed(1)}</td><td className="num">{inv.live.hours.toFixed(1)}</td><td className={`num ${inv.changedAfter ? 'orange' : 'muted'}`}>{(inv.live.hours - inv.exp.hours).toFixed(1)}</td></tr>
                <tr><td>Visits</td><td className="num">{inv.exp.visits}</td><td className="num">{inv.live.visits}</td><td className={`num ${inv.changedAfter ? 'orange' : 'muted'}`}>{inv.live.visits - inv.exp.visits}</td></tr>
                <tr><td>Hours amount</td><td className="num">{money(inv.exp.amount)}</td><td className="num">{money(inv.live.amount)}</td><td className={`num ${inv.changedAfter ? 'orange' : 'muted'}`}>{money(diff)}</td></tr>
              </tbody>
            </table>
          ) : (
            <div className="empty">Not exported yet: the live invoice is all there is.</div>
          )}
        </BPanel>
        <BPanel title="The two invoices" sub="every field, side by side">
          <table className="t">
            <thead><tr><th>Field</th><th className="num">Live</th><th className="num">Exported</th></tr></thead>
            <tbody>
              {fields.map(([k, a, b]) => (
                <tr key={k}><td>{k}</td><td className="num mono">{a}</td><td className="num mono">{b}</td></tr>
              ))}
            </tbody>
          </table>
        </BPanel>
      </div>
      <BPanel title="Monthly visits" sub="per client, deleted included · where the hours come from">
        <table className="t">
          <thead><tr><th>Client</th><th>Monthly visit</th><th>Status</th><th className="num">Visits</th><th className="num">Hours</th><th className="num">Hours amount</th><th>Confirmed by</th><th>Deleted</th></tr></thead>
          <tbody>
            {inv.monthly.map((m) => (
              <tr key={m.id}>
                <td>client {m.client}</td>
                <td className="mono">{m.id}</td>
                <td className="mono">{m.status}</td>
                <td className="num">{m.visits}</td>
                <td className="num">{m.hours}</td>
                <td className="num mono">{money(m.hours * inv.live.rate)}</td>
                <td>{m.status === 'CONFIRMED' ? (month === THIS_MONTH ? 'helper' : who(STAFF[0])) : '—'}</td>
                <td>{m.deleted ? 'deleted' : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </BPanel>
      <BPanel title="Timeline" sub={`every change to this helper-month, oldest first · ${CAUSES.map((c) => `${c} ${timeline.filter((a) => a.cause === c).length}`).filter((x) => !x.endsWith(' 0')).join(' · ')}`}>
        {level >= 2 ? <Feed actions={timeline} /> : <div className="locked">The changes need c2 Telemetry. Switch clearance in the header to see them.</div>}
      </BPanel>
    </div>
  );
}
