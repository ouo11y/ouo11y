import { DAY, HOUR, MIN, NOW, RELEASE, day, dayHm, daysToClose, lastMonth, month, monthEnd } from './core';
import type { Tone } from '../ui';
import { ALERTS } from './alerts';
import { featureOf } from './features';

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

/** The business alerts, from the one list the Business alerts pages read (alerts.ts). */
export const bizAlerts: BizAlert[] = ALERTS.map((a) => ({
  n: a.n,
  name: a.name,
  feature: featureOf(a.feature)?.name ?? a.feature,
  flow: a.flow,
  now: a.now,
  window: a.window,
  firing: a.state === 'firing',
}));

export const platforms = {
  helper: {
    sessions: 3912,
    ios: { release: `${RELEASE.helper}+${RELEASE.helperBuild}`, crashFree: 99.37, users: 98.71, share: 71.2 },
    android: { release: `${RELEASE.android}+${RELEASE.androidBuild}`, crashFree: 99.91, users: 99.89, share: 28.8 },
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
