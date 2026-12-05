// Availability: the 13 SLOs of the overview with their 28-day detail, the hard-down record and
// the error-budget policy. Budgets follow from the overview's numbers (budget left = 1 − error
// ratio ÷ (1 − target)); the series are drawn from rng so every load shows the same history.

import { DAY, HOUR, MIN, NOW, rng } from './core';
import { slos as OVERVIEW, type Slo } from '../model/overview';

export type Status = 'ship' | 'care' | 'reliability' | 'freeze';
export type Kind = 'requests' | 'sessions' | 'minutes' | 'jobs';
export const STATUS: Record<Status, { text: string; tone: 'green' | 'blue' | 'orange' | 'red' }> = {
  ship: { text: 'Ship features', tone: 'green' },
  care: { text: 'Ship with care', tone: 'blue' },
  reliability: { text: 'Reliability first', tone: 'orange' },
  freeze: { text: 'Feature freeze', tone: 'red' },
};
export const statusOf = (left: number): Status => (left >= 0.5 ? 'ship' : left >= 0.25 ? 'care' : left >= 0 ? 'reliability' : 'freeze');
export const POLICY_VERSION = 'policy v2 · agreed 3 Nov';

/** What spends a budget most: an endpoint, a job queue or an app error group. */
export type Consumer =
  | { kind: 'route'; method: string; route: string; bad: number; share: number; slow: boolean }
  | { kind: 'job'; queue: string; bad: number; share: number }
  | { kind: 'error'; group: string; app: 'helper-app' | 'admin-web'; title: string; bad: number; share: number };

export interface SloRow extends Slo {
  sli: string;
  kind: Kind;
  owner: string;
  valid: number;
  bad: number;
  allowed: number;
  left: number; // fraction
  status: Status;
  consumer?: Consumer;
  burn: { h1: number; h6: number; d3: number };
  perDay: { t: number; bad: number }[];
  burnDown: { t: number; v: number }[];
  burnHours: { t: number; v: number | null }[];
  routes: { method: string; route: string; bad: number; valid: number }[];
}

interface Spec {
  sli: string;
  kind: Kind;
  owner: string;
  valid: number;
  consumer?: (bad: number) => Consumer;
  routes?: [string, string, number][]; // method, route, share of valid
}

const SPEC: Record<string, Spec> = {
  'helper-crash-free': {
    sli: 'helper app sessions that did not crash',
    kind: 'sessions',
    owner: 'mobile',
    valid: 108_412,
    consumer: (b) => ({ kind: 'error', group: 'sig-layout', app: 'helper-app', title: 'EXC_BAD_ACCESS in TLVisitSignView', bad: Math.round(b * 0.58), share: 0.58 }),
  },
  'visit-signature': {
    sli: 'POST /v2/visits/{id}/signature under 1 s',
    kind: 'requests',
    owner: 'backend',
    valid: 512_806,
    routes: [['POST', '/v2/visits/{id}/signature', 1]],
  },
  'month-confirm': {
    sli: 'PATCH /v2/helpers/{id}/months/{month} under 1 s',
    kind: 'requests',
    owner: 'backend',
    valid: 9_214,
    routes: [['PATCH', '/v2/helpers/{id}/months/{month}', 1]],
  },
  'invoice-list': {
    sli: 'GET /v2/admin/invoices under 1 s',
    kind: 'requests',
    owner: 'backend',
    valid: 11_630,
    routes: [['GET', '/v2/admin/invoices', 1]],
  },
  'app-start': {
    sli: 'config, visits and clients of the home screen under 1 s',
    kind: 'requests',
    owner: 'backend',
    valid: 1_204_377,
    routes: [
      ['GET', '/v2/helpers/{id}/visits', 0.41],
      ['GET', '/v2/helpers/{id}/clients', 0.33],
      ['GET', '/v2/app/config', 0.26],
    ],
  },
  login: {
    sli: 'non-5xx answers to sign-in and token refresh',
    kind: 'requests',
    owner: 'backend',
    valid: 96_340,
    routes: [
      ['POST', '/v2/auth/helper/session', 0.62],
      ['POST', '/v2/auth/refresh', 0.38],
    ],
  },
  'matching-offer': {
    sli: 'match offers pushed to a helper within 5 s',
    kind: 'requests',
    owner: 'backend',
    valid: 41_908,
    routes: [
      ['POST', '/v2/matching/offers', 0.7],
      ['POST', '/v2/matching/offers/{id}/accept', 0.3],
    ],
  },
  'budget-run': { sli: 'budget-hours chunks done before 06:00, first try', kind: 'jobs', owner: 'backend', valid: 4_455 },
  'payroll-export': { sli: 'payroll export runs that wrote every helper', kind: 'jobs', owner: 'backend', valid: 28 },
  'invoice-send': {
    sli: 'invoice letters and mails accepted by the provider',
    kind: 'jobs',
    owner: 'backend',
    valid: 7_096,
    consumer: (b) => ({ kind: 'job', queue: 'send-client-invoice-batch', bad: b, share: 1 }),
  },
  'admin-api': { sli: 'minutes in which the probe reached a ready API', kind: 'minutes', owner: 'infra', valid: 40_320 },
  'api-5xx': {
    sli: 'non-5xx requests, every route',
    kind: 'requests',
    owner: 'backend',
    valid: 2_911_604,
    routes: [
      ['POST', '/v2/visits/{id}/signature', 0.18],
      ['GET', '/v2/admin/month-close', 0.02],
      ['POST', '/v2/admin/month-close/confirm-all', 0.001],
      ['GET', '/v2/helpers/{id}/visits', 0.24],
    ],
  },
  'admin-crash-free': {
    sli: 'admin web sessions without an unhandled error',
    kind: 'sessions',
    owner: 'web',
    valid: 1_884,
    consumer: (b) => ({ kind: 'error', group: 'failed-fetch', app: 'admin-web', title: 'TypeError: Failed to fetch', bad: b, share: 1 }),
  },
};

function build(o: Slo, idx: number): SloRow {
  const sp = SPEC[o.id]!;
  const r = rng(7000 + idx * 31);
  const valid = sp.valid;
  const bad = Math.round(valid * (1 - o.now / 100));
  const allowed = valid * (1 - o.target / 100);
  const left = o.budgetLeft / 100;
  // Bad units per day: a few spikes on top of a low floor, scaled to `bad`.
  const w = Array.from({ length: 28 }, () => (r.chance(0.18) ? r.next() * 6 : r.next() * 0.6));
  const sw = w.reduce((a, b) => a + b, 0) || 1;
  const perDay = w.map((x, i) => ({ t: NOW - (27 - i) * DAY, bad: Math.round((x / sw) * bad) }));
  // Budget left at the end of each of the last 28 days, ending at today's value.
  const burnDown = perDay.map((p, i) => ({ t: p.t, v: Math.min(1, left + (1 - left) * ((27 - i) / 27) * (0.4 + r.next() * 0.25)) }));
  burnDown[27] = { t: NOW, v: left };
  const ratio = bad / valid / (1 - o.target / 100) || 0.02;
  const burnHours = Array.from({ length: 169 }, (_, i) => ({
    t: NOW - (168 - i) * HOUR,
    v: bad === 0 ? null : Math.max(0.01, ratio * (r.chance(0.07) ? 4 + r.next() * 9 : 0.2 + r.next() * 1.3)),
  }));
  const routes = (sp.routes ?? []).map(([method, route, share], k) => {
    const v = Math.round(valid * share);
    const b = k === 0 ? Math.round(bad * (sp.routes!.length > 1 ? 0.71 : 1)) : Math.round((bad * 0.29) / (sp.routes!.length - 1));
    return { method, route, valid: v, bad: Math.min(b, v) };
  });
  const slow = sp.sli.includes('under');
  let consumer = sp.consumer?.(bad);
  if (!consumer && routes[0] && bad > 0) consumer = { kind: 'route', method: routes[0].method, route: routes[0].route, bad: routes[0].bad, share: routes[0].bad / bad, slow };
  if (!consumer && sp.kind === 'jobs' && bad > 0) consumer = { kind: 'job', queue: 'set-client-budget-hours', bad, share: 1 };
  return {
    ...o,
    ...sp,
    valid,
    bad,
    allowed,
    left,
    status: statusOf(left),
    consumer: bad > 0 ? consumer : undefined,
    burn: { h1: +(ratio * (0.6 + r.next())).toFixed(2), h6: +(ratio * (0.7 + r.next() * 0.6)).toFixed(2), d3: +(ratio * (0.8 + r.next() * 0.4)).toFixed(2) },
    perDay,
    burnDown,
    burnHours,
    routes,
  };
}

export const SLOS: SloRow[] = OVERVIEW.map(build);
export const sloById = (id: string) => SLOS.find((s) => s.id === id);
/** The platform SLO: is the API reachable at all (the probe's minutes). */
export const PLATFORM = sloById('admin-api')!;

/* Hard-down record: every window the API took no writes, or the probe found no ready instance. */

export interface Incident {
  start: number;
  end: number;
  down: number; // minutes
  zeroWrite?: number;
  probe?: number;
  usual?: number;
  rtoMet: boolean;
  holiday?: string;
  cause: string;
}

const qStart = (() => {
  const d = new Date(NOW);
  return new Date(d.getFullYear(), Math.floor(d.getMonth() / 3) * 3, 1).getTime();
})();
export const QUARTER = { label: `Q${Math.floor(new Date(NOW).getMonth() / 3) + 1} ${new Date(NOW).getFullYear()}`, from: qStart, allowed9995: 66 };
export const RECORD_FROM = NOW - 150 * DAY;

export const INCIDENTS: Incident[] = (() => {
  const r = rng(4242);
  const spec: [number, number, string, boolean?][] = [
    // days ago, minutes, cause, probe saw it
    [23, 1, 'API pods restarted during a node drain', true],
    [33, 3, 'connection pool exhausted after a slow migration', true],
    [40, 11, 'database failover, sign-in retried for 9 min', true],
    [31, 5, 'planned: Postgres minor upgrade'],
    [44, 2, 'load balancer health check flapped'],
    [58, 7, 'disk full on the primary, WAL archive stuck'],
    [73, 5, 'planned: move to the new cluster'],
    [88, 26, 'provider network outage in one zone'],
    [103, 4, 'certificate renewal reloaded every pod at once'],
    [121, 9, 'Redis evictions stalled the queue workers'],
    [139, 5, 'planned: kernel patch'],
  ];
  return spec.map(([d, m, cause, probe]) => {
    const start = NOW - d * DAY - r.int(1, 20) * HOUR;
    // Postgres sees whole 5-minute buckets: a 1-minute blip writes in its bucket and is missed.
    const z = m < 2 ? undefined : Math.ceil(m / 5) * 5;
    return {
      start,
      end: start + Math.max(m, z ?? 0) * MIN,
      down: z ?? m,
      zeroWrite: z,
      probe: probe ? m : undefined,
      usual: r.int(18, 140),
      rtoMet: m <= 5,
      holiday: d === 103 ? 'public holiday' : undefined,
      cause,
    };
  });
})();

export const quarters = (() => {
  const out: { label: string; minutes: number; windows: number; part: boolean }[] = [];
  const counted = INCIDENTS.filter((i) => !i.holiday);
  const prev = counted.filter((i) => i.start < qStart);
  const cur = counted.filter((i) => i.start >= qStart);
  const d = new Date(qStart - DAY);
  out.push({ label: `Q${Math.floor(d.getMonth() / 3) + 1} ${d.getFullYear()}`, minutes: prev.reduce((n, i) => n + i.down, 0), windows: prev.length, part: true });
  out.push({ label: QUARTER.label, minutes: cur.reduce((n, i) => n + i.down, 0), windows: cur.length, part: true });
  return out;
})();

export const inQuarter = INCIDENTS.filter((i) => i.start >= qStart && !i.holiday);
export const quarterMinutes = inQuarter.reduce((n, i) => n + i.down, 0);
export const lastIncident = INCIDENTS[0]!;
export const outages28 = INCIDENTS.filter((i) => i.probe !== undefined && i.start > NOW - 28 * DAY);

/** The platform's 28-day budget per day since the record began (the backtest). */
export const backtest = (() => {
  const allowed = 40_320 * 0.001;
  const pts: { t: number; v: number }[] = [];
  for (let t = RECORD_FROM + 28 * DAY; t <= NOW; t += DAY) {
    const used = INCIDENTS.filter((i) => !i.holiday && i.start > t - 28 * DAY && i.start <= t).reduce((n, i) => n + i.down, 0);
    pts.push({ t, v: 1 - used / allowed });
  }
  return pts;
})();

export const RULE: { status: Status; band: string; what: string }[] = [
  { status: 'ship', band: '≥ 50 %', what: 'Normal work.' },
  { status: 'care', band: '25–50 %', what: 'Every release ships with a tested rollback; the top budget consumer gets a ticket this sprint.' },
  { status: 'reliability', band: '0–25 %', what: 'Only small feature releases that can be switched off; half of the owning team works on the top consumers until the budget is back above 25 %.' },
  { status: 'freeze', band: '< 0', what: 'Only fixes, reliability, security and legal or billing deadlines ship until the budget is above 0 again. Exceptions need the head of engineering’s written OK.' },
];

export const TRIGGERS: { when: string; then: string; rule: string }[] = [
  { when: 'Burn rate 14.4× over 1 h and 5 min, or 6× over 6 h and 30 min', then: 'Incident: page on-call, open the incident channel, mitigate within 5 min (RTO).', rule: 'TendloSloFastBurn' },
  { when: 'One incident spends more than 20 % of a 28-day budget', then: 'Blameless postmortem within 5 working days; its actions go into the next sprint.', rule: '(read from the incident record)' },
  { when: 'A money-chain job fails after all retries', then: 'Incident: a run not recovered within 4 h counts as fully bad.', rule: 'TendloMoneyJobFailed' },
  { when: 'Burn rate 1× over 3 days and 6 h', then: 'Ticket: the budget will run out inside the window.', rule: 'TendloSloSlowBurn' },
];

export const OWNERS: { slo: string; owner: string; paged: string; reads: string }[] = [
  { slo: 'Admin API available (the platform)', owner: 'infra', paged: 'infra on-call', reads: 'infra lead' },
  { slo: 'Visit signature, month confirm, invoices, matching', owner: 'backend', paged: 'backend on-call', reads: 'backend lead' },
  { slo: 'Helper login, API without 5xx', owner: 'backend', paged: 'backend on-call', reads: 'backend lead' },
  { slo: 'Budget run, payroll export, invoice delivery', owner: 'backend', paged: 'backend on-call', reads: 'backend lead' },
  { slo: 'Helper app crash-free', owner: 'mobile', paged: 'no page (ticket)', reads: 'mobile lead' },
  { slo: 'Admin web error-free', owner: 'web', paged: 'no page (ticket)', reads: 'web lead' },
];

export const PLANNED: { title: string; text: string }[] = [
  { title: 'Planned maintenance counts', text: 'A change may spend at most 10 % of a budget, is announced 48 h ahead and counts like any other bad minute.' },
  { title: 'Third parties count', text: 'Outages of the cloud provider, the mail service and the letter service spend the budget: helpers are stopped either way.' },
  { title: 'Targets move only at the review', text: 'The platform stays at 99.9 % until one full quarter at 99.95 % or better. The policy is reviewed on the first Monday of each month.' },
];
