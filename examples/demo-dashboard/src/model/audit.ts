// The Money audit, from fixtures/audit.json (scripts/generate/audit.ts): every change to visits,
// monthly visits and helper invoices over the last 24 hours, as the backend's change log records
// it (one action = one request or one job run), and the invoice story of each touched helper-month.
import fx from '../../fixtures/audit.json';
import { shiftTimes } from '../shift';
import { HOUR, NOW } from './core';

export type Cause = 'Helper app' | 'Admin web' | 'Job' | 'Recalculation';
export const CAUSES: Cause[] = ['Admin web', 'Helper app', 'Job', 'Recalculation'];
export const CAUSE_COLOR: Record<Cause, string> = { 'Admin web': '#b877d9', 'Helper app': '#6e9fff', Job: '#ff5286', Recalculation: '#6ccf8e' };
export const causeTone = (c: Cause) => (c === 'Helper app' ? 'blue' : c === 'Admin web' ? 'purple' : c === 'Job' ? 'red' : 'green');

export type Kind = 'visit' | 'monthly visit' | 'invoice totals' | 'helper';
/** A field change; `money` hides the values below c4. */
export interface Change {
  k: string;
  from: string;
  to: string;
  money?: boolean;
}
interface RecordOf<M> {
  op: 'create' | 'update' | 'delete';
  kind: Kind;
  id: string;
  helper: number;
  /** "12_2026" in the app; an epoch time on the 15th in the fixture. */
  month: M;
  changes: Change[];
}
interface ActionOf<M> {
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
  /** The trace's name in Explore, for a job run. */
  endpoint?: string;
  records: RecordOf<M>[];
  late: boolean;
}
export type Record_ = RecordOf<string>;
export type Action = ActionOf<string>;
export type ActionFx = ActionOf<number>;

interface Invoice {
  status: string;
  hours: number;
  rate: number;
  amount: number;
  visits: number;
  clients: number;
  bonus: number;
  boost: number;
  rewards: number;
  prize: number;
}
export interface InvoiceFx {
  live: Invoice;
  exp?: Invoice & { by: string; at: number };
  monthly: { client: number; id: number; status: string; visits: number; hours: number; deleted: boolean }[];
  changedAfter: boolean;
}

interface Fixture {
  generatedAt: number;
  thisMonth: number;
  lastMonth: number;
  staff: string[];
  exporters: { by: string; at: number }[];
  actions: ActionFx[];
  stories: { helper: number; month: number; invoice: InvoiceFx; older: ActionFx[] }[];
  mismatches: { helper: number; diff: number; status: string }[];
  changed: number[];
  failedJob: { at: number; queue: string; helper: number; trace: string; endpoint: string; ms: number };
}
const data = shiftTimes(fx as unknown as Fixture);

/** An epoch time to the app's month id: "12_2026". */
const monthId = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getMonth() + 1).padStart(2, '0')}_${d.getFullYear()}`;
};
const toApp = (a: ActionFx): Action => ({ ...a, records: a.records.map((r) => ({ ...r, month: monthId(r.month) })) });

export const THIS_MONTH = monthId(data.thisMonth);
export const LAST_MONTH = monthId(data.lastMonth);
export const STAFF = data.staff;
export const EXPORTERS = data.exporters;
export const ACTIONS: Action[] = data.actions.map(toApp);
export const MISMATCHES = data.mismatches;
export const FAILED_JOB = data.failedJob;

const MF = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' });
/** "12_2026" → "Dec 2026" */
export const monthLabel = (m: string) => {
  const [mm, yy] = m.split('_').map(Number);
  return MF.format(new Date(yy!, mm! - 1, 15));
};
export const eur = (v: number) => `${v < 0 ? '−' : ''}€${Math.abs(v).toFixed(2)}`;
export const changesOf = (a: Action) => a.records.reduce((n, r) => n + r.changes.length, 0);

const STORIES = new Map(data.stories.map((s) => [`${s.helper}/${monthId(s.month)}`, { invoice: s.invoice, older: s.older.map(toApp) }]));
/** One helper-month's invoice and its changes before the feed's 24 hours; none for a helper-month no page links to. */
export const storyOf = (helper: number, month: string) => STORIES.get(`${helper}/${month}`);
/** Helpers of last month whose invoice changed after the export. */
export const CHANGED_AFTER_EXPORT = data.changed.map((h) => ({ h, inv: storyOf(h, LAST_MONTH)!.invoice }));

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

/** The office's writes through the admin web over the last 24 hours. */
export const ADMIN_WRITES = ACTIONS.filter((a) => a.cause === 'Admin web').map((a) => ({
  at: a.at,
  staff: a.actor!.staff!,
  endpoint: `${a.method} ${a.path!.replace(/\d{5,}/, '{id}')}`,
  body: JSON.stringify({ endsAt: a.records[0]!.changes[0]!.to, status: 'CONFIRMED', reason: 'signature on paper', helperId: a.records[0]!.helper }),
  trace: a.trace,
}));
