// Writes fixtures/alerts.json (scripts/fixtures.ts): the 21 business alerts, their 26-week
// histories and the rows behind each count. Numbered in money-chain order, F1 first.
import { DAY, NOW, T, lastMonth, n0, rng } from '../../src/synthetic/core';
import type { Alert, Cell } from '../../src/model/alerts';

type Def = Omit<Alert, 'history' | 'state' | 'affected'>;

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

/** The rows behind the count, from the rule. `d.n` is the rule's first number (its seed). */
function affected(d: Def): Alert['affected'] {
  const r = rng(7000 + d.n);
  const n = Math.min(d.now, 400);
  const helper = (): Cell => ({ helper: r.int(3000, 24999) });
  const client = () => `client ${r.int(1000, 19999)}`;
  const t = (from: number, to: number) => NOW - r.int(from, to) * 60_000;
  const lm = T.month(lastMonth);
  const make = (cols: string[], row: (i: number) => Cell[]) => ({ cols, rows: Array.from({ length: n }, (_, i) => row(i)) });
  switch (d.kind) {
    case 'visit':
      return make(['Visit', 'Helper', 'Client', 'Start', 'End'], (i) => {
        const at = new Date(d.n === 6 ? NOW - (105 - (i / n) * 90) * DAY : t(60 * 24, 60 * 24 * 7));
        const s = new Date(at.getFullYear(), at.getMonth(), at.getDate(), r.int(8, 17), r.pick([0, 15, 30, 45])).getTime();
        const h = r.int(1, 4);
        return [String(410_000 + i * 97 + r.int(0, 90)), helper(), client(), T.dayHm(s), T.dayHm(s + h * 3_600_000)];
      });
    case 'month':
      return make(['Helper', 'Client', 'Month', 'Status', 'Visits'], () => [helper(), client(), lm, d.n === 9 ? 'EXPORTED' : d.n === 21 ? 'BILLED' : 'UNCONFIRMED', String(r.int(1, 14))]);
    case 'client':
      return make(['Client', 'Helper', 'Month', 'Detail'], () => [client(), helper(), d.window === 'this month' ? T.month(NOW) : lm, d.n === 14 ? `${r.int(21, 40)} h signed of ${r.int(12, 20)} h budget` : d.n === 8 ? 'no budget row' : `${r.int(2, 18)} visits, no invoice`]);
    case 'helper':
      return make(['Helper', 'Detail', 'Since'], () => [helper(), d.n === 5 ? 'payroll documents to-do open' : d.n === 10 ? 'contract expired' : d.n === 15 ? '2 exported pay rows' : d.n === 17 ? 'tax id unchecked' : 'email bounced', T.day(t(60 * 24 * 8, 60 * 24 * 60))]);
    case 'invoice':
      return make(['Invoice', 'Client', 'Amount', 'Date'], () => [`TL-${r.int(240000, 259999)}`, client(), `€${n0(r.int(80, 900))}.00`, T.day(t(60 * 24, 60 * 24 * 30))]);
    case 'request':
      return make(['Request', 'Client', 'Area', 'Waiting'], () => [`R-${r.int(60000, 79999)}`, client(), `${r.pick(['10', '12', '13', '20', '22', '40', '50', '60', '80'])}xxx`, `${r.int(11, 34)} days`]);
    case 'letter':
      return make(['Letter', 'Client', 'Sent', 'Status'], () => [`L-${r.int(900000, 999999)}`, client(), T.day(t(60 * 24 * 3, 60 * 24 * 7)), 'RETURNED']);
  }
}

const FLOW_ORDER = (f: string) => Number(f.slice(1));
const ordered = [...DEFS].sort((a, b) => FLOW_ORDER(a.flow) - FLOW_ORDER(b.flow) || a.n - b.n);

/** A rule's first number (the seed of its data, and what features.ts and flows.ts name) to its number on the pages. */
export const renumber = new Map(ordered.map((d, i) => [d.n, i + 1]));
export const nOf = (first: number) => renumber.get(first)!;

export const ALERTS: Alert[] = ordered.map((d) => ({ ...d, n: nOf(d.n), history: history(d), state: d.now > d.threshold ? 'firing' : 'ok', affected: affected(d) }));
