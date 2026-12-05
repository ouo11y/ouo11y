import { DAY, HOUR, MIN, NOW, RELEASE, day, dayHm, daysToClose, lastMonth, month, monthEnd } from './core';
import type { Tone } from '../ui';

export const closeBanner = {
  days: daysToClose,
  text: `Next peak ${day(monthEnd)} – ${day(monthEnd + 2 * DAY)}. Last close (${month(lastMonth)}): 96.4 % confirmed, Confirm-All ran ${day(NOW - 3 * DAY)}.`,
};

export interface ChainCard {
  flow: string;
  title: string;
  value: string;
  tone: Tone;
  lines: string[];
}

export const chain: ChainCard[] = [
  { flow: 'F5', title: 'Matching', value: '187 pending', tone: 'red', lines: ['requests waiting for a helper · 94 over 10 days'] },
  { flow: 'F1', title: 'Visits & signatures', value: '18,342', tone: 'red', lines: [`visits signed in ${month(lastMonth)} of 18,507 planned`, '83 ended over 14 days ago, never signed'] },
  { flow: 'F2', title: 'Month close', value: '96.4 %', tone: 'red', lines: [`${month(lastMonth)} confirmed · 164 months still open`] },
  { flow: 'F6', title: 'Budget hours', value: '7,215 rows', tone: 'red', lines: [`${month(NOW)} run · first row ${day(NOW - 4 * DAY)}, 00:30`, '−212 vs last month'] },
  { flow: 'F3', title: 'Client invoices', value: '6,904 invoices', tone: 'red', lines: [`${month(lastMonth)} · €1.38 M`, '61 clients confirmed, not invoiced'] },
  { flow: 'F4', title: 'Helper payroll', value: '€671 k', tone: 'red', lines: [`${month(lastMonth)} pay · exported ${day(NOW - 1 * DAY)}`, '74 months exported, never billed'] },
];

export interface Slo {
  id: string;
  name: string;
  flow: string;
  target: number;
  now: number;
  budgetLeft: number;
}

/** Thirteen SLOs, closest to the line first. */
export const slos: Slo[] = [
  { id: 'helper-crash-free', name: 'Helper app crash-free', flow: 'mobile', target: 99.8, now: 99.741, budgetLeft: -29 },
  { id: 'visit-signature', name: 'Visit signature < 1 s', flow: 'F1', target: 99.5, now: 99.612, budgetLeft: 22 },
  { id: 'month-confirm', name: 'Month confirm < 1 s', flow: 'F2', target: 99, now: 99.794, budgetLeft: 79 },
  { id: 'invoice-list', name: 'Invoice list < 1 s', flow: 'F3', target: 99, now: 99.887, budgetLeft: 89 },
  { id: 'app-start', name: 'App start < 1 s', flow: 'F1', target: 99.5, now: 99.957, budgetLeft: 91 },
  { id: 'login', name: 'Helper login succeeds', flow: 'F1', target: 99.5, now: 99.962, budgetLeft: 92 },
  { id: 'matching-offer', name: 'Match offer delivered < 5 s', flow: 'F5', target: 99, now: 99.931, budgetLeft: 93 },
  { id: 'budget-run', name: 'Budget run finishes by 06:00', flow: 'F6', target: 99, now: 100, budgetLeft: 100 },
  { id: 'payroll-export', name: 'Payroll export complete', flow: 'F4', target: 99.9, now: 100, budgetLeft: 100 },
  { id: 'invoice-send', name: 'Invoice delivered', flow: 'F3', target: 99.5, now: 99.991, budgetLeft: 98 },
  { id: 'admin-api', name: 'Admin API available', flow: 'backend', target: 99.9, now: 99.998, budgetLeft: 98 },
  { id: 'api-5xx', name: 'API without 5xx', flow: 'backend', target: 99.9, now: 99.999, budgetLeft: 99 },
  { id: 'admin-crash-free', name: 'Admin web error-free', flow: 'web', target: 99, now: 99.99, budgetLeft: 99 },
];

export const policyOf = (left: number): { label: string; tone: Tone } =>
  left < 0 ? { label: 'Feature freeze', tone: 'red' } : left < 25 ? { label: 'Reliability first', tone: 'orange' } : { label: 'Ship features', tone: 'green' };

export interface BizAlert {
  n: number;
  name: string;
  feature: string;
  flow: string;
  now: number;
  window: string;
  firing: boolean;
}

export const bizAlerts: BizAlert[] = [
  { n: 1, name: 'Confirmed month, no invoice', feature: 'Client invoices and delivery', flow: 'F3', now: 61, window: 'last month', firing: true },
  { n: 2, name: 'Letters returned by the post', feature: 'Client invoices and delivery', flow: 'F3', now: 6, window: '7 days', firing: true },
  { n: 3, name: 'Months unconfirmed after month end', feature: 'Confirm my month', flow: 'F2', now: 164, window: '141 with consent · 112 helpers', firing: true },
  { n: 4, name: 'Confirm-All can never confirm', feature: 'Confirm-All', flow: 'F2', now: 14, window: 'all runs', firing: true },
  { n: 5, name: 'Payroll documents to-do overdue', feature: 'F4 Helper payroll', flow: 'F4', now: 1207, window: 'threshold > 500', firing: true },
  { n: 6, name: 'Visits ended, never signed', feature: 'Sign a visit', flow: 'F1', now: 83, window: '14 days', firing: true },
  { n: 7, name: 'Requests unmatched over 10 days', feature: 'Matching', flow: 'F5', now: 94, window: '10 days', firing: true },
  { n: 8, name: 'Budget rows missing for active clients', feature: 'Budget hours', flow: 'F6', now: 212, window: 'this month', firing: true },
  { n: 9, name: 'Exported pay, never billed', feature: 'F4 Helper payroll', flow: 'F4', now: 74, window: 'last month', firing: true },
  { n: 10, name: 'Helpers without a valid contract', feature: 'Onboarding', flow: 'F5', now: 31, window: 'now', firing: true },
  { n: 11, name: 'Signatures without GPS fix', feature: 'Sign a visit', flow: 'F1', now: 418, window: '7 days', firing: true },
  { n: 12, name: 'Invoices without a payment method', feature: 'Client invoices and delivery', flow: 'F3', now: 23, window: 'last month', firing: true },
  { n: 13, name: 'Duplicate visits on one slot', feature: 'Plan visits', flow: 'F1', now: 9, window: '7 days', firing: true },
  { n: 14, name: 'Clients over their budget', feature: 'Budget hours', flow: 'F6', now: 47, window: 'this month', firing: true },
  { n: 15, name: 'Helpers paid twice in one month', feature: 'F4 Helper payroll', flow: 'F4', now: 2, window: 'last month', firing: true },
  { n: 16, name: 'Credit notes not sent', feature: 'Client invoices and delivery', flow: 'F3', now: 5, window: '30 days', firing: true },
  { n: 17, name: 'Insurance numbers unchecked', feature: 'Onboarding', flow: 'F5', now: 12, window: 'now', firing: false },
  { n: 18, name: 'Rejected direct debits not retried', feature: 'Collections', flow: 'F3', now: 0, window: '30 days', firing: false },
  { n: 19, name: 'Visit reports missing after 48 h', feature: 'Visit report', flow: 'F1', now: 37, window: '48 hours', firing: true },
  { n: 20, name: 'Month-close mails not delivered', feature: 'Confirm my month', flow: 'F2', now: 0, window: 'this month', firing: false },
  { n: 21, name: 'Payslips not generated', feature: 'F4 Helper payroll', flow: 'F4', now: 3, window: 'last month', firing: true },
];

export const platforms = {
  helper: {
    sessions: 3912,
    ios: { release: `${RELEASE.helper}+${RELEASE.helperBuild}`, crashFree: 99.37, users: 98.71, share: 71.2 },
    android: { release: `${RELEASE.android}+${RELEASE.androidBuild}`, crashFree: 99.96, users: 99.94, share: 28.8 },
  },
  admin: { staffSessions: 11, errors: 4, groups: 2 },
  api: { requests: '104 k', perMin: 72, fiveXX: 2 },
};

export interface Attention {
  what: string;
  to: string;
  where: string;
  since: string;
  tag: string;
}

export const attention: Attention[] = [
  { what: '40 or more helper invoices ≥ 2× last month', to: 'invoice-audit', where: 'F4 · payroll check before export', since: `${month(lastMonth)} pay`, tag: 'check before payout' },
  { what: 'POST /v2/auth/helper/session took 11.8 s', to: 'trace', where: 'Backend API · trace 7c41e0d', since: dayHm(NOW - 3 * HOUR - 26 * MIN), tag: 'over 10 s' },
  { what: 'EXC_BAD_ACCESS: -[TLVisitSignView layoutSubviews] > KERN_INVALID_ADDRESS (fatal)', to: 'helper-app/errors/sig-layout', where: 'Helper app · iOS', since: dayHm(NOW - 2 * HOUR - 51 * MIN), tag: '6 events · 5 users' },
  { what: 'SIGABRT: NSInternalInconsistencyException in TLCalendarDataSource (fatal)', to: 'helper-app/errors/calendar-ds', where: 'Helper app · iOS', since: dayHm(NOW - 5 * HOUR - 8 * MIN), tag: '1 event · 1 user' },
];
