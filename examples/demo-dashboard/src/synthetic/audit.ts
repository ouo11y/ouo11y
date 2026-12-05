// The Money audit: every change to visits, monthly visits and helper invoices over the last 24
// hours, as the backend's change log records it (one action = one request or one job run).
import { DAY, HOUR, MIN, NOW, rng } from './core';
import { SESSIONS } from './sessions';

export type Cause = 'Helper app' | 'Admin web' | 'Job' | 'Recalculation';
export const CAUSES: Cause[] = ['Admin web', 'Helper app', 'Job', 'Recalculation'];
export const CAUSE_COLOR: Record<Cause, string> = { 'Admin web': '#b877d9', 'Helper app': '#6e9fff', Job: '#ff5286', Recalculation: '#6ccf8e' };
export const causeClass = (c: Cause) => (c === 'Helper app' ? 'helper' : c === 'Admin web' ? 'admin' : c === 'Job' ? 'job' : 'recalc');

export type Kind = 'visit' | 'monthly visit' | 'invoice totals' | 'helper';
/** A field change; `money` hides the values below c4. */
export interface Change {
  k: string;
  from: string;
  to: string;
  money?: boolean;
}
export interface Record_ {
  op: 'create' | 'update' | 'delete';
  kind: Kind;
  id: string;
  helper: number;
  month: string; // "12_2026"
  changes: Change[];
}
export interface Action {
  id: number;
  at: number;
  cause: Cause;
  title: string;
  /** Who: a helper id (the app), a staff member (admin web), or the job's queue. */
  actor?: { helper?: number; staff?: string; queue?: string };
  method?: string;
  path?: string;
  status?: number;
  session?: string;
  trace: string;
  records: Record_[];
  late: boolean;
}

/** Staff of the Tendlo office (fictional); names are c3. */
export const STAFF = ['Mara Lindqvist', 'Jonas Petrov', 'Ines Haddad', 'Tomas Brenner'];

const monthId = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getMonth() + 1).padStart(2, '0')}_${d.getFullYear()}`;
};
export const THIS_MONTH = monthId(NOW);
export const LAST_MONTH = (() => {
  const d = new Date(NOW);
  return monthId(new Date(d.getFullYear(), d.getMonth() - 1, 15).getTime());
})();
const MF = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' });
/** "12_2026" → "Dec 2026" */
export const monthLabel = (m: string) => {
  const [mm, yy] = m.split('_').map(Number);
  return MF.format(new Date(yy!, mm! - 1, 15));
};

const HM = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const slot = (ms: number) => HM.format(ms).replace(' at', ',');
export const eur = (v: number) => `${v < 0 ? '−' : ''}€${Math.abs(v).toFixed(2)}`;
/** A visit slot: a day around now, between 08:00 and 18:45, on a quarter hour. */
const daySlot = (r: ReturnType<typeof rng>, fromDay: number, toDay: number) => {
  const d = new Date(NOW + r.int(fromDay, toDay) * DAY);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), r.int(8, 17), r.pick([0, 15, 30, 45])).getTime();
};

const helperSessions = SESSIONS.filter((s) => s.app === 'helper');
const REPLAY_HELPER = 23376;

function build(): Action[] {
  const r = rng(424242);
  const pool = Array.from({ length: 70 }, () => r.int(3000, 24999));
  pool[0] = REPLAY_HELPER;
  const out: Action[] = [];
  let visitId = 611_400;
  let monthlyId = 228_900;
  const touched: { helper: number; month: string }[] = [];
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
      const sess = helper === REPLAY_HELPER ? SESSIONS[0]!.id : r.pick(helperSessions).id;
      const start = daySlot(r, -4, 12);
      const hours = r.int(1, 4);
      const kind = r.next();
      const base = { id: out.length + 1, at, cause: 'Helper app' as Cause, actor: { helper }, status: 200, session: sess, trace: r.hex(32), late };
      if (kind < 0.3) {
        const id = String(++visitId);
        out.push({ ...base, title: `Created visit ${id}`, method: 'POST', path: '/v2/visits', records: [{ op: 'create', kind: 'visit', id, helper, month, changes: [{ k: 'start time', from: '', to: slot(start) }, { k: 'end time', from: '', to: slot(start + hours * HOUR) }, { k: 'bonus', from: '', to: eur(r.pick([0, 0, 0, 5])), money: true }, { k: 'status', from: '', to: 'PLANNED' }] }] });
      } else if (kind < 0.55) {
        const id = String(visitId - r.int(0, 3000));
        const rate = r.pick([14, 14.5, 15, 16]);
        out.push({ ...base, title: `Signed visit ${id}`, method: 'POST', path: `/v2/visits/${id}/signature`, records: [{ op: 'update', kind: 'visit', id, helper, month, changes: [{ k: 'status', from: 'PLANNED', to: 'CONFIRMED' }, { k: 'helper hourly rate', from: '∅', to: `${eur(rate)}/h`, money: true }] }] });
        touched.push({ helper, month });
      } else if (kind < 0.75) {
        const id = String(visitId - r.int(0, 5000));
        const s0 = daySlot(r, -2, 10);
        out.push({ ...base, title: `Updated visit ${id}`, method: 'PATCH', path: `/v2/visits/${id}`, records: [{ op: 'update', kind: 'visit', id, helper, month, changes: [{ k: 'end time', from: slot(s0 + 2 * HOUR), to: slot(s0 + (r.chance(0.5) ? 3 : 1) * HOUR) }] }] });
      } else if (kind < 0.88) {
        const id = String(visitId - r.int(0, 8000));
        const s0 = daySlot(r, -4, 8);
        out.push({ ...base, title: `Deleted visit ${id}`, method: 'DELETE', path: `/v2/visits/${id}`, records: [{ op: 'delete', kind: 'visit', id, helper, month, changes: [{ k: 'start time', from: slot(s0), to: '∅' }, { k: 'end time', from: slot(s0 + hours * HOUR), to: '∅' }, { k: 'status', from: 'PLANNED', to: '∅' }] }] });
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
      out.push({ id: out.length + 1, at: hourStart + r.int(0, 59) * MIN, cause: 'Admin web', title: `Updated visit ${id}`, actor: { staff }, method: 'PATCH', path: `/v2/admin/visits/${id}`, status: 200, session: SESSIONS[4]!.id, trace: r.hex(32), late: true, records: [{ op: 'update', kind: 'visit', id, helper, month: LAST_MONTH, changes: [{ k: 'end time', from: slot(s0 + 2 * HOUR), to: slot(s0 + 3 * HOUR) }, { k: 'status', from: 'PLANNED', to: 'CONFIRMED' }] }] });
      touched.push({ helper, month: LAST_MONTH });
    }
    // The invoice-totals refresh every 15 minutes picks up what the hour touched.
    for (let q = 0; q < 4; q++) {
      const at = hourStart + q * 15 * MIN + 4 * 1000;
      const batch = touched.splice(0, r.int(1, 3));
      if (!batch.length) continue;
      out.push({
        id: out.length + 1, at, cause: 'Recalculation', title: batch.length === 1 ? 'Recalculated an invoice' : `Recalculated ${batch.length} invoice totals`, trace: r.hex(32), late: batch.some((b) => b.month !== THIS_MONTH),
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
      out.push({ id: out.length + 1, at: hourStart + 41 * 1000, cause: 'Job', title: 'Ranking points applied', actor: { queue: 'ranking-points' }, trace: r.hex(32), late: false, records: [{ op: 'update', kind: 'invoice totals', id: `${helper}-${THIS_MONTH}`, helper, month: THIS_MONTH, changes: [{ k: 'rank', from: String(r.int(40, 90)), to: String(r.int(10, 39)) }, { k: 'prize amount', from: eur(0), to: eur(25), money: true }] }] });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

export const ACTIONS = build();
export const changesOf = (a: Action) => a.records.reduce((n, r) => n + r.changes.length, 0);

/** The helper-months refreshed most often. */
export const RECALC_TOP = (() => {
  const m = new Map<string, { helper: number; month: string; n: number }>();
  for (const a of ACTIONS)
    if (a.cause === 'Recalculation')
      for (const r of a.records) {
        const k = `${r.helper}/${r.month}`;
        const e = m.get(k) ?? { helper: r.helper, month: r.month, n: 0 };
        e.n++;
        m.set(k, e);
      }
  return [...m.values()].sort((a, b) => b.n - a.n || a.helper - b.helper).slice(0, 10);
})();

/** Per-hour counts by cause, oldest first, for the charts. */
export function perHour(filter: (a: Action) => boolean = () => true) {
  return CAUSES.map((c) => ({
    name: c,
    color: CAUSE_COLOR[c],
    values: Array.from({ length: 24 }, (_, i) => {
      const from = NOW - (24 - i) * HOUR;
      return ACTIONS.filter((a) => a.cause === c && a.at >= from && a.at < from + HOUR && filter(a)).reduce((n, a) => n + changesOf(a), 0);
    }),
  })).filter((s) => s.values.some((v) => v > 0));
}

/** Who ran the payroll export of last month, and when (the Export tab lists the same two). */
export const EXPORTERS = [
  { by: STAFF[1]!, at: NOW - 4 * DAY - 3 * HOUR },
  { by: STAFF[3]!, at: NOW - 3 * DAY - 5 * HOUR },
];

/** One helper-month's invoice, live and as exported, from the helper id: the same on every load. */
export function invoiceOf(helper: number, month: string) {
  const r = rng(helper * 31 + Number(month.replace('_', '')));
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
  return { live, exp, monthly, changedAfter };
}

/** The office's writes through the admin web over the last 24 hours. */
export const ADMIN_WRITES = ACTIONS.filter((a) => a.cause === 'Admin web').map((a) => ({
  at: a.at,
  staff: a.actor!.staff!,
  endpoint: `${a.method} ${a.path!.replace(/\d{5,}/, '{id}')}`,
  body: JSON.stringify({ endsAt: a.records[0]!.changes[0]!.to, status: 'CONFIRMED', reason: 'signature on paper', helperId: a.records[0]!.helper }),
  trace: a.trace,
}));
