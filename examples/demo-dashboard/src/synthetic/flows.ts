// Tendlo's nine business flows in money-chain order. The six on the Overview's money chain carry
// its numbers (F1 18,342 signed visits, F2 96.4 %, F3 6,904 invoices, ...).
import { ALERTS, type Alert } from './alerts';
import { NOW } from './core';
import { FEATURES, apiOf, routesOf, verdictOf, type Api, type Feature, type Health } from './features';

export interface Kpi {
  label: string;
  value: string;
  sub: string;
  /** A tile backed by a business alert: links to it and shows its state. */
  alert?: number;
}

export interface FunnelStep {
  label: string;
  /** The route that makes the step, or a column that records it. */
  route?: string;
  column?: string;
  n: number;
}

export interface FlowDef {
  id: string; // F1
  n: string; // 2.1
  title: string;
  name: string;
  question: string;
  about: string;
  path: string;
  now: { v: string; unit: string; sub: string };
  kpis: Kpi[];
  trend?: { title: string; values: number[] };
  funnel?: { steps: FunnelStep[]; note?: string };
  /** Business numbers per month for the "6 months" column (oldest first); none for weekly-only flows. */
  sixMonths?: number[];
}

export const FLOWS: FlowDef[] = [
  {
    id: 'F1', n: '2.1', title: 'Visits & signatures', name: 'Visit capture and client signature',
    question: 'Are visits being signed, and what is lost on the way?',
    about: "The helper is in the client's home; the client signs on the helper's phone. Every signed visit is revenue (the client invoice) and pay (the helper's hours).",
    path: 'Helper app → POST /v2/visits/{id}/signature → visit report',
    now: { v: '99.1 %', unit: 'signed visits', sub: '18,342 of 18,507 planned, last full month' },
    kpis: [
      { label: 'Signed visits', value: '18,342', sub: '99.1 % of planned · 3,104 helpers · 6,512 clients' },
      { label: 'Never signed, ended > 14 d', value: '83', sub: '52 helpers · 64 clients', alert: 6 },
      { label: 'Visit reports', value: '79.7 %', sub: 'of signed visits' },
      { label: 'Signed without GPS, 7 d', value: '418', sub: '2.3 % of signatures', alert: 11 },
      { label: 'Reports missing after 48 h', value: '37', sub: 'over a threshold of 25', alert: 19 },
    ],
    trend: { title: 'signed visits per month', values: [16904, 15711, 15388, 16820, 17633, 18342] },
    funnel: {
      steps: [
        { label: 'Visit planned', route: 'POST /v2/visits', n: 18507 },
        { label: 'Client signed', route: 'POST /v2/visits/{id}/signature', n: 18342 },
        { label: 'Signature stored', column: 'visits.signature_id', n: 18301 },
        { label: 'Visit report filed', route: 'PATCH /v2/visits/{id}/report', n: 14622 },
      ],
      note: 'The drop to the report is not a signing failure: many signed visits never get a report.',
    },
    sixMonths: [16904, 15711, 15388, 16820, 17633, 18342],
  },
  {
    id: 'F2', n: '2.2', title: 'Month close', name: 'Helper confirms the month',
    question: 'Are the helper × client months confirmed in time, so invoices and pay can go out?',
    about: 'At month end every helper confirms each client month. What stays open, the office confirms with Confirm-All. Only a confirmed month is invoiced and paid.',
    path: 'Helper app → confirm month → Confirm-All (office)',
    now: { v: '96.4 %', unit: 'months confirmed', sub: '164 open, last full month' },
    kpis: [
      { label: 'Months confirmed', value: '96.4 %', sub: '4,392 of 4,556 helper × client months' },
      { label: 'Unconfirmed after the 3rd', value: '164', sub: '141 with consent · 112 helpers', alert: 3 },
      { label: 'Confirm-All runs, 120 d', value: '19', sub: '12 clean · 2,904 months' },
      { label: 'Never confirmable', value: '14', sub: 'pay month already exported', alert: 4 },
    ],
    trend: { title: 'months confirmed per month', values: [4251, 4019, 3954, 4180, 4339, 4392] },
    funnel: {
      steps: [
        { label: 'Months with visits', column: 'helper_client_months', n: 4556 },
        { label: 'Helper confirmed', route: 'POST /v2/months/{id}/confirm', n: 4105 },
        { label: 'Confirmed by Confirm-All', route: 'POST /v2/admin/month-close/confirm-all', n: 4392 },
      ],
      note: 'Confirm-All adds back what the helpers left open; the 164 left are the alert.',
    },
    sixMonths: [96.8, 97.1, 96.9, 97.4, 96.9, 96.4],
  },
  {
    id: 'F3', n: '2.3', title: 'Client invoices', name: 'Client invoicing and delivery',
    question: 'Does every client with a confirmed month get an invoice, and does it arrive?',
    about: 'Calculate all, batch the insurer invoices, mail or post the direct ones, collect the money.',
    path: 'calculate all → batch → email / post → direct debit',
    now: { v: '6,904', unit: 'client invoices', sub: '€1.38 M, last full month' },
    kpis: [
      { label: 'Client invoices', value: '6,904', sub: '€1.38 M · 41 insurer batches' },
      { label: 'Confirmed, no invoice', value: '61', sub: '61 clients · 58 helpers', alert: 1 },
      { label: 'Letters returned, 7 d', value: '6', sub: 'of 2,118 letters', alert: 2 },
      { label: 'No payment method', value: '23', sub: 'invoices last month', alert: 12 },
      { label: 'Direct debits returned', value: '24', sub: 'all retried', alert: 18 },
    ],
    trend: { title: 'client invoices per month', values: [6421, 6102, 6017, 6488, 6731, 6904] },
    funnel: {
      steps: [
        { label: 'Confirmed client months', column: 'months_confirmed', n: 6965 },
        { label: 'Invoice calculated', route: 'POST /v2/admin/invoices/calculate', n: 6904 },
        { label: 'Sent or batched', route: 'POST /v2/admin/invoices/{id}/send', n: 6898 },
        { label: 'Delivered', column: 'deliveries.delivered_at', n: 6892 },
      ],
    },
    sixMonths: [6421, 6102, 6017, 6488, 6731, 6904],
  },
  {
    id: 'F4', n: '2.4', title: 'Helper payroll', name: 'Helper pay, export and payslip',
    question: 'Is every helper paid the right amount, on time, with a payslip?',
    about: 'Confirmed helper months become pay rows, exported to the payroll provider, billed, and the payslip lands in the app.',
    path: 'helper invoices → payroll export → payslip in app',
    now: { v: '74', unit: 'exported, never billed', sub: '€671 k of pay, the last billed month' },
    kpis: [
      { label: 'Pay, last billed month', value: '€671 k', sub: '3,061 helper invoices' },
      { label: 'Exported, never billed', value: '74', sub: 'helper months', alert: 9 },
      { label: 'Paid twice', value: '2', sub: 'helpers last month', alert: 15 },
      { label: 'Documents to-do overdue', value: '1,207', sub: 'over a threshold of 500', alert: 5 },
      { label: 'Payslips missing', value: '3', sub: 'billed months', alert: 21 },
    ],
    trend: { title: 'helper invoices per month', values: [2870, 2712, 2690, 2905, 2998, 3061] },
    funnel: {
      steps: [
        { label: 'Confirmed helper months', column: 'helper_invoices', n: 3061 },
        { label: 'Exported to payroll', route: 'POST /v2/admin/payroll/export', n: 3061 },
        { label: 'Billed', column: 'helper_invoices.billed_at', n: 2987 },
        { label: 'Payslip in the app', route: 'GET /v2/helpers/{id}/payslips', n: 2984 },
      ],
    },
  },
  {
    id: 'F5', n: '2.5', title: 'Matching', name: 'Client request to helper',
    question: 'Does every client request get a helper within 10 days, and does the first visit happen?',
    about: 'A client asks for help. The invitation loop offers the request to helpers nearby until one accepts; then the helper calls the client and plans the first visit.',
    path: 'request → invitation loop → helper accepts → first visit',
    now: { v: '73.8 %', unit: 'accepted within 10 days', sub: '1,912 requests, last full month' },
    kpis: [
      { label: 'Requests', value: '1,912', sub: 'last full month' },
      { label: 'Accepted within 10 days', value: '73.8 %', sub: '1,411 of 1,912' },
      { label: 'Pending now', value: '187', sub: 'waiting for a helper' },
      { label: 'Unmatched over 10 days', value: '94', sub: 'over a threshold of 50', alert: 7 },
    ],
    trend: { title: 'requests per month', values: [1650, 1588, 1702, 1811, 1874, 1912] },
    funnel: {
      steps: [
        { label: 'Request created', column: 'client_requests', n: 1912 },
        { label: 'Offered to a helper', route: 'GET /v2/invitations/helper/pending', n: 1874 },
        { label: 'Accepted', route: 'POST /v2/invitations/{id}/accept', n: 1503 },
        { label: 'First visit signed', route: 'POST /v2/visits/{id}/signature', n: 1196 },
      ],
    },
    sixMonths: [1650, 1588, 1702, 1811, 1874, 1912],
  },
  {
    id: 'F6', n: '2.6', title: 'Budget hours', name: 'The monthly budget-hours run',
    question: 'Did the monthly budget-hours run give every eligible client their hours, on time?',
    about: 'On the 1st at 00:30 a job writes one budget row per eligible client. A missing row is a client the helper cannot visit and the office cannot invoice.',
    path: 'monthly job → budget rows → budget bar in the app',
    now: { v: '−212', unit: 'budget rows vs last month', sub: 'first row at 00:30' },
    kpis: [
      { label: 'Budget rows this month', value: '7,215', sub: 'first row on the 1st, 00:30' },
      { label: 'Missing for active clients', value: '212', sub: 'this month', alert: 8 },
      { label: 'Clients over their budget', value: '47', sub: 'over a threshold of 20', alert: 14 },
    ],
    trend: { title: 'budget rows per month', values: [7310, 7298, 7402, 7455, 7427, 7215] },
    sixMonths: [7310, 7298, 7402, 7455, 7427, 7215],
  },
  {
    id: 'F7', n: '2.7', title: 'Helper onboarding', name: 'New helper to first request',
    question: 'Do new helpers finish onboarding, and where do they drop?',
    about: 'Sign-up, documents, ID check, contract, review by the office. Each step is a screen of the helper app.',
    path: 'sign-up → 8 steps → review → active',
    now: { v: '57.2 %', unit: 'onboardings completed, 30 d', sub: '341 started' },
    kpis: [
      { label: 'Started, 30 d', value: '341', sub: 'new helpers' },
      { label: 'Completed', value: '57.2 %', sub: '195 of 341' },
      { label: 'Without a valid contract', value: '31', sub: 'active helpers', alert: 10 },
      { label: 'Tax id unchecked', value: '12', sub: 'under a threshold of 20', alert: 17 },
    ],
    trend: { title: 'onboardings started per month', values: [280, 301, 266, 312, 330, 341] },
    funnel: {
      steps: [
        { label: 'Started', route: 'POST /v2/onboarding/start', n: 341 },
        { label: 'Documents uploaded', route: 'PATCH /v2/onboarding/step', n: 268 },
        { label: 'ID checked', route: 'POST /v2/onboarding/id-check', n: 231 },
        { label: 'Reviewed and active', route: 'GET /v2/admin/onboarding', n: 195 },
      ],
    },
    sixMonths: [280, 301, 266, 312, 330, 341],
  },
  {
    id: 'F8', n: '2.8', title: 'Client intake', name: 'Client intake and record',
    question: 'Do new clients come in cleanly, and are leaving clients handled?',
    about: 'Leads become clients with an insurer and a budget; clients who leave are terminated and their last month closed.',
    path: 'leads → client → termination',
    now: { v: '362', unit: 'client terminations', sub: 'last full month' },
    kpis: [
      { label: 'New clients', value: '418', sub: 'last full month' },
      { label: 'Terminations', value: '362', sub: 'last full month' },
      { label: 'Restored', value: '9', sub: 'came back within 30 days' },
    ],
    trend: { title: 'client terminations per month', values: [331, 344, 309, 352, 371, 362] },
    sixMonths: [331, 344, 309, 352, 371, 362],
  },
  {
    id: 'F9', n: '2.9', title: 'Notifications', name: 'Email, letters, push and in-app',
    question: 'Do emails, letters, push and in-app messages reach people?',
    about: 'Every message Tendlo sends: email through the mail provider, letters through the print-and-post service, push and in-app messages to the helper app.',
    path: 'email → post → push → in-app',
    now: { v: '0.9 %', unit: 'emails lost, 90 d', sub: '471 dropped or bounced' },
    kpis: [
      { label: 'Emails, 90 d', value: '52,310', sub: '471 dropped or bounced' },
      { label: 'Letters, 90 d', value: '10,488', sub: '11 in error at the post' },
      { label: 'Can receive push', value: '95.1 %', sub: '3,672 of 3,861 helpers' },
      { label: 'In-app messages viewed', value: '92.6 %', sub: '34,173 of 36,904' },
    ],
  },
];

export const flowOf = (id: string) => FLOWS.find((f) => f.id.toLowerCase() === id.toLowerCase());
export const featuresOf = (flow: string) => FEATURES.filter((f) => f.flow === flow);
export const alertsOfFlow = (flow: string) => ALERTS.filter((a) => a.flow === flow);

export interface FlowState {
  health: Health | 'none';
  features: Feature[];
  broken: number;
  watch: number;
  firing: Alert[];
  alerts: Alert[];
  api: Api;
}

/** A flow is broken when a feature in it is broken or one of its alerts fires. */
export function flowState(id: string): FlowState {
  const features = featuresOf(id);
  const v = features.map(verdictOf);
  const alerts = alertsOfFlow(id);
  const firing = alerts.filter((a) => a.state === 'firing');
  const broken = v.filter((x) => x.health === 'broken').length;
  const watch = v.filter((x) => x.health === 'watch').length;
  const health = broken || firing.length ? 'broken' : watch ? 'watch' : alerts.length ? 'healthy' : 'none';
  return { health, features, broken, watch, firing, alerts, api: apiOf(routesOf(features.map((f) => f.id))) };
}

/** The last six full months, oldest first: "Jun 2026". */
export const SIX_MONTHS = Array.from({ length: 6 }, (_, i) => {
  const d = new Date(NOW);
  return new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' }).format(new Date(d.getFullYear(), d.getMonth() - 6 + i, 15));
});
