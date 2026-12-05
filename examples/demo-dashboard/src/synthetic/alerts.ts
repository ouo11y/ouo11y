// The 21 business alerts: outcomes of the money chain that should exist but do not. The Overview,
// the Flows, the Features and the Business alerts pages all read this one list.
import { DAY, NOW, day, rng } from './core';

export type AlertState = 'firing' | 'watch' | 'ok';
/** What one affected row is: decides the columns of "Who is affected". */
export type AffectedKind = 'visit' | 'month' | 'client' | 'helper' | 'invoice' | 'request' | 'letter';
export type Owner = 'Backend' | 'Billing' | 'Helper support' | 'Matching ops' | 'Mobile' | 'Payroll';
export const OWNERS: Owner[] = ['Backend', 'Billing', 'Helper support', 'Matching ops', 'Mobile', 'Payroll'];

export interface Alert {
  n: number;
  name: string;
  /** The missing outcome, in one line. */
  about: string;
  /** Feature id (features.ts). */
  feature: string;
  flow: string;
  now: number;
  unit: string;
  window: string;
  /** Fires when now > threshold. */
  threshold: number;
  owner: Owner;
  kind: AffectedKind;
  /** Extra count under "Now", e.g. "69 helpers · 87 clients". */
  extra?: string;
  /** Weeks in a row above the threshold, up to 26. */
  weeks: number;
  /** The rule re-run as of each of the last 26 weeks, oldest first; the last is now. */
  history: number[];
  state: AlertState;
  /** The routes that make or fix this outcome ("METHOD /path"). */
  routes: string[];
  sql: string;
}

type Def = Omit<Alert, 'history' | 'state'>;

const DEFS: Def[] = [
  { n: 1, name: 'Confirmed month, no invoice', about: 'Client with visits and a fully confirmed month, but no invoice', feature: 'client-invoices', flow: 'F3', now: 61, unit: 'clients', window: 'last month', threshold: 0, owner: 'Billing', kind: 'client', extra: '61 clients · 58 helpers', weeks: 26, routes: ['POST /v2/admin/invoices/calculate', 'GET /v2/admin/invoices'], sql: 'client_months m\n  join months_confirmed c using (client_id, month)\n  left join client_invoices i using (client_id, month)\nwhere m.month = :last_month and i.id is null' },
  { n: 2, name: 'Letters returned by the post', about: 'Invoice letter returned to sender as undeliverable', feature: 'client-invoices', flow: 'F3', now: 6, unit: 'letters', window: '7 days', threshold: 0, owner: 'Billing', kind: 'letter', weeks: 4, routes: ['GET /v2/admin/letters/failed'], sql: "letters\nwhere status = 'RETURNED' and returned_at > now() - interval '7 days'" },
  { n: 3, name: 'Months unconfirmed after month end', about: 'Helper × client months still unconfirmed after the 3rd', feature: 'confirm-my-month', flow: 'F2', now: 164, unit: 'months', window: 'last month', threshold: 50, owner: 'Billing', kind: 'month', extra: '141 with consent · 112 helpers', weeks: 5, routes: ['POST /v2/months/{id}/confirm', 'GET /v2/helpers/{id}/months/current'], sql: "helper_client_months\nwhere month = :last_month and status = 'UNCONFIRMED'\n  and current_date > date_trunc('month', current_date) + interval '2 days'" },
  { n: 4, name: 'Confirm-All can never confirm', about: 'Months the Confirm-All run skips every time: the pay month is already exported', feature: 'confirm-all', flow: 'F2', now: 14, unit: 'months', window: 'all runs', threshold: 0, owner: 'Billing', kind: 'month', weeks: 18, routes: ['POST /v2/admin/month-close/confirm-all'], sql: "confirm_all_items\nwhere result = 'SKIPPED_EXPORTED'\ngroup by helper_id, client_id, month" },
  { n: 5, name: 'Payroll documents to-do overdue', about: 'Payroll-document to-do open for more than 7 days', feature: 'payroll-run', flow: 'F4', now: 1207, unit: 'to-dos', window: '7 days open', threshold: 500, owner: 'Helper support', kind: 'helper', weeks: 5, routes: ['GET /v2/documents/helper'], sql: "helper_todos\nwhere type = 'PAYROLL_DOCUMENTS' and done_at is null\n  and created_at < now() - interval '7 days'" },
  { n: 6, name: 'Visits ended, never signed', about: 'Visits ended more than 14 days ago and never signed', feature: 'sign-a-visit', flow: 'F1', now: 83, unit: 'visits', window: '14 days', threshold: 0, owner: 'Helper support', kind: 'visit', extra: '52 helpers · 64 clients', weeks: 26, routes: ['POST /v2/visits/{id}/signature', 'GET /v2/visits/open-reports', 'PATCH /v2/admin/visits/{id}'], sql: "visits\nwhere status = 'PLANNED' and ends_at < now() - interval '14 days'\n  and ends_at > now() - interval '106 days' and deleted_at is null" },
  { n: 7, name: 'Requests unmatched over 10 days', about: 'Client request still waiting for a helper after 10 days', feature: 'matching', flow: 'F5', now: 94, unit: 'requests', window: '10 days', threshold: 50, owner: 'Matching ops', kind: 'request', weeks: 3, routes: ['GET /v2/invitations/helper/pending', 'POST /v2/invitations/{id}/accept'], sql: "client_requests\nwhere status = 'PENDING' and created_at < now() - interval '10 days'" },
  { n: 8, name: 'Budget rows missing for active clients', about: 'Active client without a budget-hours row this month', feature: 'budget-hours', flow: 'F6', now: 212, unit: 'clients', window: 'this month', threshold: 0, owner: 'Backend', kind: 'client', weeks: 5, routes: ['GET /v2/helpers/{id}/budget'], sql: "clients c\n  left join budget_hours b on b.client_id = c.id and b.month = :this_month\nwhere c.status = 'ACTIVE' and b.id is null" },
  { n: 9, name: 'Exported pay, never billed', about: 'Helper month exported to payroll, never billed', feature: 'payroll-run', flow: 'F4', now: 74, unit: 'months', window: 'last month', threshold: 0, owner: 'Payroll', kind: 'month', weeks: 2, routes: ['POST /v2/admin/payroll/export', 'GET /v2/admin/payroll/runs'], sql: "helper_invoices\nwhere month = :last_month and status = 'EXPORTED' and billed_at is null" },
  { n: 10, name: 'Helpers without a valid contract', about: 'Active helper whose contract is missing or expired', feature: 'onboarding', flow: 'F7', now: 31, unit: 'helpers', window: 'now', threshold: 0, owner: 'Helper support', kind: 'helper', weeks: 9, routes: ['PATCH /v2/onboarding/step', 'GET /v2/admin/onboarding'], sql: "helpers h\n  left join contracts c on c.helper_id = h.id and c.valid_to >= current_date\nwhere h.status = 'ACTIVE' and c.id is null" },
  { n: 11, name: 'Signatures without GPS fix', about: 'Signed visit with no location from the phone', feature: 'sign-a-visit', flow: 'F1', now: 418, unit: 'visits', window: '7 days', threshold: 250, owner: 'Mobile', kind: 'visit', weeks: 12, routes: ['POST /v2/visits/{id}/signature'], sql: "visits\nwhere status = 'CONFIRMED' and signed_lat is null\n  and signed_at > now() - interval '7 days'" },
  { n: 12, name: 'Invoices without a payment method', about: 'Client invoice with no debit mandate and no transfer details', feature: 'client-invoices', flow: 'F3', now: 23, unit: 'invoices', window: 'last month', threshold: 0, owner: 'Billing', kind: 'invoice', weeks: 26, routes: ['GET /v2/admin/invoices'], sql: 'client_invoices i\n  join clients c on c.id = i.client_id\nwhere i.month = :last_month and c.mandate_id is null and c.iban is null' },
  { n: 13, name: 'Duplicate visits on one slot', about: 'Two visits of one helper on overlapping times', feature: 'plan-visits', flow: 'F1', now: 9, unit: 'visits', window: '7 days', threshold: 0, owner: 'Backend', kind: 'visit', weeks: 3, routes: ['POST /v2/visits', 'PATCH /v2/visits/{id}'], sql: 'visits a join visits b\n  on a.helper_id = b.helper_id and a.id < b.id\n  and tstzrange(a.starts_at, a.ends_at) && tstzrange(b.starts_at, b.ends_at)' },
  { n: 14, name: 'Clients over their budget', about: 'Client whose signed hours passed their budget hours', feature: 'budget-hours', flow: 'F6', now: 47, unit: 'clients', window: 'this month', threshold: 20, owner: 'Billing', kind: 'client', weeks: 7, routes: ['GET /v2/helpers/{id}/budget'], sql: 'budget_hours b\n  join signed_hours s using (client_id, month)\nwhere b.month = :this_month and s.hours > b.hours' },
  { n: 15, name: 'Helpers paid twice in one month', about: 'Two exported pay rows for one helper month', feature: 'payroll-run', flow: 'F4', now: 2, unit: 'helpers', window: 'last month', threshold: 0, owner: 'Payroll', kind: 'helper', weeks: 1, routes: ['POST /v2/admin/payroll/export'], sql: "payroll_rows\nwhere month = :last_month\ngroup by helper_id having count(*) > 1" },
  { n: 16, name: 'Credit notes not sent', about: 'Credit note created, never emailed or posted', feature: 'client-invoices', flow: 'F3', now: 5, unit: 'credit notes', window: '30 days', threshold: 0, owner: 'Billing', kind: 'invoice', weeks: 6, routes: ['POST /v2/admin/invoices/{id}/send'], sql: "credit_notes\nwhere sent_at is null and created_at > now() - interval '30 days'" },
  { n: 17, name: 'Helper tax ids unchecked', about: 'New helper whose tax id was never checked', feature: 'onboarding', flow: 'F7', now: 12, unit: 'helpers', window: 'now', threshold: 20, owner: 'Helper support', kind: 'helper', weeks: 0, routes: ['GET /v2/admin/onboarding'], sql: "helpers\nwhere status = 'ONBOARDED' and tax_id_checked_at is null" },
  { n: 18, name: 'Rejected direct debits not retried', about: 'Direct debit returned by the bank, no retry and no reminder', feature: 'collections', flow: 'F3', now: 0, unit: 'debits', window: '30 days', threshold: 0, owner: 'Billing', kind: 'invoice', weeks: 0, routes: ['POST /v2/admin/direct-debits/retry'], sql: "direct_debits\nwhere status = 'RETURNED' and retried_at is null and reminded_at is null\n  and returned_at > now() - interval '30 days'" },
  { n: 19, name: 'Visit reports missing after 48 h', about: 'Signed visit without a report 48 hours later', feature: 'visit-report', flow: 'F1', now: 37, unit: 'visits', window: '48 hours', threshold: 25, owner: 'Helper support', kind: 'visit', weeks: 3, routes: ['GET /v2/visits/open-reports', 'PATCH /v2/visits/{id}/report'], sql: "visits v left join visit_reports r on r.visit_id = v.id\nwhere v.status = 'CONFIRMED' and r.id is null\n  and v.signed_at < now() - interval '48 hours'" },
  { n: 20, name: 'Month-close mails not delivered', about: 'Month-close reminder email dropped or bounced', feature: 'confirm-my-month', flow: 'F2', now: 0, unit: 'emails', window: 'this month', threshold: 0, owner: 'Backend', kind: 'helper', weeks: 0, routes: [], sql: "email_events\nwhere template = 'month-close-reminder' and event in ('dropped', 'bounce')\n  and created_at >= date_trunc('month', now())" },
  { n: 21, name: 'Payslips not generated', about: 'Billed helper month with no payslip PDF', feature: 'payslips', flow: 'F4', now: 3, unit: 'months', window: 'last month', threshold: 0, owner: 'Payroll', kind: 'month', weeks: 26, routes: ['GET /v2/helpers/{id}/payslips'], sql: "helper_invoices i left join documents d\n  on d.helper_id = i.helper_id and d.month = i.month and d.type = 'PAYSLIP'\nwhere i.status = 'BILLED' and d.id is null" },
];

function history(d: Def): number[] {
  const r = rng(900 + d.n);
  const t = d.threshold;
  const top = Math.max(d.now, t, 4);
  return Array.from({ length: 26 }, (_, i) => {
    if (i === 25) return d.now;
    const above = i >= 26 - d.weeks;
    if (above) return t + 1 + Math.round(r.next() * Math.max(2, top * 1.6 - t));
    // Below the line, with an odd spike for rules that fired a while back.
    if (d.weeks === 0 && t === 0 && r.chance(0.15)) return r.int(1, 4);
    return t === 0 ? 0 : Math.round(r.next() * t);
  });
}

export const ALERTS: Alert[] = DEFS.map((d) => ({ ...d, history: history(d), state: d.now > d.threshold ? 'firing' : 'ok' }));

export const alertOf = (n: number | string) => ALERTS.find((a) => a.n === Number(n));

const WEEK = 7 * DAY;
/** "since" for a rule: the week it crossed the line, or "before …" when it was above all 26. */
export function sinceOf(a: Alert): { text: string; sub: string } {
  if (a.state !== 'firing') {
    const fired = a.history.filter((v) => v > a.threshold).length;
    return { text: 'not firing', sub: fired ? `fired in ${fired} of 26 weeks` : 'not once in 26 weeks' };
  }
  if (a.weeks >= 26) return { text: `before ${day(NOW - 25 * WEEK)} ${new Date(NOW - 25 * WEEK).getFullYear()}`, sub: 'every one of the 26 weeks shown' };
  const at = NOW - (a.weeks - 1) * WEEK;
  return { text: `${day(at)} ${new Date(at).getFullYear()}`, sub: a.weeks === 1 ? 'this week' : `${a.weeks} weeks in a row` };
}

/** "> 0", "> 50" */
export const thresholdText = (a: Alert) => `> ${a.threshold.toLocaleString('en-US')}`;
/** How far over: "+61" or "3.3× the threshold". */
export function overText(a: Alert): string {
  if (a.state !== 'firing') return '';
  if (a.threshold === 0) return `+${a.now.toLocaleString('en-US')}`;
  return `${(a.now / a.threshold).toFixed(1)}× the threshold`;
}
