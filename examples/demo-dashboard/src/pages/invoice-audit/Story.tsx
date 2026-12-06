import { NOW, dayTime } from '../../model/core';
import { ACTIONS, CAUSES, STAFF, THIS_MONTH, changesOf, eur, monthLabel, storyOf } from '../../model/audit';
import { A } from '../../router';
import { useClearance } from '../../ui';
import { BPanel, NotFound, Page, Tile, Tiles, helperHref } from '../business/parts';
import { Feed } from './Feed';

export function Story({ helper, month }: { helper: string; month: string }) {
  const level = useClearance();
  const h = Number(helper);
  const story = Number.isInteger(h) && /^\d{2}_\d{4}$/.test(month) ? storyOf(h, month) : undefined;
  if (!story) return <NotFound title="Money audit" what={`No invoice story for helper ${helper}, month ${month}.`} back="Money audit" backTo="invoice-audit" />;
  const inv = story.invoice;
  const recent = ACTIONS.filter((a) => a.records.some((r) => r.helper === h && r.month === month)).reverse();
  const timeline = [...story.older, ...recent];
  const changes = timeline.reduce((n, a) => n + changesOf(a), 0);
  const after = inv.exp ? timeline.filter((a) => a.at > inv.exp!.at) : [];
  const money = (v: number) => (level >= 4 ? eur(v) : '•••');
  const who = (s?: string) => (!s ? '—' : level >= 3 ? s : 'admin ••••');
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
  const dcls = `num ${inv.changedAfter ? 'orange' : 'muted'}`;
  const counts = CAUSES.map((c) => [c, timeline.filter((a) => a.cause === c).length] as const).filter(([, n]) => n > 0);

  return (
    <Page title={`Helper ${h} · ${monthLabel(month)}`} sub="The invoice as it is now, as it was exported to payroll, what differs, and every change that led there: who, through which request, and the recording." time={false}>
      <Tiles kind="top" fill>
        <Tile label="Status now" value={statusTxt}>exported: {inv.exp ? dayTime(inv.exp.at) : 'not exported yet'}</Tile>
        <Tile label="Live minus exported" value={inv.exp ? money(diff) : '—'} tone={diff ? 'orange' : 'green'} vtone={diff ? 'orange' : undefined}>
          {inv.exp ? (diff ? 'the invoice changed after export' : 'no difference') : 'not exported yet'}
        </Tile>
        <Tile label="Changes after export" value={inv.exp ? after.length : '—'} tone={after.length ? 'orange' : 'green'}>{inv.exp ? 'actions since the export' : 'no export yet'}</Tile>
        <Tile label="Changes" value={changes}>in {timeline.length} actions since {dayTime(timeline[0]?.at ?? NOW)}</Tile>
      </Tiles>
      <div className="s">
        <A to={helperHref(h)}>helper {h}</A> · <A to="invoice-audit">these changes in the Money audit feed</A>
      </div>
      <div className="two">
        <BPanel title="Live vs exported" sub="helper invoice now − helper invoice at export">
          {inv.exp ? (
            <table className="bt">
              <thead><tr><th>Field</th><th className="num">Exported</th><th className="num">Now</th><th className="num">Difference</th></tr></thead>
              <tbody>
                <tr><td>Hours</td><td className="num">{inv.exp.hours.toFixed(1)}</td><td className="num">{inv.live.hours.toFixed(1)}</td><td className={dcls}>{(inv.live.hours - inv.exp.hours).toFixed(1)}</td></tr>
                <tr><td>Visits</td><td className="num">{inv.exp.visits}</td><td className="num">{inv.live.visits}</td><td className={dcls}>{inv.live.visits - inv.exp.visits}</td></tr>
                <tr><td>Hours amount</td><td className="num">{money(inv.exp.amount)}</td><td className="num">{money(inv.live.amount)}</td><td className={dcls}>{money(diff)}</td></tr>
              </tbody>
            </table>
          ) : (
            <div className="empty">Not exported yet: the live invoice is all there is.</div>
          )}
        </BPanel>
        <BPanel title="The two invoices" sub="every field, side by side">
          <table className="bt">
            <thead><tr><th>Field</th><th className="num">Live</th><th className="num">Exported</th></tr></thead>
            <tbody>
              {fields.map(([k, a, b]) => (
                <tr key={k}><td>{k}</td><td className="num">{a}</td><td className="num">{b}</td></tr>
              ))}
            </tbody>
          </table>
        </BPanel>
      </div>
      <BPanel title="Monthly visits" sub="per client, deleted included · where the hours come from">
        <table className="bt">
          <thead><tr><th>Client</th><th>Monthly visit</th><th>Status</th><th className="num">Visits</th><th className="num">Hours</th><th className="num">Hours amount</th><th>Confirmed by</th><th>Deleted</th></tr></thead>
          <tbody>
            {inv.monthly.map((m) => (
              <tr key={m.id}>
                <td>client {m.client}</td>
                <td>{m.id}</td>
                <td>{m.status}</td>
                <td className="num">{m.visits}</td>
                <td className="num">{m.hours}</td>
                <td className="num">{money(m.hours * inv.live.rate)}</td>
                <td>{m.status === 'CONFIRMED' ? (month === THIS_MONTH ? 'helper' : who(STAFF[0])) : '—'}</td>
                <td>{m.deleted ? 'deleted' : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </BPanel>
      <BPanel title="Timeline" sub="every change to this helper-month, oldest first" end={<span className="s muted">{counts.map(([c, n]) => `${c} ${n}`).join(' · ')}</span>}>
        {level >= 2 ? <Feed actions={timeline} /> : <div className="locked">The changes need c2 Telemetry. Switch clearance in the header to see them.</div>}
      </BPanel>
    </Page>
  );
}
