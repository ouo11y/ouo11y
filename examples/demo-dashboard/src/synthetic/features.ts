// Tendlo's features: one row per thing a helper, a client, the office or a job does, each with
// its adoption, its business outcome, the alerts that catch its silent failures and the backend
// routes it calls. The Features pages list them; the Flows pages group them by flow.
import { ALERTS, type Alert } from './alerts';
import { rng } from './core';

export type Persona = 'Helper app' | 'Admin web' | 'Client' | 'Backend jobs';
export type Health = 'broken' | 'watch' | 'healthy' | 'nosignal';

export interface ApiRoute {
  key: string; // "POST /v2/visits/{id}/signature"
  method: string;
  path: string;
  step: string;
  feature: string;
  flow: string;
  calls: number;
  c4: number;
  c5: number;
  p95: number; // ms
  perDay: number[]; // the last 7 days
}

export interface Feature {
  id: string;
  name: string;
  flow: string;
  persona: Persona;
  platform: string;
  about: string;
  adoption?: { v: string; sub: string };
  /** Success rate in %, with what it counts. */
  outcome?: { pct: number; text: string };
  /** A measured outcome that is not a rate. */
  outcomeText?: { v: string; sub: string };
  /** Monthly series of the adoption, oldest first (6 months). */
  trend?: number[];
  alerts: number[];
}

const F: Feature[] = [
  // F1 Visits & signatures
  { id: 'sign-a-visit', name: 'Sign a visit', flow: 'F1', persona: 'Helper app', platform: 'iOS + Android', about: "The client signs the visit on the helper's phone. A signed visit is the unit of revenue and of pay; the outcome is a visit CONFIRMED with its signature stored.", adoption: { v: '3,104 helpers', sub: 'signed ≥ 1 visit, last full month' }, outcome: { pct: 99.1, text: '18,342 of 18,507 visits signed' }, trend: [16904, 15711, 15388, 16820, 17633, 18342], alerts: [6, 11] },
  { id: 'plan-visits', name: 'Plan visits', flow: 'F1', persona: 'Helper app', platform: 'iOS + Android', about: 'The helper plans, moves and deletes visits in the calendar. A deleted visit is hours gone from a pay slip.', adoption: { v: '18,507 visits planned', sub: 'last full month' }, trend: [17120, 15930, 15602, 17010, 17824, 18507], alerts: [13] },
  { id: 'visit-report', name: 'Visit report', flow: 'F1', persona: 'Helper app', platform: 'iOS + Android', about: 'After a signed visit the helper writes what was done. The report goes to the relative and backs the invoice.', adoption: { v: '14,622 reports', sub: 'last full month' }, outcome: { pct: 79.7, text: '14,622 of 18,342 signed visits with a report' }, trend: [13020, 12204, 12011, 13280, 13950, 14622], alerts: [19] },
  { id: 'visit-report-email', name: 'Visit report email to relative', flow: 'F1', persona: 'Client', platform: 'Email', about: "The visit report, mailed to the client's relative.", adoption: { v: '9,212 emails', sub: '90 days' }, outcome: { pct: 98.4, text: '147 of 9,212 report emails dropped or bounced' }, alerts: [] },
  { id: 'app-start', name: 'App start and home', flow: 'F1', persona: 'Helper app', platform: 'iOS + Android', about: "The helper app's start, login and home screen: today's visits, open reports, the month.", alerts: [] },
  { id: 'admin-visit-edits', name: 'Admin visit edits', flow: 'F1', persona: 'Admin web', platform: 'Web', about: 'The office corrects a visit: times, status, the helper.', alerts: [] },
  // F2 Month close
  { id: 'confirm-my-month', name: 'Confirm my month', flow: 'F2', persona: 'Helper app', platform: 'iOS + Android', about: 'At month end the helper confirms each client month in the app: the visits, the hours, the signatures. Nothing is invoiced or paid before.', adoption: { v: '4,556 helper × client months', sub: 'last full month' }, outcome: { pct: 96.4, text: '4,392 of 4,556 confirmed' }, trend: [4310, 4118, 4060, 4302, 4471, 4556], alerts: [3, 20] },
  { id: 'confirm-all', name: 'Confirm-All', flow: 'F2', persona: 'Admin web', platform: 'Web + Job', about: 'The office confirms every month a helper left open, in one run, before invoicing.', adoption: { v: '19 runs', sub: '2,904 months · 120 days' }, outcome: { pct: 63.2, text: '12 of 19 runs clean · 14 months never confirmable' }, alerts: [4] },
  { id: 'confirm-one-client', name: "Confirm one client's month", flow: 'F2', persona: 'Admin web', platform: 'Web', about: "The office confirms a single client's month by hand.", alerts: [] },
  // F3 Client invoicing & delivery
  { id: 'client-invoices', name: 'Client invoices and delivery', flow: 'F3', persona: 'Admin web', platform: 'Web + Job', about: 'Calculate every client invoice of the month, batch the ones the insurers pay, mail or post the rest. The outcome: every confirmed client month has an invoice, and it arrives.', adoption: { v: '6,904 invoices', sub: 'last full month · €1.38 M' }, outcome: { pct: 99.1, text: '6,904 of 6,965 confirmed clients invoiced' }, trend: [6421, 6102, 6017, 6488, 6731, 6904], alerts: [1, 2, 12, 16] },
  { id: 'collections', name: 'Collections', flow: 'F3', persona: 'Admin web', platform: 'Web', about: 'Direct debits, returned debits, reminders and marking invoices paid.', adoption: { v: '5,918 direct debits', sub: 'last full month' }, outcome: { pct: 99.6, text: '24 of 5,918 debits returned, all retried' }, alerts: [18] },
  { id: 'failed-letters', name: 'Failed letters queue', flow: 'F3', persona: 'Admin web', platform: 'Web', about: 'Letters the print-and-post service could not deliver, for the office to fix.', adoption: { v: '11 letters in error', sub: '90 days' }, alerts: [] },
  { id: 'receive-invoice', name: 'Receive my invoice by email or post', flow: 'F3', persona: 'Client', platform: 'Email + Post', about: 'The client gets their invoice, by email or as a letter.', adoption: { v: '1,214 direct invoices', sub: 'last full month' }, outcome: { pct: 99.2, text: '10 of 1,214 invoice emails dropped or bounced' }, alerts: [] },
  // F4 Helper payroll
  { id: 'payroll-run', name: 'Payroll run and export', flow: 'F4', persona: 'Admin web', platform: 'Web', about: 'The office closes the pay month: every confirmed helper month becomes a pay row, exported to the payroll provider, then billed.', adoption: { v: '3,061 helper invoices', sub: 'last full month · €671 k' }, outcome: { pct: 97.6, text: '2,987 of 3,061 exported months billed' }, trend: [2870, 2712, 2690, 2905, 2998, 3061], alerts: [5, 9, 15] },
  { id: 'payslips', name: 'Payslips and earnings', flow: 'F4', persona: 'Helper app', platform: 'iOS + Android', about: 'The helper sees what the month earns and opens the payslip PDF.', adoption: { v: '2,987 helpers billed', sub: 'last billed month' }, outcome: { pct: 99.9, text: '2,984 of 2,987 billed helpers with a payslip' }, alerts: [21] },
  { id: 'money-audit', name: 'Money audit: why a pay changed', flow: 'F4', persona: 'Admin web', platform: 'Web', about: "Every change to visits, months and pay rows, who made it and through which request: the Money audit page.", alerts: [] },
  // F5 Matching
  { id: 'matching', name: 'Matching', flow: 'F5', persona: 'Backend jobs', platform: 'Job', about: 'A client asks for help; the invitation loop offers the request to nearby helpers until one accepts. The outcome: a helper within 10 days.', adoption: { v: '1,912 requests', sub: 'last full month' }, outcome: { pct: 73.8, text: '1,411 of 1,912 accepted within 10 days' }, trend: [1650, 1588, 1702, 1811, 1874, 1912], alerts: [7] },
  { id: 'accept-invitation', name: 'Accept or decline an invitation', flow: 'F5', persona: 'Helper app', platform: 'iOS + Android', about: 'The helper sees a request nearby and accepts or declines it.', adoption: { v: '1,503 accepted', sub: 'last full month' }, alerts: [] },
  { id: 'client-todos', name: 'Client to-dos', flow: 'F5', persona: 'Helper app', platform: 'iOS + Android', about: 'Before the first visit the helper calls the client, agrees a day and plans the visit.', adoption: { v: '1,096 new to-do lists', sub: 'last full month' }, outcome: { pct: 61.2, text: '671 of 1,096 all three to-dos done' }, alerts: [] },
  { id: 'vacation-replacement', name: 'Vacation replacement', flow: 'F5', persona: 'Backend jobs', platform: 'Job', about: "When a helper goes on holiday the job looks for a replacement for each of their clients.", adoption: { v: '104 replacements', sub: 'this month' }, outcome: { pct: 88.5, text: '23 of 26 needing a helper got a request' }, alerts: [] },
  // F6 Budget hours
  { id: 'budget-hours', name: 'Budget hours', flow: 'F6', persona: 'Backend jobs', platform: 'Job', about: "On the 1st the budget run gives every eligible client their hours for the month. A missing row is a client who cannot be visited or invoiced.", adoption: { v: '7,215 rows', sub: 'first row on the 1st, 00:30' }, outcomeText: { v: '−212 rows', sub: 'vs last month' }, trend: [7310, 7298, 7402, 7455, 7427, 7215], alerts: [8, 14] },
  { id: 'budget-bar', name: 'Budget progress bar', flow: 'F6', persona: 'Helper app', platform: 'iOS + Android', about: "The client's hours left this month, on the helper's phone.", alerts: [] },
  // F7 Helper onboarding
  { id: 'onboarding', name: 'Onboarding', flow: 'F7', persona: 'Helper app', platform: 'iOS + Android', about: 'A new helper signs up, uploads documents, signs the contract and is checked by the office.', adoption: { v: '341 started', sub: '30 days' }, outcome: { pct: 57.2, text: '195 of 341 completed' }, trend: [280, 301, 266, 312, 330, 341], alerts: [10, 17] },
  { id: 'id-check', name: 'ID verification', flow: 'F7', persona: 'Helper app', platform: 'iOS + Android', about: 'The helper photographs their ID; the check runs at a verification service.', adoption: { v: '702 checks', sub: '30 days' }, alerts: [] },
  { id: 'onboarding-review', name: 'Onboarding review', flow: 'F7', persona: 'Admin web', platform: 'Web', about: 'The office reviews a new helper before the first request.', alerts: [] },
  // F8 Client intake & record
  { id: 'client-leads', name: 'Client leads queue', flow: 'F8', persona: 'Admin web', platform: 'Web', about: 'New client enquiries, before they become clients.', alerts: [] },
  { id: 'client-record', name: 'Client record', flow: 'F8', persona: 'Admin web', platform: 'Web', about: "The client's record: address, insurer, budget, helpers.", alerts: [] },
  { id: 'client-termination', name: 'Client termination and restore', flow: 'F8', persona: 'Admin web', platform: 'Web', about: 'A client leaves, or comes back.', adoption: { v: '362 terminations', sub: 'last full month' }, alerts: [] },
  // F9 Notifications
  { id: 'push', name: 'Push notifications', flow: 'F9', persona: 'Helper app', platform: 'iOS + Android', about: 'Push to the helper: new requests, reminders, month close.', adoption: { v: '3,861 helpers on a device', sub: '30 days' }, outcome: { pct: 95.1, text: '3,672 of 3,861 can receive push' }, alerts: [] },
  { id: 'email-delivery', name: 'Email delivery', flow: 'F9', persona: 'Backend jobs', platform: 'Email', about: 'Every email Tendlo sends, through the mail provider.', adoption: { v: '52,310 emails', sub: '90 days' }, outcome: { pct: 99.1, text: '471 of 52,310 dropped or bounced' }, alerts: [] },
  { id: 'letters', name: 'Letters by post', flow: 'F9', persona: 'Backend jobs', platform: 'Post', about: 'Invoices and reminders printed and posted by the print-and-post service.', adoption: { v: '10,488 letters', sub: '90 days' }, outcome: { pct: 99.9, text: '11 in error at the post' }, alerts: [] },
  { id: 'popups', name: 'In-app messages', flow: 'F9', persona: 'Helper app', platform: 'iOS + Android', about: 'Messages shown inside the helper app: policy changes, news.', adoption: { v: '36,904 messages', sub: '90 days' }, outcome: { pct: 92.6, text: '34,173 of 36,904 viewed' }, alerts: [] },
];

// The backend routes, each with the feature it belongs to. Calls are over the page's range (24 h).
const R: [string, string, string, number][] = [
  // [feature, "METHOD /path", step, calls]
  ['app-start', 'GET /v2/helpers/{id}/home', 'App start and home', 4620],
  ['app-start', 'POST /v2/auth/helper/session', 'Helper login', 3912],
  ['plan-visits', 'GET /v2/helpers/{id}/visits', 'Visits in the app', 15204],
  ['plan-visits', 'GET /v2/helpers/{id}/clients', "Helper's clients", 16310],
  ['plan-visits', 'POST /v2/visits', 'Plan a visit', 671],
  ['plan-visits', 'PATCH /v2/visits/{id}', 'Move a visit', 244],
  ['plan-visits', 'DELETE /v2/visits/{id}', 'Delete a visit', 158],
  ['sign-a-visit', 'POST /v2/visits/{id}/signature', 'Client signs', 412],
  ['visit-report', 'GET /v2/visits/open-reports', 'Visits without a report', 8121],
  ['visit-report', 'PATCH /v2/visits/{id}/report', 'File the visit report', 336],
  ['admin-visit-edits', 'PATCH /v2/admin/visits/{id}', 'Office edits a visit', 0],
  ['confirm-my-month', 'GET /v2/helpers/{id}/months/current', 'The month in the app', 2871],
  ['confirm-my-month', 'POST /v2/months/{id}/confirm', 'Helper confirms a month', 512],
  ['confirm-all', 'GET /v2/admin/month-close', 'Month-close board', 38],
  ['confirm-all', 'POST /v2/admin/month-close/confirm-all', 'Confirm-All run', 2],
  ['confirm-one-client', 'POST /v2/admin/months/{id}/confirm', "Confirm one client's month", 0],
  ['client-invoices', 'POST /v2/admin/invoices/calculate', 'Calculate all', 0],
  ['client-invoices', 'GET /v2/admin/invoices', 'Invoice list', 61],
  ['client-invoices', 'POST /v2/admin/invoices/{id}/send', 'Send an invoice', 9],
  ['collections', 'POST /v2/admin/invoices/{id}/paid', 'Mark paid', 14],
  ['collections', 'POST /v2/admin/direct-debits/retry', 'Retry a debit', 0],
  ['failed-letters', 'GET /v2/admin/letters/failed', 'Failed letters', 3],
  ['payslips', 'GET /v2/helpers/{id}/payslips', 'Payslips in the app', 180],
  ['payroll-run', 'GET /v2/documents/helper', 'Payroll documents', 66],
  ['payroll-run', 'POST /v2/admin/payroll/export', 'Export to payroll', 0],
  ['payroll-run', 'GET /v2/admin/payroll/runs', 'Payroll runs', 7],
  ['accept-invitation', 'GET /v2/invitations/helper/pending', 'Requests nearby', 5120],
  ['accept-invitation', 'POST /v2/invitations/{id}/accept', 'Accept a request', 402],
  ['accept-invitation', 'POST /v2/invitations/{id}/decline', 'Decline a request', 611],
  ['client-todos', 'GET /v2/helpers/{id}/todos', 'Client to-dos', 1104],
  ['client-todos', 'PATCH /v2/todos/{id}', 'Tick a to-do', 152],
  ['vacation-replacement', 'POST /v2/vacations', 'Vacation request', 41],
  ['budget-bar', 'GET /v2/helpers/{id}/budget', 'Budget bar', 902],
  ['onboarding', 'POST /v2/onboarding/start', 'Start onboarding', 22],
  ['onboarding', 'PATCH /v2/onboarding/step', 'Onboarding step', 594],
  ['id-check', 'POST /v2/onboarding/id-check', 'ID check', 37],
  ['onboarding-review', 'GET /v2/admin/onboarding', 'Review queue', 16],
  ['client-leads', 'GET /v2/admin/leads', 'Leads queue', 4],
  ['client-record', 'GET /v2/admin/clients/{id}', 'Client record', 6],
  ['client-termination', 'POST /v2/admin/clients/{id}/terminate', 'Terminate a client', 0],
  ['push', 'POST /v2/devices/push-token', 'Register for push', 3410],
  ['push', 'GET /v2/notifications/count', 'Notification badge', 9870],
  ['popups', 'GET /v2/popups', 'In-app messages', 4630],
  ['popups', 'POST /v2/popups/{id}/viewed', 'Message viewed', 512],
];

export const FEATURES = F;
export const featureOf = (id: string) => F.find((f) => f.id === id);

export const ROUTES: ApiRoute[] = R.map(([feature, key, step, calls], i) => {
  const r = rng(4000 + i);
  const [method, path] = key.split(' ') as [string, string];
  const f = featureOf(feature)!;
  const rate = key.includes('payslips') ? 0.41 : key.includes('onboarding/step') ? 0.054 : r.next() * 0.03;
  const weights = Array.from({ length: 7 }, (_, d) => (d === 1 ? 1.5 : 0.8 + r.next() * 0.5) * (d === 6 ? 0.6 : 1));
  const w = weights.reduce((a, b) => a + b, 0);
  return {
    key,
    method,
    path,
    step,
    feature,
    flow: f.flow,
    calls,
    c4: Math.round(calls * rate),
    c5: key === 'POST /v2/auth/helper/session' || key === 'POST /v2/visits/{id}/signature' ? 1 : 0,
    p95: method === 'GET' ? r.int(40, 260) : r.int(70, key.includes('signature') ? 520 : 340),
    perDay: weights.map((x) => Math.round((calls * x) / w)),
  };
});

export const routesOf = (featureIds: string[]) => ROUTES.filter((r) => featureIds.includes(r.feature));

export interface Api {
  calls: number;
  c4: number;
  c5: number;
  perDay: number[];
  slowest?: ApiRoute;
  routes: ApiRoute[];
}
export function apiOf(routes: ApiRoute[]): Api {
  const a: Api = { calls: 0, c4: 0, c5: 0, perDay: Array(7).fill(0), routes };
  for (const r of routes) {
    a.calls += r.calls;
    a.c4 += r.c4;
    a.c5 += r.c5;
    r.perDay.forEach((v, i) => (a.perDay[i] += v));
    if (r.calls > 0 && (!a.slowest || r.p95 > a.slowest.p95)) a.slowest = r;
  }
  return a;
}

export interface Verdict {
  health: Health;
  why: string[];
  firing: Alert[];
}

/** Health of a feature: broken when an alert fires or under 90 %; watch at 90–97 % or many 4xx. */
export function verdictOf(f: Feature): Verdict {
  const firing = ALERTS.filter((a) => f.alerts.includes(a.n) && a.state === 'firing');
  const api = apiOf(routesOf([f.id]));
  const why: string[] = [];
  firing.forEach((a) => why.push(`alert ${a.n} ${a.name} is firing`));
  if (f.outcome && f.outcome.pct < 90) why.push(`success ${f.outcome.pct} % is under 90 %`);
  if (firing.length || (f.outcome && f.outcome.pct < 90)) return { health: 'broken', why, firing };
  if (f.outcome && f.outcome.pct < 97) why.push(`success ${f.outcome.pct} % is between 90 and 97 %`);
  if (api.calls > 0 && api.c4 / api.calls > 0.05) why.push(`${((api.c4 / api.calls) * 100).toFixed(1)} % of calls are 4xx`);
  if (why.length) return { health: 'watch', why, firing };
  if (f.outcome || f.outcomeText || f.alerts.length) return { health: 'healthy', why: ['nothing above its line'], firing };
  return { health: 'nosignal', why: ['no rule, no outcome query and no API traffic'], firing };
}

export const PERSONAS: Persona[] = ['Helper app', 'Admin web', 'Client', 'Backend jobs'];
