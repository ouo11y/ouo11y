import { MIN, NOW, RELEASE, rng } from './core';

export type AppKind = 'helper' | 'admin';
export type ReplayName = 'helper-sign' | 'admin-confirm-all';

export interface Req {
  at: number; // epoch ms
  method: string;
  path: string;
  status: number;
  ms: number;
  trace: string;
}

export interface Sess {
  id: string; // 32 hex, like a replay id
  app: AppKind;
  os: 'iOS' | 'Android' | 'Web';
  release: string;
  person: { kind: 'helper' | 'staff' | 'anonymous'; id: string };
  start: number;
  lengthMs: number;
  live: boolean;
  reqs: Req[];
  replay?: ReplayName;
  crashed?: boolean;
  client: string;
}

const HELPER_PATHS = (h: string) => [
  ['GET', '/v2/app/config'],
  ['POST', '/v2/auth/helper/session'],
  ['GET', `/v2/helpers/${h}/visits?day=today`],
  ['GET', '/v2/notifications/count'],
  ['GET', `/v2/helpers/${h}/clients`],
  ['GET', '/v2/visits/open-reports'],
  ['GET', '/v2/invitations/helper/pending'],
  ['GET', `/v2/helpers/${h}/months/current`],
  ['PATCH', '/v2/visits/{id}/report'],
  ['POST', '/v2/visits/{id}/signature'],
  ['GET', `/v2/helpers/${h}/payslips`],
  ['GET', '/v2/documents/helper'],
];
const ADMIN_PATHS = [
  ['GET', '/v2/admin/me'],
  ['GET', '/v2/admin/kpis?month=current'],
  ['GET', '/v2/admin/month-close?month=prev'],
  ['GET', '/v2/admin/visits?status=unsigned'],
  ['GET', '/v2/admin/invoices?month=prev'],
  ['POST', '/v2/admin/month-close/confirm-all'],
  ['GET', '/v2/admin/helpers/{id}'],
];

function build(): Sess[] {
  const r = rng(20261205);
  const out: Sess[] = [];
  const window = 60 * MIN; // newest hour of the 24, newest first
  for (let i = 0; i < 113; i++) {
    const start = NOW - Math.round((i / 113) * window) - r.int(5, 50) * 1000;
    const admin = i % 19 === 7;
    const ios = r.chance(0.71);
    const helperId = String(r.int(3000, 24999));
    const anon = !admin && r.chance(0.02);
    const app: AppKind = admin ? 'admin' : 'helper';
    const n = admin ? r.int(6, 30) : r.int(1, 60);
    const lengthMs = admin ? r.int(90, 1400) * 1000 : Math.min(n * r.int(2500, 4500), r.int(1, 150) * 1000);
    const paths = admin ? ADMIN_PATHS : HELPER_PATHS(helperId);
    const reqs: Req[] = [];
    const bad4 = r.chance(0.22) ? r.int(1, 6) : 0;
    const bad5 = r.chance(0.03) ? 1 : 0;
    for (let k = 0; k < n; k++) {
      const [method, p] = k < 3 ? paths[k]! : r.pick(paths);
      const path = p!.replace('{id}', String(r.int(80000, 99999)));
      let status = method === 'POST' ? 201 : 200;
      if (k >= 2 && k - 2 < bad4) status = r.pick([400, 401, 404, 409, 422]);
      if (k === n - 1 && bad5) status = 500;
      reqs.push({ at: start + Math.round((k / Math.max(1, n)) * lengthMs), method: method!, path, status, ms: r.int(18, status >= 500 ? 3200 : 640), trace: r.hex(32) });
    }
    reqs.sort((a, b) => a.at - b.at);
    // An anonymous phone never got past the sign-in screen: the app config, then failed logins.
    // Rewritten after the draws so the rng sequence, and every other session, stays the same.
    if (anon) {
      reqs.splice(4);
      reqs.forEach((q, k) => Object.assign(q, k === 0 ? { method: 'GET', path: '/v2/app/config', status: 200 } : { method: 'POST', path: '/v2/auth/helper/session', status: 401 }));
    }
    out.push({
      id: r.hex(32),
      app,
      os: admin ? 'Web' : ios ? 'iOS' : 'Android',
      release: admin ? RELEASE.admin : ios ? `${RELEASE.helper}+${RELEASE.helperBuild}` : `${RELEASE.android}+${RELEASE.androidBuild}`,
      person: admin ? { kind: 'staff', id: `staff ${r.pick(['office-north', 'office-south', 'billing', 'support'])}` } : anon ? { kind: 'anonymous', id: 'anonymous' } : { kind: 'helper', id: `helper ${helperId}` },
      start,
      lengthMs,
      live: NOW - (start + lengthMs) < 15 * MIN,
      reqs,
      crashed: !admin && r.chance(0.012),
      client: admin ? 'Chrome 143 · macOS' : ios ? 'iOS 26.1 · iPhone 15' : 'Android 16 · Pixel 8',
    });
  }
  // Two sessions carry a replay: their activity comes from the recording itself.
  out[0] = { ...out[0]!, app: 'helper', os: 'iOS', release: `${RELEASE.helper}+${RELEASE.helperBuild}`, person: { kind: 'helper', id: 'helper 23376' }, replay: 'helper-sign', lengthMs: 34_000, live: true, client: 'iOS 26.1 · iPhone 15' };
  out[4] = { ...out[4]!, app: 'admin', os: 'Web', release: RELEASE.admin, person: { kind: 'staff', id: 'staff office-north' }, replay: 'admin-confirm-all', lengthMs: 18_000, client: 'Chrome 143 · macOS' };
  return out;
}

export const SESSIONS = build();
export const sessionById = (id: string) => SESSIONS.find((s) => s.id === id || s.id.startsWith(id));

export const errs = (s: Sess) => ({
  c4: s.reqs.filter((q) => q.status >= 400 && q.status < 500).length,
  c5: s.reqs.filter((q) => q.status >= 500).length,
});

export const tiles = {
  live: SESSIONS.filter((s) => s.live).length,
  helper: { total: 3912, ios: 2786, android: 1126, median: '0:41', p90: '1:52' },
  admin: 11,
  endedWithErrors: { pct: 0.5, n: 9, of: 1712 },
  crashed: 6,
  network: { sessions: 37, failed: 41 },
  failedLogins: { n: 22, never: 51 },
  signatureRejected: 4,
};
