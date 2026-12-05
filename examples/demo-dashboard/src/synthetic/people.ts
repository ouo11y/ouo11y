// The People pages' data: helpers, clients, staff and anonymous phones of the fictional Tendlo.
// Helpers and staff come from the sessions (src/synthetic/sessions.ts), so every helper id a
// session names has a page; clients are a seeded pool the helpers visit. Every name is invented
// (fairy-tale surnames on purpose), every IP address is from the documentation ranges.

import { DAY, DOMAIN, HOUR, MIN, NOW, RELEASE, lastMonth, month, rng } from './core';
import { SESSIONS, errs, type Sess } from './sessions';

export interface Count {
  value: string;
  n: number;
}

const FIRST = ['Alba', 'Bertil', 'Cosima', 'Dorian', 'Elske', 'Fenna', 'Gustl', 'Hedda', 'Ivo', 'Juna', 'Kasimir', 'Liesl', 'Matti', 'Nelke', 'Okko', 'Pippa', 'Quirin', 'Rike', 'Sverre', 'Tilda', 'Ulla', 'Vito', 'Wanda', 'Xaver', 'Yella', 'Zeno'];
const LAST = ['Larkspur', 'Quillfeather', 'Mossbottom', 'Thistlewick', 'Brambleton', 'Copperkettle', 'Fernwhistle', 'Puddingstone', 'Ottersby', 'Wickerbrand', 'Haverpenny', 'Nettlecombe', 'Marrowby', 'Tumbledown', 'Plumtree', 'Gooseberry', 'Snailwood', 'Teacosy', 'Buttonhook', 'Pebblemarsh'];
const STREETS = ['Am Kesselgrund', 'Teekannenweg', 'Hummelgasse', 'Zwirnstraße', 'Laternenpfad', 'Mühlsteinring', 'Pflaumenallee', 'Kieselbogen'];

const seedOf = (s: string) => {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
};
const nameOf = (seed: string) => {
  const r = rng(seedOf('name' + seed));
  return `${r.pick(FIRST)} ${r.pick(LAST)}`;
};
const ipOf = (r: ReturnType<typeof rng>) => `${r.pick(['192.0.2', '198.51.100', '203.0.113'])}.${r.int(2, 254)}`;
const addressOf = (r: ReturnType<typeof rng>) => `${r.pick(STREETS)} ${r.int(1, 48)}, ${r.int(10115, 14199)} Berlin`;
const phoneOf = (r: ReturnType<typeof rng>) => `+49 30 5550 ${r.int(1000, 9999)}`;
export const eur = (v: number) => `€${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const LAST_MONTH = month(lastMonth);
export const THIS_MONTH = month(NOW);

/* ---------- Counts over the whole 24 hours (c1) ---------- */

export const summary = { helpers: 1318, admins: 4, logins: 61, loginsFailed: 19, anonymousSessions: 47, anonymousRequests: 2_904 };

/* ---------- Clients: a seeded pool ---------- */

export type Close = { text: string; tone: 'good' | 'warn' | 'bad' | 'quiet' };

export interface HelperClient {
  client: string;
  since: number;
  close: Close;
  lastSigned: number;
  thisSigned: number;
  thisPlanned: number;
  lastVisit: number;
}

const CLIENT_IDS = (() => {
  const r = rng(4101);
  const ids = new Set<string>();
  while (ids.size < 160) ids.add(String(r.int(41000, 48999)));
  return [...ids];
})();

/* ---------- Helpers: one per helper id in the sessions ---------- */

export interface Helper {
  id: string;
  name: string;
  phone: string;
  address: string;
  sessions: Sess[];
  firstSeen: number;
  lastSeen: number;
  requests: number;
  days: { label: string; n: number }[];
  byHour: number[];
  ips: Count[];
  userAgents: Count[];
  versions: Count[];
  errors4xx: number;
  errors5xx: number;
  appErrors: number;
  errors: { title: string; culprit: string; platform: string; events: number; lastSeen: number; fatal: boolean }[];
  clients: HelperClient[];
  invoice: { status: 'confirmed' | 'exported' | 'open'; amount: number; hours: number };
  onboarding: { done: boolean; at: number };
}

const ERRORS = [
  { title: 'TypeError: undefined is not an object (evaluating visit.client.budget)', culprit: 'VisitReportScreen' },
  { title: 'SignaturePad: canvas has zero size', culprit: 'SignatureSheet.onLayout' },
  { title: 'Network request failed', culprit: 'api/visits.ts in patchReport' },
  { title: 'AxiosError: timeout of 15000ms exceeded', culprit: 'api/client.ts' },
];

function closeOf(r: ReturnType<typeof rng>, signed: number): Close {
  if (signed === 0) return { text: 'no visit', tone: 'quiet' };
  const x = r.next();
  if (x < 0.72) return { text: `confirmed ${r.int(1, 4)} ${month(NOW).slice(0, 3)} ${r.chance(0.8) ? 'by the helper' : 'by an admin'} · ${signed} visits`, tone: 'good' };
  if (x < 0.95) return { text: `open · ${signed} visit${signed === 1 ? '' : 's'} signed, not confirmed`, tone: 'warn' };
  return { text: `declined · ${signed} visits signed`, tone: 'bad' };
}

function buildHelper(id: string, sessions: Sess[]): Helper {
  const r = rng(seedOf('helper' + id));
  // A helper linked from another page (an invoice, an alert) may have no session in the newest
  // hour: its phone and last visit come from a second seed, so the draws of r stay the same.
  const idle = rng(seedOf('idle' + id));
  const s0 = sessions[0];
  const idleOs = idle.chance(0.71) ? 'iOS' : 'Android';
  const lastSeen = s0 ? Math.max(...sessions.map((s) => s.start + s.lengthMs)) : NOW - idle.int(2, 30) * HOUR;
  const today = sessions.reduce((n, s) => n + s.reqs.length, 0);
  const yesterday = r.chance(0.8) ? r.int(20, 240) : 0;
  const byHour = Array.from({ length: 24 }, () => 0);
  const nowHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', hour12: false }).format(NOW)) % 24;
  byHour[nowHour] = today;
  for (let i = 0; i < r.int(1, 4); i++) byHour[r.int(6, 21)]! += r.int(4, 60);
  const requests = byHour.reduce((a, b) => a + b, 0) + yesterday;
  const ipA = ipOf(r);
  const ipB = ipOf(r);
  const share = Math.round(requests * (0.55 + r.next() * 0.35));
  const os = s0?.os ?? idleOs;
  const release = s0?.release ?? (os === 'iOS' ? `${RELEASE.helper}+${RELEASE.helperBuild}` : `${RELEASE.android}+${RELEASE.androidBuild}`);
  const e4 = sessions.reduce((n, s) => n + errs(s).c4, 0);
  const e5 = sessions.reduce((n, s) => n + errs(s).c5, 0);
  const crashed = sessions.some((s) => s.crashed);
  const errors: Helper['errors'] = [];
  if (crashed) errors.push({ ...ERRORS[1]!, platform: os, events: 1, lastSeen, fatal: true });
  if (r.chance(0.18)) errors.push({ ...r.pick(ERRORS.slice(2)), platform: os, events: r.int(1, 9), lastSeen: lastSeen - r.int(5, 300) * MIN, fatal: false });
  const k = r.int(1, 5);
  const clients: HelperClient[] = [];
  const used = new Set<string>();
  for (let i = 0; i < k; i++) {
    const c = r.pick(CLIENT_IDS);
    if (used.has(c)) continue;
    used.add(c);
    const lastSigned = r.chance(0.9) ? r.int(2, 14) : 0;
    clients.push({
      client: c,
      since: NOW - r.int(40, 700) * DAY,
      close: closeOf(r, lastSigned),
      lastSigned,
      thisSigned: r.int(0, 4),
      thisPlanned: r.int(0, 6),
      lastVisit: NOW - r.int(0, 9) * DAY - r.int(1, 10) * HOUR,
    });
  }
  const hours = clients.reduce((n, c) => n + c.lastSigned, 0) * (1.5 + r.int(0, 2) * 0.5);
  return {
    id,
    name: nameOf('h' + id),
    phone: phoneOf(r),
    address: addressOf(r),
    sessions,
    firstSeen: NOW - (yesterday ? r.int(20, 40) : r.int(1, 12)) * HOUR,
    lastSeen,
    requests,
    days: [
      { label: 'yesterday', n: yesterday },
      { label: 'today', n: requests - yesterday },
    ],
    byHour,
    ips: [
      { value: ipA, n: share },
      ...(requests - share > 0 ? [{ value: ipB, n: requests - share }] : []),
    ],
    userAgents: [{ value: os === 'iOS' ? `Tendlo/${release.split('+')[0]} CFNetwork/3826 Darwin/25.1.0` : 'okhttp/4.12.0', n: requests }],
    versions: [{ value: release.split('+')[0]!, n: today || requests }, ...(yesterday && r.chance(0.3) ? [{ value: '2.14.2', n: yesterday }] : [])],
    errors4xx: e4,
    errors5xx: e5,
    appErrors: errors.reduce((n, e) => n + e.events, 0),
    errors,
    clients,
    invoice: { status: r.pick(['confirmed', 'exported', 'exported', 'open'] as const), amount: Math.round(hours * (17.5 + r.int(0, 4)) * 100) / 100, hours },
    onboarding: { done: r.chance(0.93), at: NOW - r.int(30, 600) * DAY },
  };
}

export const HELPERS: Helper[] = (() => {
  const by = new Map<string, Sess[]>();
  for (const s of SESSIONS) {
    if (s.person.kind !== 'helper') continue;
    const id = s.person.id.split(' ')[1]!;
    by.set(id, [...(by.get(id) ?? []), s]);
  }
  return [...by.entries()].map(([id, ss]) => buildHelper(id, ss));
})();
export const helperById = (id: string) => HELPERS.find((h) => h.id === id) ?? (/^\d{4,5}$/.test(id) ? buildHelper(id, []) : undefined);

/* ---------- Clients ---------- */

export interface Client {
  id: string;
  known: boolean;
  name: string;
  phone: string;
  address: string;
  care: string;
  since: number;
  status: string;
  channel: { email: boolean; post: boolean };
  budget: { month: string; hours: number; setAt: number }[];
  orders: { id: string; created: number; loops: number; invited: number; state: Close; helper?: string; auto: boolean }[];
  helpers: (HelperClient & { helper: string })[];
  invoices: { id: string; date: number; status: string; paid: boolean; amount: number; delivery: Close }[];
  touches: { at: number; staff: string; method: string; path: string; status: number; trace: string }[];
}

const STAFF_IDS = ['office-north', 'office-south', 'billing', 'support'];

export function clientById(id: string): Client {
  const r = rng(seedOf('client' + id));
  const helpers = HELPERS.flatMap((h) => h.clients.filter((c) => c.client === id).map((c) => ({ ...c, helper: h.id })));
  const known = helpers.length > 0 || CLIENT_IDS.includes(id);
  const waiting = helpers.length === 0 || r.chance(0.15);
  const orders: Client['orders'] = [];
  if (waiting) {
    const days = r.int(2, 19);
    orders.push({ id: String(r.int(700000, 799999)), created: NOW - days * DAY, loops: r.int(1, 4), invited: r.int(3, 40), state: { text: `waiting for a helper · ${days} days`, tone: days > 10 ? 'bad' : 'warn' }, auto: r.chance(0.5) });
  }
  for (const h of helpers) {
    orders.push({ id: String(r.int(600000, 699999)), created: h.since, loops: r.int(1, 3), invited: r.int(2, 25), state: { text: 'first visit confirmed', tone: 'good' }, helper: h.helper, auto: r.chance(0.5) });
  }
  const email = r.chance(0.7);
  const post = !email || r.chance(0.3);
  const invoices: Client['invoices'] = Array.from({ length: r.int(2, 5) }, (_, i) => {
    const date = NOW - (i + 1) * 30 * DAY + r.int(-3, 3) * DAY;
    const lost = i === 0 && email && r.chance(0.15);
    const delivery: Close = r.chance(0.2)
      ? { text: 'in an insurer batch', tone: 'quiet' }
      : lost
        ? { text: 'email lost (bounced)', tone: 'bad' }
        : { text: [email && 'email delivered', post && 'letter sent'].filter(Boolean).join(' · '), tone: 'good' };
    return { id: `R-${2026}-${r.int(10000, 99999)}`, date, status: i === 0 ? 'sent' : 'settled', paid: i > 0 || r.chance(0.4), amount: Math.round(r.int(8, 24) * 3 * 37.9 * 100) / 100, delivery };
  });
  const touches: Client['touches'] = Array.from({ length: known ? r.int(0, 9) : 0 }, () => {
    const m = r.pick(['GET', 'GET', 'GET', 'PATCH', 'POST']);
    const p = m === 'GET' ? r.pick([`/v2/admin/clients/${id}`, `/v2/admin/clients/${id}/visits`, `/v2/admin/clients/${id}/invoices`]) : m === 'PATCH' ? `/v2/admin/clients/${id}/budget` : `/v2/admin/clients/${id}/notes`;
    return { at: NOW - r.int(1, 23 * 60) * MIN, staff: r.pick(STAFF_IDS), method: m, path: p, status: r.chance(0.08) ? r.pick([400, 409, 500]) : m === 'POST' ? 201 : 200, trace: r.hex(32) };
  }).sort((a, b) => b.at - a.at);
  return {
    id,
    known,
    name: nameOf('c' + id),
    phone: phoneOf(r),
    address: addressOf(r),
    care: `care level ${r.int(1, 4)} · ${r.pick(['shopping and walks', 'cleaning, no ladders', 'company and reading aloud', 'shopping, cat at home'])}`,
    since: NOW - r.int(60, 1400) * DAY,
    status: r.chance(0.9) ? 'active' : 'paused',
    channel: { email, post },
    budget: r.chance(0.9) ? [{ month: LAST_MONTH, hours: r.int(8, 30), setAt: lastMonth - r.int(10, 14) * DAY }, { month: THIS_MONTH, hours: r.int(8, 30), setAt: NOW - r.int(4, 6) * DAY }] : [],
    orders,
    helpers,
    invoices,
    touches,
  };
}

/** Clients a helper sees, for the People page footer: a few with an open order. */
export const SOME_CLIENTS = CLIENT_IDS.slice(0, 3);

/* ---------- Staff ---------- */

export interface Staff {
  id: string;
  name: string;
  email: string;
  team: string;
  sessions: Sess[];
  lastSeen: number;
  firstSeen: number;
  requests: number;
  errors4xx: number;
  errors5xx: number;
  days: { label: string; n: number }[];
  byHour: number[];
  routes: Count[];
  failed: { at: number; status: number; path: string; trace: string }[];
  runs: { id: string; at: number; what: string; status: 'done' | 'failed' | 'running'; result: string }[];
  errors: { title: string; culprit: string; events: number; lastSeen: number }[];
  ips: Count[];
  userAgents: Count[];
}

const TEAMS: Record<string, string> = { 'office-north': 'Office north', 'office-south': 'Office south', billing: 'Billing', support: 'Support' };

function buildStaff(id: string): Staff {
  const r = rng(seedOf('staff' + id));
  const sessions = SESSIONS.filter((s) => s.person.id === `staff ${id}`);
  const name = nameOf('s' + id);
  const routes: Count[] = [
    ['GET /v2/admin/visits?status={status}', r.int(40, 400)],
    ['GET /v2/admin/kpis', r.int(20, 120)],
    ['GET /v2/admin/helpers/{id}', r.int(10, 200)],
    ['GET /v2/admin/clients/{id}', r.int(10, 200)],
    ['GET /v2/admin/month-close', r.int(5, 80)],
    ['GET /v2/admin/invoices', r.int(2, 60)],
    ['PATCH /v2/admin/clients/{id}/budget', r.int(0, 30)],
    ['POST /v2/admin/month-close/confirm-all', id === 'billing' || id === 'office-north' ? r.int(1, 3) : 0],
  ]
    .filter(([, n]) => (n as number) > 0)
    .map(([value, n]) => ({ value: value as string, n: n as number }))
    .sort((a, b) => b.n - a.n);
  const requests = routes.reduce((n, x) => n + x.n, 0);
  const failed = Array.from({ length: r.int(0, 6) }, () => ({
    at: NOW - r.int(5, 23 * 60) * MIN,
    status: r.pick([400, 403, 404, 409, 409, 500]),
    path: r.pick(['PATCH /v2/admin/clients/{id}/budget', 'GET /v2/admin/helpers/{id}', 'POST /v2/admin/month-close/confirm-all', 'GET /v2/admin/invoices?month=prev']).replace('{id}', String(r.int(10000, 48999))),
    trace: r.hex(32),
  })).sort((a, b) => b.at - a.at);
  const runs: Staff['runs'] =
    id === 'billing' || id === 'office-north'
      ? [
          { id: `run-${r.hex(6)}`, at: NOW - r.int(30, 600) * MIN, what: `Confirm all · ${LAST_MONTH} month close`, status: 'done', result: `${r.int(180, 320)} months confirmed, ${r.int(0, 6)} skipped` },
          ...(id === 'billing' ? [{ id: `run-${r.hex(6)}`, at: NOW - r.int(700, 1300) * MIN, what: `Client invoices · ${LAST_MONTH}`, status: 'done' as const, result: `${r.int(1100, 1400)} invoices, ${r.int(2, 9)} failed delivery` }] : []),
        ]
      : [];
  const byHour = Array.from({ length: 24 }, (_, h) => (h >= 7 && h <= 18 ? r.int(0, Math.round(requests / 6)) : 0));
  const e4 = failed.filter((f) => f.status < 500).length;
  return {
    id,
    name,
    email: `${name.split(' ')[0]!.toLowerCase()}.${name.split(' ')[1]!.toLowerCase()}@${DOMAIN}`,
    team: TEAMS[id] ?? id,
    sessions,
    lastSeen: sessions.length ? Math.max(...sessions.map((s) => s.start + s.lengthMs)) : NOW - r.int(30, 300) * MIN,
    firstSeen: NOW - r.int(20, 30) * HOUR,
    requests,
    errors4xx: e4,
    errors5xx: failed.length - e4,
    days: [
      { label: 'yesterday', n: Math.round(requests * 0.55) },
      { label: 'today', n: requests - Math.round(requests * 0.55) },
    ],
    byHour,
    routes,
    failed,
    runs,
    errors: r.chance(0.5) ? [{ title: "TypeError: Cannot read properties of null (reading 'rows')", culprit: 'MonthCloseTable', events: r.int(1, 5), lastSeen: NOW - r.int(10, 600) * MIN }] : [],
    ips: [{ value: ipOf(r), n: requests }],
    userAgents: [{ value: 'Chrome 143 · macOS 26', n: requests }],
  };
}

export const STAFF: Staff[] = STAFF_IDS.map(buildStaff);
export const staffById = (id: string) => STAFF.find((s) => s.id === id);

/* ---------- Anonymous phones ---------- */

export interface Anonymous {
  replay: string;
  session?: Sess;
  start: number;
  end: number;
  os: string;
  device: string;
  release: string;
  failedLogins: number;
  logins: number;
  crashed: boolean;
  steps: { at: number; side: 'app' | 'request'; what: string; bad: boolean; trace?: string }[];
}

export function anonymousById(replay: string): Anonymous {
  const r = rng(seedOf('anon' + replay));
  const s = SESSIONS.find((x) => x.id === replay);
  const start = s?.start ?? NOW - r.int(30, 600) * MIN;
  const os = s?.os ?? (r.chance(0.7) ? 'iOS' : 'Android');
  const steps: Anonymous['steps'] = [{ at: start, side: 'app', what: 'App opened', bad: false }];
  let t = start + 1500;
  steps.push({ at: t, side: 'request', what: 'GET /v2/app/config → 200', bad: false, trace: r.hex(32) });
  steps.push({ at: (t += 4000), side: 'app', what: 'Screen: Sign in', bad: false });
  const tries = r.int(1, 4);
  let failed = 0;
  for (let i = 0; i < tries; i++) {
    const ok = i === tries - 1 && r.chance(0.3);
    t += r.int(6, 25) * 1000;
    steps.push({ at: t, side: 'app', what: 'Tapped “Sign in”', bad: false });
    steps.push({ at: t + 300, side: 'request', what: `POST /v2/auth/helper/session → ${ok ? 201 : 401}`, bad: !ok, trace: r.hex(32) });
    if (!ok) failed++;
  }
  if (failed === tries) {
    steps.push({ at: (t += 8000), side: 'app', what: 'Screen: Forgot password', bad: false });
    steps.push({ at: (t += 12000), side: 'app', what: 'App sent to background', bad: false });
  }
  return {
    replay,
    session: s,
    start,
    end: Math.max(t, s ? s.start + s.lengthMs : 0),
    os,
    device: os === 'iOS' ? 'iPhone 15 · iOS 26.1' : 'Pixel 8 · Android 16',
    release: s?.release ?? '2.14.3',
    failedLogins: failed,
    logins: tries,
    crashed: !!s?.crashed,
    steps,
  };
}

export const ANONYMOUS = SESSIONS.filter((s) => s.person.kind === 'anonymous');
