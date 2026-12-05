// The two apps: the Helper app (iOS and Android, one React Native code base) and the Admin web
// (the office's browser app). Session health, releases, error groups and the admin web's routes.
// Numbers agree with the overview's Platforms panel; sessions come from SESSIONS so every session
// row opens a real session page.

import { DAY, HOUR, MIN, NOW, RELEASE, rng } from './core';
import { platforms } from '../model/overview';
import { SESSIONS, type Sess } from './sessions';

export type AppId = 'helper-app' | 'admin-web';
export const APP_NAME: Record<AppId, string> = { 'helper-app': 'Helper app', 'admin-web': 'Admin web' };
export const PROJECT: Record<AppId, string> = { 'helper-app': 'tendlo-helper', 'admin-web': 'tendlo-admin' };

/* Helper app health */

export const health = {
  iOS: { ended: 2_705, crashed: 17, users: 1_240, crashedUsers: 16, crashFree: platforms.helper.ios.crashFree, crashFreeUsers: platforms.helper.ios.users },
  Android: { ended: 1_094, crashed: 1, users: 905, crashedUsers: 1, crashFree: platforms.helper.android.crashFree, crashFreeUsers: platforms.helper.android.users },
};

export interface Release {
  id: string; // ios-2.14.3+412
  platform: 'iOS' | 'Android';
  version: string; // 2.14.3+412
  sessions: number;
  crashFree: number;
  crashFreeUsers: number;
  errors: number;
  adopted: number; // ms since it reached the stores
  ota?: string;
}

export const RELEASES: Release[] = [
  { id: `ios-${RELEASE.helper}+${RELEASE.helperBuild}`, platform: 'iOS', version: `${RELEASE.helper}+${RELEASE.helperBuild}`, sessions: 2_311, crashFree: 99.26, crashFreeUsers: 98.52, errors: 31, adopted: 6 * DAY, ota: 'bundle 2.14.3-ota.2 (4 Dec)' },
  { id: 'ios-2.14.2+409', platform: 'iOS', version: '2.14.2+409', sessions: 402, crashFree: 99.75, crashFreeUsers: 99.6, errors: 5, adopted: 20 * DAY },
  { id: 'ios-2.13.0+398', platform: 'iOS', version: '2.13.0+398', sessions: 73, crashFree: 100, crashFreeUsers: 100, errors: 1, adopted: 48 * DAY },
  { id: `android-${RELEASE.android}+${RELEASE.androidBuild}`, platform: 'Android', version: `${RELEASE.android}+${RELEASE.androidBuild}`, sessions: 871, crashFree: 99.89, crashFreeUsers: 99.86, errors: 8, adopted: 6 * DAY, ota: 'bundle 2.14.3-ota.2 (4 Dec)' },
  { id: 'android-2.14.2+185', platform: 'Android', version: '2.14.2+185', sessions: 196, crashFree: 100, crashFreeUsers: 100, errors: 2, adopted: 20 * DAY },
  { id: 'android-2.13.0+176', platform: 'Android', version: '2.13.0+176', sessions: 59, crashFree: 100, crashFreeUsers: 100, errors: 0, adopted: 48 * DAY },
];
export const releaseById = (id: string) => RELEASES.find((r) => r.id === id);

const STEP = 30 * MIN;
const N = 48;
export const times = Array.from({ length: N + 1 }, (_, i) => NOW - (N - i) * STEP);
/** Daily curve: few sessions at night, a peak in the morning round and one after lunch. */
const load = (t: number) => {
  const h = (new Date(t).getHours() + new Date(t).getMinutes() / 60) % 24;
  return 0.05 + Math.exp(-((h - 9) ** 2) / 6) + 0.7 * Math.exp(-((h - 15) ** 2) / 5);
};

export const crashFreeTrend = (() => {
  const r = rng(515);
  return (['iOS', 'Android'] as const).map((p) => ({
    name: `${p} crash-free sessions`,
    points: times.map((t) => {
      const l = load(t);
      const v = r.chance(p === 'iOS' ? 0.22 : 0.03) ? 100 - (0.3 + r.next() * 1.1) / Math.max(0.6, l) : 100;
      return { t, v: l < 0.08 && r.chance(0.5) ? null : Math.max(97.5, +v.toFixed(2)) };
    }),
  }));
})();

export const adoption = (() => {
  const r = rng(616);
  const top = RELEASES.slice().sort((a, b) => b.sessions - a.sessions).slice(0, 4);
  const total = RELEASES.reduce((n, x) => n + x.sessions, 0);
  const series = top.map((rel) => ({
    name: `${rel.platform} ${rel.version}`,
    points: times.map((t) => ({ t, v: Math.round(load(t) * (rel.sessions / total) * 160 * (0.85 + r.next() * 0.3)) })),
  }));
  const restN = RELEASES.length - top.length;
  const rest = RELEASES.filter((x) => !top.includes(x)).reduce((n, x) => n + x.sessions, 0);
  series.push({ name: `${restN} other releases`, points: times.map((t) => ({ t, v: Math.round(load(t) * (rest / total) * 160 * (0.8 + r.next() * 0.4)) })) });
  return series;
})();

export interface Screen {
  name: string;
  views: number;
  loadP75: number; // ms
  errors: number;
}
export const SCREENS: Screen[] = [
  { name: 'Today', views: 9_412, loadP75: 640, errors: 3 },
  { name: 'VisitDetail', views: 6_877, loadP75: 410, errors: 2 },
  { name: 'SignVisit', views: 3_204, loadP75: 380, errors: 9 },
  { name: 'VisitReport', views: 2_981, loadP75: 520, errors: 3 },
  { name: 'Calendar', views: 2_115, loadP75: 890, errors: 1 },
  { name: 'MyMonth', views: 1_402, loadP75: 760, errors: 0 },
  { name: 'Clients', views: 1_133, loadP75: 450, errors: 0 },
  { name: 'Payslips', views: 388, loadP75: 1_120, errors: 0 },
  { name: 'SignIn', views: 351, loadP75: 300, errors: 4 },
];

/* Error groups, both apps */

export interface ErrorGroup {
  app: AppId;
  id: string;
  type: string;
  message: string;
  culprit?: string;
  platforms: Record<string, number>;
  events: number;
  users: number;
  fatal: number;
  handled: number;
  releases: Record<string, number>; // version (helper) or bundle hash (admin) -> events
  os?: Record<string, number>;
  mechanism: Record<string, number>;
  first: number;
  last: number;
  trend: number[];
  stack: string[];
  noise?: boolean;
  sessions: string[]; // session ids
  screen?: string;
}

const helperSessions = (pick: (s: Sess) => boolean, n: number, seed: number) => {
  const r = rng(seed);
  const pool = SESSIONS.filter((s) => s.app === 'helper' && pick(s));
  return Array.from(new Set(Array.from({ length: n }, () => r.pick(pool).id)));
};
const replayOf = (name: string) => SESSIONS.find((s) => s.replay === name)!.id;

function trend(seed: number, events: number, last: number) {
  const r = rng(seed);
  const out = Array.from({ length: 24 }, () => 0);
  for (let i = 0; i < events; i++) out[Math.min(23, Math.max(0, 23 - Math.floor(r.next() * 18)))]!++;
  const k = 23 - Math.floor((NOW - last) / HOUR);
  if (k >= 0 && k < 24 && !out[k]) out[k] = 1;
  return out;
}

const iosRel = `${RELEASE.helper}+${RELEASE.helperBuild}`;
const andRel = `${RELEASE.android}+${RELEASE.androidBuild}`;

const G = (g: Omit<ErrorGroup, 'trend'>, seed: number): ErrorGroup => ({ ...g, trend: trend(seed, g.events, g.last) });

export const ERRORS: ErrorGroup[] = [
  G({
    app: 'helper-app', id: 'sig-layout', type: 'EXC_BAD_ACCESS', message: '-[TLVisitSignView layoutSubviews] > KERN_INVALID_ADDRESS',
    culprit: 'TLVisitSignView.layoutSubviews (TLVisitSignView.m:212)', platforms: { iOS: 6 }, events: 6, users: 5, fatal: 6, handled: 0,
    releases: { [iosRel]: 6 }, os: { 'iOS 26.1': 4, 'iOS 18.6': 2 }, mechanism: { mach: 6 }, first: NOW - 19 * HOUR - 12 * MIN, last: NOW - 2 * HOUR - 51 * MIN, screen: 'SignVisit',
    stack: ['0  libobjc.A.dylib            objc_msgSend + 32', '1  Tendlo                     -[TLVisitSignView layoutSubviews] (TLVisitSignView.m:212)', '2  UIKitCore                  -[UIView(CALayerDelegate) layoutSublayersOfLayer:] + 2140', '3  QuartzCore                 CA::Layer::layout_if_needed(CA::Transaction*) + 504', '4  UIKitCore                  -[UIView(Hierarchy) layoutBelowIfNeeded] + 312', '5  Tendlo                     SignaturePadManager.setStrokeColor (SignaturePadManager.swift:48)', '6  React                      RCTUIManager flushUIBlocksWithCompletion: + 640'],
    sessions: helperSessions((s) => s.os === 'iOS', 6, 11),
  }, 1),
  G({
    app: 'helper-app', id: 'watchdog', type: 'WatchdogTermination', message: 'The app was terminated by the OS while in the foreground (memory)',
    platforms: { iOS: 9 }, events: 9, users: 8, fatal: 9, handled: 0, releases: { [iosRel]: 8, '2.14.2+409': 1 }, os: { 'iOS 26.1': 7, 'iOS 18.6': 2 }, mechanism: { watchdog_termination: 9 },
    first: NOW - 22 * HOUR, last: NOW - 4 * HOUR - 33 * MIN, screen: 'Calendar', stack: [], sessions: helperSessions((s) => s.os === 'iOS', 7, 12),
  }, 2),
  G({
    app: 'helper-app', id: 'sign-timeout', type: 'NetworkError', message: 'POST /v2/visits/{id}/signature timed out after 30000 ms, retrying',
    culprit: 'uploadSignature (app:///main.jsbundle)', platforms: { iOS: 10, Android: 4 }, events: 14, users: 9, fatal: 0, handled: 14,
    releases: { [iosRel]: 9, [andRel]: 4, '2.14.2+409': 1 }, os: { 'iOS 26.1': 8, 'Android 16': 3, 'iOS 18.6': 2, 'Android 15': 1 }, mechanism: { onunhandledrejection: 0, generic: 14 },
    first: NOW - 23 * HOUR, last: NOW - 14 * MIN, screen: 'SignVisit',
    stack: ['at uploadSignature (app:///main.jsbundle:1:482113)', 'at retry (app:///main.jsbundle:1:90211)', 'at SignVisitScreen.onConfirm (app:///main.jsbundle:1:511876)'],
    sessions: [replayOf('helper-sign'), ...helperSessions(() => true, 8, 13)],
  }, 3),
  G({
    app: 'helper-app', id: 'push-token', type: 'PushTokenError', message: 'no device token yet when registering for notifications',
    culprit: 'registerDevice (app:///main.jsbundle)', platforms: { iOS: 6 }, events: 6, users: 6, fatal: 0, handled: 6, releases: { [iosRel]: 6 }, os: { 'iOS 26.1': 6 }, mechanism: { generic: 6 },
    first: NOW - 21 * HOUR, last: NOW - 1 * HOUR - 42 * MIN, screen: 'SignIn',
    stack: ['at registerDevice (app:///main.jsbundle:1:301442)', 'at onSignedIn (app:///main.jsbundle:1:300871)'], sessions: helperSessions((s) => s.os === 'iOS', 6, 14),
  }, 4),
  G({
    app: 'helper-app', id: 'report-duration', type: 'TypeError', message: "Cannot read property 'durationMinutes' of undefined",
    culprit: 'VisitReportScreen.render (app:///index.android.bundle)', platforms: { Android: 3 }, events: 3, users: 3, fatal: 0, handled: 0, releases: { [andRel]: 3 }, os: { 'Android 16': 2, 'Android 14': 1 }, mechanism: { onerror: 3 },
    first: NOW - 9 * HOUR, last: NOW - 3 * HOUR - 5 * MIN, screen: 'VisitReport',
    stack: ['at VisitReportScreen.render (app:///index.android.bundle:1:622018)', 'at finishClassComponent (app:///index.android.bundle:1:118230)'], sessions: helperSessions((s) => s.os === 'Android', 3, 15),
  }, 5),
  G({
    app: 'helper-app', id: 'photo-413', type: 'UploadError', message: 'visit photo upload failed with status 413',
    culprit: 'uploadPhoto (app:///main.jsbundle)', platforms: { iOS: 2, Android: 1 }, events: 3, users: 2, fatal: 0, handled: 3, releases: { [iosRel]: 2, [andRel]: 1 }, os: { 'iOS 26.1': 2, 'Android 16': 1 }, mechanism: { generic: 3 },
    first: NOW - 16 * HOUR, last: NOW - 6 * HOUR - 20 * MIN, screen: 'VisitReport',
    stack: ['at uploadPhoto (app:///main.jsbundle:1:533019)', 'at VisitReportScreen.onAddPhoto (app:///main.jsbundle:1:529873)'], sessions: helperSessions(() => true, 3, 16),
  }, 6),
  G({
    app: 'helper-app', id: 'empty-signature', type: 'SignatureError', message: 'signature pad returned an empty image',
    culprit: 'SignaturePad.export (app:///main.jsbundle)', platforms: { iOS: 2 }, events: 2, users: 2, fatal: 0, handled: 2, releases: { [iosRel]: 2 }, os: { 'iOS 26.1': 2 }, mechanism: { generic: 2 },
    first: NOW - 12 * HOUR, last: NOW - 7 * HOUR, screen: 'SignVisit',
    stack: ['at SignaturePad.export (app:///main.jsbundle:1:540112)', 'at SignVisitScreen.onConfirm (app:///main.jsbundle:1:511880)'], sessions: helperSessions((s) => s.os === 'iOS', 2, 17),
  }, 7),
  G({
    app: 'helper-app', id: 'calendar-ds', type: 'SIGABRT', message: 'NSInternalInconsistencyException in TLCalendarDataSource',
    culprit: '-[TLCalendarDataSource collectionView:numberOfItemsInSection:]', platforms: { iOS: 1 }, events: 1, users: 1, fatal: 1, handled: 0, releases: { [iosRel]: 1 }, os: { 'iOS 26.1': 1 }, mechanism: { signalhandler: 1 },
    first: NOW - 5 * HOUR - 8 * MIN, last: NOW - 5 * HOUR - 8 * MIN, screen: 'Calendar',
    stack: ['0  CoreFoundation             __exceptionPreprocess + 164', '1  libobjc.A.dylib            objc_exception_throw + 88', '2  UIKitCore                  -[UICollectionView _endItemAnimationsWithInvalidationContext:] + 9772', '3  Tendlo                     -[TLCalendarDataSource collectionView:numberOfItemsInSection:] (TLCalendarDataSource.m:88)', '4  Tendlo                     -[TLCalendarView reloadMonth:] (TLCalendarView.m:140)'],
    sessions: helperSessions((s) => s.os === 'iOS', 1, 18),
  }, 8),
  G({
    app: 'helper-app', id: 'offline', type: 'NetworkError', message: 'The device is offline', noise: true, platforms: { iOS: 21, Android: 9 }, events: 30, users: 19, fatal: 0, handled: 30,
    releases: { [iosRel]: 21, [andRel]: 9 }, mechanism: { generic: 30 }, first: NOW - 23 * HOUR, last: NOW - 9 * MIN, stack: [], sessions: [],
  }, 9),
  G({
    app: 'admin-web', id: 'failed-fetch', type: 'TypeError', message: 'Failed to fetch', culprit: 'request (main.3f9a1c27.js)', platforms: { Web: 3 }, events: 3, users: 1, fatal: 0, handled: 0,
    releases: { '3f9a1c27': 3 }, os: { 'Chrome 143': 3 }, mechanism: { onunhandledrejection: 3 }, first: NOW - 7 * HOUR - 2 * MIN, last: NOW - 41 * MIN,
    stack: ['at request (https://admin.tendlo.example/static/js/main.3f9a1c27.js:2:118204)', 'at loadMonthClose (https://admin.tendlo.example/static/js/main.3f9a1c27.js:2:402771)', 'at onClick (https://admin.tendlo.example/static/js/main.3f9a1c27.js:2:403019)'],
    sessions: [replayOf('admin-confirm-all')],
  }, 10),
  G({
    app: 'admin-web', id: 'chunk-load', type: 'ChunkLoadError', message: 'Loading chunk 412 failed', culprit: '__webpack_require__.f.j (main.3f9a1c27.js)', platforms: { Web: 1 }, events: 1, users: 1, fatal: 0, handled: 0,
    releases: { '3f9a1c27': 1 }, os: { 'Safari 19': 1 }, mechanism: { onunhandledrejection: 1 }, first: NOW - 13 * HOUR - 30 * MIN, last: NOW - 13 * HOUR - 30 * MIN,
    stack: ['at __webpack_require__.f.j (https://admin.tendlo.example/static/js/main.3f9a1c27.js:1:4410)', 'at https://admin.tendlo.example/static/js/main.3f9a1c27.js:1:1220'],
    sessions: SESSIONS.filter((s) => s.app === 'admin' && !s.replay).slice(0, 1).map((s) => s.id),
  }, 11),
  G({
    app: 'admin-web', id: 'abort', type: 'AbortError', message: 'The user aborted a request', noise: true, platforms: { Web: 12 }, events: 12, users: 3, fatal: 0, handled: 12,
    releases: { '3f9a1c27': 12 }, mechanism: { generic: 12 }, first: NOW - 20 * HOUR, last: NOW - 1 * HOUR, stack: [], sessions: [],
  }, 12),
];

export const errorsOf = (app: AppId) => ERRORS.filter((e) => e.app === app);
export const errorById = (app: AppId, id: string) => ERRORS.find((e) => e.app === app && e.id === id);

/* Admin web */

export interface Build {
  hash: string;
  first: number;
  last: number;
  events: number;
  groups: number;
  status: 'current' | 'previous' | 'old';
}
export const BUILDS: Build[] = [
  { hash: '3f9a1c27', first: NOW - 2 * DAY - 3 * HOUR, last: NOW - 41 * MIN, events: 4, groups: 2, status: 'current' },
  { hash: 'b81e6d04', first: NOW - 9 * DAY, last: NOW - 2 * DAY - 4 * HOUR, events: 0, groups: 0, status: 'previous' },
  { hash: '71c0aa5e', first: NOW - 23 * DAY, last: NOW - 9 * DAY - 2 * HOUR, events: 0, groups: 0, status: 'old' },
];
export const buildById = (h: string) => BUILDS.find((b) => b.hash === h || `main.${b.hash}.js` === h);

export interface AdminRoute {
  path: string;
  views: number;
  sessions: number;
  staff: number;
  trend: number[];
  from: { value: string; n: number }[];
  to: { value: string; n: number }[];
  calls: { method: string; route: string; n: number; p95: number }[];
  actions: { name: string; n: number }[];
}

const ROUTE_SPEC: [string, number, number, number, [string, string][], string[]][] = [
  ['/admin/month-close', 14, 5, 3, [['GET', '/v2/admin/month-close'], ['POST', '/v2/admin/month-close/confirm-all'], ['GET', '/v2/admin/kpis']], ['Confirm all', 'Filter: unconfirmed', 'Open helper']],
  ['/admin/visits', 9, 4, 3, [['GET', '/v2/admin/visits'], ['PATCH', '/v2/admin/visits/{id}']], ['Filter: unsigned', 'Open visit', 'Export CSV']],
  ['/admin/helpers', 6, 4, 2, [['GET', '/v2/admin/helpers']], ['Search', 'Open helper']],
  ['/admin/helpers/:id', 5, 3, 2, [['GET', '/v2/admin/helpers/{id}'], ['GET', '/v2/admin/helpers/{id}/months']], ['Show month', 'Send reminder']],
  ['/admin/invoices', 5, 3, 2, [['GET', '/v2/admin/invoices'], ['POST', '/v2/admin/invoices/send']], ['Filter: not sent', 'Send batch']],
  ['/admin/clients/:id', 3, 2, 1, [['GET', '/v2/admin/clients/{id}'], ['GET', '/v2/admin/clients/{id}/budget']], ['Show budget']],
  ['/admin/matching', 3, 2, 2, [['GET', '/v2/admin/matching/requests']], ['Open request', 'Offer again']],
  ['/admin/payroll', 2, 1, 1, [['GET', '/v2/admin/payroll'], ['POST', '/v2/admin/payroll/export']], ['Export']],
  ['/admin', 11, 7, 4, [['GET', '/v2/admin/me'], ['GET', '/v2/admin/kpis']], ['Open month close', 'Open visits']],
  ['/login', 7, 7, 4, [['POST', '/v2/auth/staff/session']], ['Sign in']],
];

export const ADMIN_ROUTES: AdminRoute[] = (() => {
  const r = rng(808);
  const paths = ROUTE_SPEC.map((s) => s[0]);
  return ROUTE_SPEC.map(([path, views, sessions, staff, calls, actions]) => {
    const tr = Array.from({ length: 24 }, () => 0);
    for (let i = 0; i < views; i++) tr[r.int(8, 22)]!++;
    const others = paths.filter((p) => p !== path);
    const pickN = (k: number) => others.slice().sort(() => r.next() - 0.5).slice(0, k).map((value, i) => ({ value, n: Math.max(1, Math.round(views / (i + 2))) }));
    return {
      path,
      views,
      sessions,
      staff,
      trend: tr,
      from: path === '/login' ? [] : pickN(3),
      to: pickN(3),
      calls: calls.map(([method, route], i) => ({ method, route, n: views * (i === 0 ? 1 : r.int(1, 2)) + r.int(0, 4), p95: r.int(40, i === 1 && route.includes('confirm-all') ? 6200 : 420) })),
      actions: actions.map((name) => ({ name, n: r.int(1, Math.max(1, views)) })),
    };
  });
})();
export const adminRoute = (p: string) => ADMIN_ROUTES.find((x) => x.path === p);
export const ADMIN_SESSIONS = SESSIONS.filter((s) => s.app === 'admin');
/** The route each admin session spent its time on (the replay is on the month close). */
export const routeOfSession = (s: Sess) => (s.replay ? '/admin/month-close' : ROUTE_SPEC[Number.parseInt(s.id.slice(0, 2), 16) % 8]![0]);
