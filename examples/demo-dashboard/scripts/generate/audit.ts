// Writes fixtures/audit.json (scripts/fixtures.ts): the Money audit. Every change to visits,
// monthly visits and helper invoices over the last 24 hours, as the backend's change log records
// it (one action = one request or one job run), and each touched helper-month's invoice story.
// Months are written as an epoch time on the 15th; the app turns them into "12_2026" ids.
import { DAY, HOUR, MIN, NOW, T, rng } from '../../src/synthetic/core';
import type { ActionFx, Cause, InvoiceFx } from '../../src/model/audit';
import type { Sess } from '../../src/model/sessions';

/** Staff of the Tendlo office (fictional); names are c3. */
export const STAFF = ['Mara Lindqvist', 'Jonas Petrov', 'Ines Haddad', 'Tomas Brenner'];

const mid = (ms: number, back = 0) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth() - back, 15, 12).getTime();
};
const THIS_MONTH = mid(NOW);
const LAST_MONTH = mid(NOW, 1);
const eur = (v: number) => `${v < 0 ? '−' : ''}€${Math.abs(v).toFixed(2)}`;
/** A visit slot: a day around now, between 08:00 and 18:45, on a quarter hour. */
const daySlot = (r: ReturnType<typeof rng>, fromDay: number, toDay: number) => {
  const d = new Date(NOW + r.int(fromDay, toDay) * DAY);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), r.int(8, 17), r.pick([0, 15, 30, 45])).getTime();
};


const REPLAY_HELPER = 23376;

function build(sessions: Sess[]): ActionFx[] {
  const helperSessions = sessions.filter((s) => s.app === 'helper');
  const r = rng(424242);
  const pool = Array.from({ length: 70 }, () => r.int(3000, 24999));
  pool[0] = REPLAY_HELPER;
  const out: ActionFx[] = [];
  let visitId = 611_400;
  let monthlyId = 228_900;
  const touched: { helper: number; month: number }[] = [];
  // Activity per hour of the day (Berlin), the helpers' working day.
  const weight = (h: number) => (h < 6 ? 0.1 : h < 9 ? 0.6 : h < 13 ? 2.4 : h < 17 ? 2 : h < 21 ? 1 : 0.4);
  for (let back = 23; back >= 0; back--) {
    const hourStart = NOW - (back + 1) * HOUR;
    const h = new Date(hourStart + 30 * MIN).getHours();
    const n = Math.round(weight(h) * r.int(6, 9));
    const ats = Array.from({ length: n }, () => hourStart + r.int(0, 59) * MIN + r.int(0, 59) * 1000).sort((a, b) => a - b);
    for (const at of ats) {
      const helper = r.pick(pool);
      const late = r.chance(0.04);
      const month = late ? LAST_MONTH : THIS_MONTH;
      const sess = helper === REPLAY_HELPER ? sessions[0]!.id : r.pick(helperSessions).id;
      const start = daySlot(r, -4, 12);
      const hours = r.int(1, 4);
      const kind = r.next();
      const base = { id: out.length + 1, at, cause: 'Helper app' as Cause, actor: { helper }, status: 200, session: sess, trace: r.hex(32), late };
      if (kind < 0.3) {
        const id = String(++visitId);
        out.push({ ...base, title: `Created visit ${id}`, method: 'POST', path: '/v2/visits', records: [{ op: 'create', kind: 'visit', id, helper, month, changes: [{ k: 'start time', from: '', to: T.dayHm(start) }, { k: 'end time', from: '', to: T.dayHm(start + hours * HOUR) }, { k: 'bonus', from: '', to: eur(r.pick([0, 0, 0, 5])), money: true }, { k: 'status', from: '', to: 'PLANNED' }] }] });
      } else if (kind < 0.55) {
        const id = String(visitId - r.int(0, 3000));
        const rate = r.pick([14, 14.5, 15, 16]);
        out.push({ ...base, title: `Signed visit ${id}`, method: 'POST', path: `/v2/visits/${id}/signature`, records: [{ op: 'update', kind: 'visit', id, helper, month, changes: [{ k: 'status', from: 'PLANNED', to: 'CONFIRMED' }, { k: 'helper hourly rate', from: '∅', to: `${eur(rate)}/h`, money: true }] }] });
        touched.push({ helper, month });
      } else if (kind < 0.75) {
        const id = String(visitId - r.int(0, 5000));
        const s0 = daySlot(r, -2, 10);
        out.push({ ...base, title: `Updated visit ${id}`, method: 'PATCH', path: `/v2/visits/${id}`, records: [{ op: 'update', kind: 'visit', id, helper, month, changes: [{ k: 'end time', from: T.dayHm(s0 + 2 * HOUR), to: T.dayHm(s0 + (r.chance(0.5) ? 3 : 1) * HOUR) }] }] });
      } else if (kind < 0.88) {
        const id = String(visitId - r.int(0, 8000));
        const s0 = daySlot(r, -4, 8);
        out.push({ ...base, title: `Deleted visit ${id}`, method: 'DELETE', path: `/v2/visits/${id}`, records: [{ op: 'delete', kind: 'visit', id, helper, month, changes: [{ k: 'start time', from: T.dayHm(s0), to: '∅' }, { k: 'end time', from: T.dayHm(s0 + hours * HOUR), to: '∅' }, { k: 'status', from: 'PLANNED', to: '∅' }] }] });
        touched.push({ helper, month });
      } else if (kind < 0.96) {
        const id = String(++monthlyId);
        out.push({ ...base, title: `Created monthly visit ${id}`, method: 'POST', path: '/v2/months', records: [{ op: 'create', kind: 'monthly visit', id, helper, month, changes: [{ k: 'status', from: '', to: 'UNCONFIRMED' }, { k: 'is exported', from: '', to: 'false' }, { k: 'is billed', from: '', to: 'false' }] }] });
      } else {
        const id = String(monthlyId - r.int(0, 900));
        out.push({ ...base, title: `Confirmed monthly visit ${id}`, method: 'POST', path: `/v2/months/${id}/confirm`, records: [{ op: 'update', kind: 'monthly visit', id, helper, month: LAST_MONTH, changes: [{ k: 'status', from: 'UNCONFIRMED', to: 'CONFIRMED' }] }], late: true });
      }
    }
    // The office, now and then.
    if (h >= 9 && h <= 17 && r.chance(0.45)) {
      const staff = r.pick(STAFF);
      const helper = r.pick(pool);
      const id = String(visitId - r.int(0, 9000));
      const s0 = daySlot(r, -30, -3);
      out.push({ id: out.length + 1, at: hourStart + r.int(0, 59) * MIN, cause: 'Admin web', title: `Updated visit ${id}`, actor: { staff }, method: 'PATCH', path: `/v2/admin/visits/${id}`, status: 200, session: sessions.find((s) => s.app === 'admin')!.id, trace: r.hex(32), late: true, records: [{ op: 'update', kind: 'visit', id, helper, month: LAST_MONTH, changes: [{ k: 'end time', from: T.dayHm(s0 + 2 * HOUR), to: T.dayHm(s0 + 3 * HOUR) }, { k: 'status', from: 'PLANNED', to: 'CONFIRMED' }] }] });
      touched.push({ helper, month: LAST_MONTH });
    }
    // The invoice-totals refresh every 15 minutes picks up what the hour touched.
    for (let q = 0; q < 4; q++) {
      const at = hourStart + q * 15 * MIN + 4 * 1000;
      const batch = touched.splice(0, r.int(1, 3));
      if (!batch.length) continue;
      out.push({
        id: out.length + 1, at, cause: 'Recalculation', endpoint: 'job refresh-helper-pay-view', title: batch.length === 1 ? 'Recalculated an invoice' : `Recalculated ${batch.length} invoice totals`, trace: r.hex(32), late: batch.some((b) => b.month !== THIS_MONTH),
        records: batch.map((b) => {
          const v = r.int(1, 14);
          const d = r.chance(0.5) ? 1 : -1;
          return { op: 'update', kind: 'invoice totals', id: `${b.helper}-${b.month}`, helper: b.helper, month: b.month, changes: [{ k: 'total duration', from: (v * 2).toFixed(2), to: (v * 2 + d * 2).toFixed(2) }, { k: 'total visits', from: String(v), to: String(v + d) }, ...(r.chance(0.3) ? [{ k: 'total bonus amount', from: eur(v * 5), to: eur((v + d) * 5), money: true }] : [])] };
        }),
      });
    }
    // The ranking job, at the top of a few hours.
    if (h % 6 === 0) {
      const helper = r.pick(pool);
      out.push({ id: out.length + 1, at: hourStart + 41 * 1000, cause: 'Job', endpoint: 'job ranking-points', title: 'Ranking points applied', actor: { queue: 'ranking-points' }, trace: r.hex(32), late: false, records: [{ op: 'update', kind: 'invoice totals', id: `${helper}-${THIS_MONTH}`, helper, month: THIS_MONTH, changes: [{ k: 'rank', from: String(r.int(40, 90)), to: String(r.int(10, 39)) }, { k: 'prize amount', from: eur(0), to: eur(25), money: true }] }] });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}


/** Who ran the payroll export of last month, and when (the Export tab lists the same two). */
const EXPORTERS = [
  { by: STAFF[1]!, at: NOW - 4 * DAY - 3 * HOUR },
  { by: STAFF[3]!, at: NOW - 3 * DAY - 5 * HOUR },
];

/** One helper-month's invoice, live and as exported, from the helper id. */
function invoiceOf(helper: number, month: number): InvoiceFx {
  const r = rng(helper * 31 + new Date(month).getMonth() + 1 + new Date(month).getFullYear() * 100);
  const exported = month !== THIS_MONTH;
  const rate = r.pick([14, 14.5, 15, 16]);
  const visits = r.int(4, 22);
  const hours = Math.round(visits * r.int(15, 30)) / 10;
  const clients = r.int(1, 5);
  const bonus = r.pick([0, 0, 5, 10, 25]);
  const changedAfter = exported && r.chance(0.4);
  const live = { status: exported ? 'EXPORTED' : 'UNCONFIRMED', hours, rate, amount: hours * rate, visits, clients, bonus, boost: r.pick([0, 0, 12, 16]), rewards: 0, prize: 0 };
  const exp = exported ? { ...live, hours: changedAfter ? hours - 2 : hours, visits: changedAfter ? visits - 1 : visits, amount: (changedAfter ? hours - 2 : hours) * rate, ...EXPORTERS[r.chance(0.95) ? 0 : 1]! } : undefined;
  const monthly = Array.from({ length: clients }, () => {
    const v = r.int(0, 8);
    return { client: r.int(1000, 19999), id: r.int(200000, 228000), status: exported ? 'CONFIRMED' : r.pick(['UNCONFIRMED', 'UNCONFIRMED', 'CONFIRMED']), visits: v, hours: v * 2, deleted: r.chance(0.08) };
  });
  return { live, ...(exp ? { exp } : {}), monthly, changedAfter };
}

/** Older changes of one helper-month, before the 24 hours the feed holds. */
function older(helper: number, month: number): ActionFx[] {
  const r = rng(helper + 49);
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
    } satisfies ActionFx;
  });
}

export function auditFixture(sessions: Sess[]) {
  const actions = build(sessions);
  // The Export tab: 40 helpers of last month, the ones whose invoice changed after the export, and three payroll mismatches.
  const r = rng(991 * 7);
  const helpers = Array.from({ length: 40 }, () => r.int(3000, 24999)).sort((a, b) => a - b);
  const mismatches = helpers.slice(0, 3).map((helper) => ({ helper, diff: r.pick([-32, 16, 48.5]), status: r.pick(['ISSUE', 'ISSUE', 'RESOLVED']) }));
  const changed = helpers.filter((h) => invoiceOf(h, LAST_MONTH).changedAfter);
  // Every helper-month a page links to gets its story: the feed's, and the Export tab's.
  const pairs = new Map<string, { helper: number; month: number }>();
  for (const a of actions) for (const x of a.records) pairs.set(`${x.helper}/${x.month}`, { helper: x.helper, month: x.month });
  for (const helper of [...changed, ...mismatches.map((m) => m.helper)]) pairs.set(`${helper}/${LAST_MONTH}`, { helper, month: LAST_MONTH });
  const stories = [...pairs.values()].map(({ helper, month }) => ({ helper, month, invoice: invoiceOf(helper, month), older: older(helper, month) }));
  const failedJob = { at: NOW - 7 * HOUR - 12 * MIN, queue: 'transactional-mail', helper: actions[3]!.records[0]!.helper, trace: r.hex(32), endpoint: 'job transactional-mail', ms: 4120 };
  return { thisMonth: THIS_MONTH, lastMonth: LAST_MONTH, staff: STAFF, exporters: EXPORTERS, actions, stories, mismatches, changed, failedJob };
}
