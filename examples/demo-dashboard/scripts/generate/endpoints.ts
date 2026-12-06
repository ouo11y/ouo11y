// Writes fixtures/endpoints.json and fixtures/endpoints/<route>.json (scripts/fixtures.ts): the
// backend's routes (tendlo-api, production) for the Endpoints pages. The paths are the ones the
// Sessions page's requests use, so a route here has the same sessions there; every route another
// page links to is listed. Each request row is also a log line in Loki (scripts/generate/telemetry.ts).
import { DAY, HOUR, MIN, NOW, RELEASE, rng } from '../../src/synthetic/core';
import type { Sess } from '../../src/model/sessions';
import { foldPath, keyOf, n4, reqs24, routeFile, type ApiRelease, type App, type Detail, type Ep, type ReqRow } from '../../src/model/endpoint-keys';

type Row = [method: string, route: string, flow: string, app: App, rpm: number, p50: number, p95: number, p99: number, r4: number, s5: number, req: number | null, resp: number, sqlPer: number | null, sqlShare: number | null];

// method, route, flow, app, req/min, p50, p95, p99, 4xx share, 5xx, req bytes, resp bytes, SQL/req, SQL %
const ROWS: Row[] = [
  ['GET', '/v2/helpers/{id}/visits', 'F1', 'Helper app', 15.2, 48, 152, 248, 0.004, 0, null, 12_400, 9.2, 41],
  ['GET', '/v2/notifications/count', '', 'Helper app', 13.8, 12, 26, 47, 0, 0, null, 2, 2.0, 38],
  ['GET', '/v2/app/config', '', 'Helper app', 12.9, 6, 14, 22, 0, 0, null, 46, 0, 0],
  ['GET', '/v2/helpers/{id}/clients', 'F1', 'Helper app', 7.1, 52, 168, 262, 0.011, 0, null, 14_800, 11.4, 46],
  ['GET', '/v2/visits/open-reports', 'F1', 'Helper app', 6.4, 21, 118, 214, 0.015, 0, null, 760, 4.1, 52],
  ['GET', '/v2/helpers/{id}/months/current', 'F2', 'Helper app', 5.2, 31, 139, 231, 0.002, 0, null, 2_900, 6.3, 44],
  ['GET', '/v2/invitations/helper/pending', 'F5', 'Helper app', 4.1, 38, 201, 246, 0.026, 0, null, 8_300, 7.8, 49],
  ['GET', '/v2/helpers/{id}/home', 'F1', 'Helper app', 3.8, 96, 251, 442, 0.021, 0, null, 1_480, 18.6, 58],
  ['GET', '/v2/helpers/popups', '', 'Helper app', 3.7, 64, 231, 331, 0.021, 0, null, 61, 3.0, 71],
  ['POST', '/v2/auth/helper/session', 'AUTH', 'Helper app', 2.4, 148, 236, 11_800, 0.052, 0, 168, 512, 3.0, 22],
  ['POST', '/v2/auth/helper/refresh', 'AUTH', 'Helper app', 2.2, 39, 81, 141, 0.002, 0, 172, 431, 2.0, 30],
  ['GET', '/v2/helpers/{id}/rate-levels', '', 'Helper app', 2.0, 22, 66, 184, 0.0004, 0, null, 236, 2.0, 61],
  ['GET', '/v2/helper-todos', '', 'Helper app', 1.5, 51, 94, 204, 0.025, 0, null, 4_900, 5.2, 44],
  ['POST', '/v2/webhooks/mail-events', 'F3', 'Webhook', 1.1, 16, 44, 69, 0, 0, 438, 48, 2.0, 35],
  ['GET', '/v2/health', '', 'Other', 1.0, 4, 9, 16, 0, 0, null, 15, 1.0, 40],
  ['GET', '/v2/budgets/{clientId}', 'F6', 'Helper app', 0.74, 25, 49, 52, 0.017, 0, null, 241, 3.0, 47],
  ['GET', '/v2/notifications', '', 'Helper app', 0.58, 21, 47, 74, 0.028, 0, null, 5_700, 2.0, 43],
  ['PATCH', '/v2/visits/{id}/report', 'F1', 'Helper app', 0.56, 41, 98, 176, 0.031, 0, 2_100, 380, 7.0, 39],
  ['POST', '/v2/visits', 'F1', 'Helper app', 0.54, 53, 102, 224, 0.045, 0, 129, 391, 8.0, 36],
  ['PATCH', '/v2/notifications', '', 'Helper app', 0.52, 16, 38, 61, 0, 0, 0, 0, 2.0, 41],
  ['GET', '/v2/helpers/{id}/payslips', 'F4', 'Helper app', 0.41, 44, 121, 239, 0.006, 0, null, 3_200, 4.0, 52],
  ['POST', '/v2/visits/{id}/signature', 'F1', 'Helper app', 0.36, 281, 486, 503, 0.012, 0, 49_700, 77, 49, 50],
  ['PATCH', '/v2/invitations/helper', 'F5', 'Helper app', 0.31, 33, 81, 197, 0.038, 0, 77, 104, 6.0, 41],
  ['GET', '/v2/documents/helper', 'F1', 'Helper app', 0.29, 61, 187, 344, 0.004, 0, null, 6_100, 3.0, 22],
  ['POST', '/v2/helpers/{id}/months/{month}/confirm', 'F2', 'Helper app', 0.27, 162, 244, 298, 0.019, 0, 96, 212, 22, 61],
  ['GET', '/v2/admin/me', '', 'Admin web', 0.22, 14, 31, 48, 0.008, 0, null, 640, 2.0, 37],
  ['GET', '/v2/admin/kpis', '', 'Admin web', 0.18, 312, 684, 904, 0, 0, null, 3_800, 14, 82],
  ['GET', '/v2/admin/visits', 'F1', 'Admin web', 0.16, 94, 312, 488, 0.004, 0, null, 48_200, 6.0, 64],
  ['GET', '/v2/admin/month-close', 'F2', 'Admin web', 0.12, 141, 402, 611, 0, 0, null, 22_600, 9.0, 71],
  ['GET', '/v2/admin/helpers/{id}', 'F7', 'Admin web', 0.11, 58, 141, 219, 0.009, 0, null, 9_400, 31, 68],
  ['GET', '/v2/admin/invoices', 'F3', 'Admin web', 0.09, 122, 388, 702, 0, 0, null, 31_900, 5.0, 59],
  ['GET', '/v2/admin/clients', 'F8', 'Admin web', 0.08, 84, 246, 398, 0.004, 0, null, 27_400, 4.0, 55],
  ['POST', '/v2/webhooks/post-letters', 'F3', 'Webhook', 0.07, 28, 71, 96, 0, 0, 1_240, 32, 3.0, 44],
  ['GET', '/v2/admin/matching/requests', 'F5', 'Admin web', 0.06, 104, 338, 541, 0, 0, null, 18_300, 12, 63],
  ['POST', '/v2/admin/matching/offers', 'F5', 'Admin web', 0.04, 141, 296, 377, 0.031, 0, 288, 196, 16, 52],
  ['GET', '/v2/admin/clients/{id}/budget', 'F6', 'Admin web', 0.04, 72, 189, 266, 0, 0, null, 4_100, 7.0, 61],
  ['GET', '/v2/admin/documents/{id}/contract', 'F7', 'Admin web', 0.017, 1_680, 2_420, 2_610, 0, 0, null, 184_000, 4.0, 6],
  ['GET', '/v2/admin/payroll/export', 'F4', 'Admin web', 0.012, 880, 1_640, 1_910, 0, 1, null, 412_000, 38, 71],
  ['POST', '/v2/admin/month-close/confirm-all', 'F2', 'Admin web', 0.009, 1_210, 4_870, 9_400, 0.077, 2, 54, 1_900, 410, 88],
  ['POST', '/v2/admin/invoices/calculate-all', 'F3', 'Admin web', 0.006, 2_100, 6_200, 8_900, 0, 0, 61, 2_400, 260, 91],
  ['PATCH', '/v2/admin/helpers/{id}/draft', 'F7', 'Admin web', 0.015, 58, 990, 1_120, 0.05, 0, 3_400, 820, 9.0, 33],
  ['POST', '/v2/helper-drafts/interview', 'F7', 'Other', 0.021, 74, 1_380, 1_510, 0.11, 0, 920, 140, 5.0, 12],
  ['POST', '/v2/auth/admin/session', 'AUTH', 'Admin web', 0.013, 151, 238, 251, 0.21, 0, 140, 520, 3.0, 19],
  ['GET', '/', '', 'Other', 0.9, 3, 9, 15, 1, 0, null, 138, null, null],
  // Routes the Flows, Availability and Admin web pages link to; kept last so the seeds above stay.
  ['POST', '/v2/devices/push-token', '', 'Helper app', 0.62, 18, 44, 71, 0.003, 0, 212, 24, 2.0, 36],
  ['GET', '/v2/popups', '', 'Helper app', 0.48, 27, 88, 141, 0.006, 0, null, 410, 2.0, 44],
  ['POST', '/v2/popups/{id}/viewed', '', 'Helper app', 0.21, 14, 36, 58, 0.002, 0, 38, 0, 2.0, 49],
  ['PATCH', '/v2/helpers/{id}/months/{month}', 'F2', 'Helper app', 0.19, 66, 171, 262, 0.024, 0, 640, 2_300, 9.0, 52],
  ['POST', '/v2/matching/offers', 'F5', 'Helper app', 0.08, 92, 244, 371, 0.036, 0, 310, 220, 11, 54],
  ['GET', '/v2/admin/helpers', 'F7', 'Admin web', 0.07, 118, 342, 512, 0.002, 0, null, 38_600, 6.0, 66],
  ['GET', '/v2/admin/helpers/{id}/months', 'F2', 'Admin web', 0.05, 74, 214, 330, 0.004, 0, null, 7_200, 8.0, 63],
  ['GET', '/v2/admin/clients/{id}', 'F8', 'Admin web', 0.05, 61, 172, 251, 0.007, 0, null, 11_300, 14, 61],
  ['POST', '/v2/onboarding/start', 'F7', 'Other', 0.03, 88, 211, 302, 0.041, 0, 520, 180, 6.0, 38],
  ['PATCH', '/v2/onboarding/step', 'F7', 'Other', 0.03, 46, 152, 268, 0.052, 0, 1_420, 96, 4.0, 41],
  ['GET', '/v2/admin/onboarding', 'F7', 'Admin web', 0.03, 96, 284, 431, 0, 0, null, 16_800, 7.0, 58],
  ['GET', '/v2/admin/payroll', 'F4', 'Admin web', 0.02, 204, 612, 884, 0, 0, null, 41_200, 12, 74],
  ['GET', '/v2/admin/leads', 'F8', 'Admin web', 0.02, 71, 198, 286, 0, 0, null, 9_800, 4.0, 55],
  ['POST', '/v2/onboarding/id-check', 'F7', 'Other', 0.014, 412, 1_310, 1_880, 0.09, 0, 182_000, 140, 3.0, 9],
  ['POST', '/v2/auth/staff/session', 'AUTH', 'Admin web', 0.011, 149, 231, 248, 0.17, 0, 142, 520, 3.0, 20],
  ['POST', '/v2/admin/clients/{id}/terminate', 'F8', 'Admin web', 0.002, 131, 288, 302, 0, 0, 220, 140, 18, 57],
  // Routes the Flows and Features pages link to (scripts/generate/endpoints.ts keeps every linked route listed).
  ['GET', '/v2/helpers/{id}/todos', '', 'Helper app', 0.9, 33, 88, 150, 0.01, 0, null, 3_100, 4.0, 41],
  ['GET', '/v2/helpers/{id}/budget', 'F6', 'Helper app', 0.44, 28, 71, 118, 0.008, 0, null, 380, 3.0, 48],
  ['PATCH', '/v2/todos/{id}', '', 'Helper app', 0.33, 21, 52, 90, 0.01, 0, 64, 120, 3.0, 38],
  ['PATCH', '/v2/visits/{id}', 'F1', 'Helper app', 0.22, 44, 110, 190, 0.028, 0, 420, 960, 7.0, 42],
  ['POST', '/v2/months/{id}/confirm', 'F2', 'Helper app', 0.09, 158, 251, 310, 0.02, 0, 96, 212, 22, 60],
  ['POST', '/v2/invitations/{id}/accept', 'F5', 'Helper app', 0.07, 96, 240, 330, 0.03, 0, 64, 420, 12, 51],
  ['DELETE', '/v2/visits/{id}', 'F1', 'Helper app', 0.05, 38, 96, 160, 0.02, 0, null, 0, 6.0, 44],
  ['POST', '/v2/invitations/{id}/decline', 'F5', 'Helper app', 0.05, 48, 120, 180, 0.01, 0, 88, 120, 6.0, 44],
  ['POST', '/v2/vacations', '', 'Helper app', 0.03, 66, 170, 240, 0.05, 0, 260, 340, 6.0, 40],
  ['PATCH', '/v2/admin/visits/{id}', 'F1', 'Admin web', 0.03, 52, 140, 210, 0.02, 0, 380, 920, 7.0, 46],
  ['POST', '/v2/admin/months/{id}/confirm', 'F2', 'Admin web', 0.02, 140, 320, 410, 0.03, 0, 92, 260, 18, 58],
  ['GET', '/v2/admin/letters/failed', 'F3', 'Admin web', 0.01, 61, 170, 240, 0, 0, null, 6_200, 4.0, 52],
  ['GET', '/v2/admin/payroll/runs', 'F4', 'Admin web', 0.01, 88, 240, 330, 0, 0, null, 5_400, 6.0, 60],
  ['POST', '/v2/admin/invoices/{id}/paid', 'F3', 'Admin web', 0.008, 61, 150, 220, 0.01, 0, 74, 310, 6.0, 51],
  ['PATCH', '/v2/admin/clients/{id}/budget', 'F6', 'Admin web', 0.006, 74, 190, 260, 0.03, 0, 240, 410, 9.0, 55],
  ['POST', '/v2/admin/invoices/{id}/send', 'F3', 'Admin web', 0.006, 380, 980, 1_240, 0.02, 0, 60, 280, 5.0, 18],
  ['POST', '/v2/admin/invoices/calculate', 'F3', 'Admin web', 0.004, 410, 1_200, 1_600, 0.04, 0, 96, 2_100, 64, 81],
  ['POST', '/v2/admin/invoices/send', 'F3', 'Admin web', 0.003, 920, 2_600, 3_100, 0, 0, 120, 640, 22, 34],
  ['POST', '/v2/admin/direct-debits/retry', 'F3', 'Admin web', 0.002, 640, 1_900, 2_300, 0, 0, 88, 1_100, 48, 62],
  ['POST', '/v2/admin/payroll/export', 'F4', 'Admin web', 0.001, 1_400, 3_100, 3_600, 0, 0, 80, 1_400, 44, 69],
];

const SCREENS: Record<string, string> = {
  'POST /v2/visits/{id}/signature': 'SignVisitScreen (useSignVisit.ts:48)',
  'GET /v2/helpers/{id}/visits': 'TodayScreen (useToday.ts:31)',
  'POST /v2/auth/helper/session': 'LoginScreen (useLogin.ts:22)',
  'PATCH /v2/visits/{id}/report': 'VisitReportScreen (useReport.ts:64)',
  'POST /v2/admin/month-close/confirm-all': 'Month close › Confirm all (MonthClose.tsx:118)',
  'POST /v2/helpers/{id}/months/{month}/confirm': 'MonthScreen (useConfirmMonth.ts:27)',
};

const UPSTREAMS: Record<string, { name: string; ms: number }> = {
  'POST /v2/visits/{id}/signature': { name: 'objects.tendlo.example (signature images)', ms: 71 },
  'GET /v2/admin/documents/{id}/contract': { name: 'pdf-render.internal:8090', ms: 1_480 },
  'POST /v2/auth/helper/session': { name: 'auth-sms.provider.example', ms: 38 },
  'GET /v2/admin/payroll/export': { name: 'objects.tendlo.example (exports)', ms: 210 },
};

const N1: Record<string, { op: string; table: string; times: number }> = {
  'POST /v2/admin/month-close/confirm-all': { op: 'UPDATE', table: 'monthly_visits', times: 164 },
  'POST /v2/admin/invoices/calculate-all': { op: 'SELECT', table: 'visits', times: 118 },
  'GET /v2/helpers/{id}/home': { op: 'SELECT', table: 'visit_reports', times: 14 },
};

export const ENDPOINTS: Ep[] = ROWS.map((r, i) => {
  const [method, route, flow, app, rpm, p50, p95, p99, r4, s5, req, resp, sqlPer, sqlShare] = r;
  const k = keyOf(method, route);
  const g = rng(7100 + i);
  const perDay = Array.from({ length: 7 }, (_, d) => Math.round(rpm * 1440 * (d === 6 ? 1 : [0.42, 1.18, 1.06, 1.02, 0.97, 1.09][d]! * (0.9 + g.next() * 0.2))));
  return { method, route, ...(flow ? { flow } : {}), app, rpm, p50, p95, p99, r4, s5, req, resp, sqlPer, sqlShare, ...(N1[k] ? { n1: N1[k] } : {}), ...(SCREENS[k] ? { screen: SCREENS[k] } : {}), ...(UPSTREAMS[k] ? { upstream: UPSTREAMS[k] } : {}), perDay };
});

// ----- one route -----------------------------------------------------------------------------

/** The newest requests a route page lists (Juhi lists 500; the demo keeps its fixtures small). */
const LISTED = 100;

function hashOf(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const monthOf = (t: number) => new Date(t).toISOString().slice(0, 7);

export function detail(e: Ep, sessions: Sess[]): Detail {
  const k = keyOf(e.method, e.route);
  const r = rng(hashOf(k));
  const total = reqs24(e);
  // Traffic over the day: quiet at night, a morning peak when helpers start their visits.
  const shape = (h: number) => [0.08, 0.05, 0.04, 0.04, 0.06, 0.18, 0.55, 1.2, 1.6, 1.5, 1.35, 1.3, 1.25, 1.3, 1.4, 1.45, 1.4, 1.3, 1.2, 1.0, 0.8, 0.55, 0.3, 0.15][h]!;
  const hours = Array.from({ length: 24 }, (_, i) => NOW - (23 - i) * HOUR);
  const hourOf = (t: number) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', hour12: false }).format(t)) % 24;
  const weights = hours.map((t) => shape(hourOf(t)));
  const wsum = weights.reduce((a, b) => a + b, 0);
  const perHour = weights.map((w) => Math.round((total * w) / wsum));
  const p50s = perHour.map((n) => (n ? Math.round(e.p50 * (0.82 + r.next() * 0.36)) : 0));
  const p95s = perHour.map((n) => (n ? Math.round(e.p95 * (0.86 + r.next() * 0.2)) : 0));
  const worst = p95s.reduce((m, v, i) => (v > p95s[m]! ? i : m), 0);

  // Where the time goes in one median request.
  const db = e.sqlShare != null ? Math.min(e.p50 * 0.9, (e.p50 * e.sqlShare) / 100) : 0;
  const up = e.upstream ? Math.min(e.upstream.ms, e.p50 - db) : 0;
  const pool = e.sqlPer ? Math.round(e.p50 * 0.02) : 0;
  const code = Math.max(1, e.p50 - db - up - pool);
  const split = { code: Math.round(code), pool, db: Math.round(db), up: Math.round(up), all: Math.round(code + pool + db + up), statements: Math.round(e.sqlPer ?? 0), trace: r.hex(32) };

  // Callers: apps and releases from the access log.
  const callers =
    e.app === 'Helper app'
      ? [
          { app: 'Helper app', release: `${RELEASE.helper}+${RELEASE.helperBuild} (iOS)`, n: Math.round(total * 0.69) },
          { app: 'Helper app', release: `${RELEASE.android}+${RELEASE.androidBuild} (Android)`, n: Math.round(total * 0.27) },
          { app: 'Helper app', release: '2.14.2+409 (iOS)', n: total - Math.round(total * 0.69) - Math.round(total * 0.27) },
        ]
      : e.app === 'Admin web'
        ? [{ app: 'Admin web', release: RELEASE.admin, n: total }]
        : [{ app: e.app === 'Webhook' ? 'Webhook (mail provider)' : 'unknown client', release: '–', n: total }];

  // Requests, newest first: the Sessions page's own requests of this route, then older ones.
  const rows: ReqRow[] = [];
  for (const s of sessions) {
    const app: App = s.app === 'admin' ? 'Admin web' : 'Helper app';
    if (app !== e.app) continue; // a session only calls its own app's routes
    for (const q of s.reqs) {
      if (q.method === e.method && foldPath(q.path) === e.route) {
        rows.push({ at: q.at, status: q.status, path: q.path, app, release: s.release, person: s.person.id, session: s.id, sessionShort: s.id.slice(0, 8), ms: q.ms, trace: q.trace });
      }
    }
  }
  const fromSessions = rows.length;
  const oldest = rows.reduce((m, q) => Math.min(m, q.at), NOW);
  const shown = Math.max(fromSessions, Math.min(total, LISTED));
  const c4 = n4(e);
  let fails = e.s5;
  let t = oldest;
  const step = (24 * HOUR) / Math.max(1, total);
  while (rows.length < shown) {
    t -= step * (0.3 + r.next() * 1.4);
    const bad = rows.length > fromSessions && r.chance(c4 / Math.max(1, total));
    const failed = fails > 0 && r.chance(0.5);
    if (failed) fails--;
    const status = failed ? 500 : bad ? r.pick(e.route.includes('signature') ? [400, 400, 401] : [400, 401, 404, 409, 422]) : e.method === 'POST' ? 201 : e.method === 'DELETE' ? 204 : 200;
    const admin = e.app === 'Admin web';
    const helper = e.app === 'Helper app' ? r.int(3000, 24999) : 0;
    const path = e.route
      .replace('/helpers/{id}', `/helpers/${helper || r.int(3000, 24999)}`)
      .replace('{month}', monthOf(t - 20 * DAY))
      .replace('{clientId}', String(r.int(1000, 21999)))
      .replace(/\{id\}/g, () => String(r.int(10_000, 999_999)));
    rows.push({
      at: Math.round(t),
      status,
      path,
      app: e.app,
      release: admin ? RELEASE.admin : e.app === 'Helper app' ? (r.chance(0.72) ? `${RELEASE.helper}+${RELEASE.helperBuild}` : `${RELEASE.android}+${RELEASE.androidBuild}`) : '–',
      person: admin ? `staff ${r.pick(['office-north', 'office-south', 'billing'])}` : helper ? `helper ${helper}` : '–',
      sessionShort: e.app === 'Helper app' || admin ? r.hex(8) : '–',
      ms: failed ? Math.round(e.p99 * (0.9 + r.next() * 0.3)) : Math.round(e.p50 * (0.55 + r.next() * 0.9)),
      trace: r.hex(32),
    });
  }
  rows.sort((a, b) => b.at - a.at);

  // Status codes.
  const codes = new Map<number, number>();
  const ok = total - c4 - e.s5;
  codes.set(e.method === 'POST' ? 201 : e.method === 'DELETE' ? 204 : 200, ok);
  if (c4) {
    if (k === 'POST /v2/visits/{id}/signature') {
      codes.set(400, 4);
      codes.set(401, Math.max(0, c4 - 4));
    } else {
      codes.set(401, Math.ceil(c4 * 0.55));
      codes.set(422, c4 - Math.ceil(c4 * 0.55));
    }
  }
  if (e.s5) codes.set(500, e.s5);
  const statuses = [...codes.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);

  const spans = 4 + Math.round(e.sqlPer ?? 0) + (e.upstream ? 2 : 0);
  const traces = rows.slice(0, 50).map((q) => ({ id: q.trace, at: q.at, ms: q.ms, spans, status: q.status }));
  return { hours, perHour, p50s, p95s, worst: { at: hours[worst]!, v: Math.round(p95s[worst]! * 1.02) }, split, callers, rows, total, statuses, traces };
}

// ----- releases ------------------------------------------------------------------------------

export const API_RELEASES: ApiRelease[] = [
  { version: '2026.12.4', at: NOW - 2 * DAY - 5 * HOUR - 12 * MIN, commit: 'a41c09e', by: 'CI · main', changes: 'Month close: Confirm-All in batches of 50', requests: 312_406, p95: 236, r5: 0.001, r4: 0.023, current: true, verdict: 'better', note: 'confirm-all p95 9.8 s → 4.9 s' },
  { version: '2026.12.3', at: NOW - 4 * DAY - 2 * HOUR - 40 * MIN, commit: '7be2f13', by: 'CI · main', changes: 'Signature upload: images to object storage', requests: 201_844, p95: 241, r5: 0.002, r4: 0.024, verdict: 'same', note: 'signature p95 +18 ms (upload)' },
  { version: '2026.12.2', at: NOW - 6 * DAY - 7 * HOUR - 3 * MIN, commit: 'c09d4e2', by: 'CI · hotfix', changes: 'Hotfix: helper login rate limit', requests: 214_009, p95: 238, r5: 0.004, r4: 0.031, verdict: 'better', note: 'login 401 share 7.1 % → 5.2 %' },
  { version: '2026.12.1', at: NOW - 7 * DAY - 3 * HOUR - 51 * MIN, commit: '50e8a7b', by: 'CI · main', changes: 'Payroll export streams its CSV', requests: 98_112, p95: 251, r5: 0.031, r4: 0.026, verdict: 'worse', note: '5xx on GET /v2/admin/payroll/export (fixed in 2026.12.2)' },
  { version: '2026.11.9', at: NOW - 12 * DAY - 6 * HOUR, commit: 'f3e1b88', by: 'CI · main', changes: 'Matching offers: distance index', requests: 588_301, p95: 244, r5: 0.001, r4: 0.024, verdict: 'better', note: 'matching requests p95 −41 %' },
  { version: '2026.11.8', at: NOW - 18 * DAY - 2 * HOUR, commit: '2d7710c', by: 'CI · main', changes: 'Node 24, OTel SDK 2.x', requests: 701_552, p95: 249, r5: 0.001, r4: 0.025, verdict: 'same', note: 'no route moved by more than 10 %' },
];

/** fixtures/endpoints.json, and one fixtures/endpoints/<route>.json per route. */
export function endpointsFixtures(sessions: Sess[]) {
  const details = new Map(ENDPOINTS.map((e) => [routeFile(e), detail(e, sessions)]));
  return { list: { endpoints: ENDPOINTS, releases: API_RELEASES }, details };
}
