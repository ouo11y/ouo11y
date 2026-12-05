// Access & clearance and Settings › Clearance groups: what each level unlocks, who holds it, the
// backend's routes and the level each refuses below, and the audit log of reads that needed c3 or
// more. Every holder is invented; the audit log is generated relative to NOW.

import { HELPERS, STAFF } from './people';
import { SESSIONS } from './sessions';
import { HOUR, MIN, NOW, rng } from './core';

export const REALM_FILE = 'deploy/keycloak/realm/users-tendlo.yaml';

export const LEVEL_TEXT: { level: number; unlocks: string; group: string; howTo: string }[] = [
  { level: 1, unlocks: 'Aggregates: counts, rates, percentiles, money totals', group: 'clearance-c1', howTo: 'default: every Grafana user, no clearance group' },
  { level: 2, unlocks: 'Rows by pseudonymous id: sessions, replays, example traces, a helper or client by id', group: 'clearance-c2', howTo: 'a PR to users-tendlo.yaml; held until a PR removes it' },
  { level: 3, unlocks: 'Who a person is: names, staff ids, IP addresses, devices', group: 'clearance-c3', howTo: 'a PR to users-tendlo.yaml, approved by the data protection lead' },
  { level: 4, unlocks: 'Money per row: invoice and payroll amounts, budget hours', group: 'clearance-c4', howTo: 'a PR to users-tendlo.yaml, approved by finance' },
  { level: 5, unlocks: 'Personal data: phone, address, care notes', group: 'clearance-c5', howTo: 'a PR to users-tendlo.yaml, approved by the data protection lead and the CEO' },
];

export interface RouteRule {
  route: string;
  section: string;
  path?: string; // the page it serves
  what: string;
  level: number;
  identity?: string; // removed below c3
}

export const ROUTES: RouteRule[] = [
  { route: 'GET /me', section: 'Every page', what: 'your login and level (the clearance pill)', level: 1 },
  { route: 'GET /overview', section: 'Overview', path: 'overview', what: 'the money chain, error budget, alerts', level: 1 },
  { route: 'GET /flows', section: 'Flows', path: 'flows', what: 'flow counts and conversion', level: 1 },
  { route: 'GET /flows/{id}/rows', section: 'Flows', path: 'flows', what: 'the visits or invoices stuck in a step', level: 2, identity: 'helper and client ids' },
  { route: 'GET /features', section: 'Features', path: 'features', what: 'feature use per release', level: 1 },
  { route: 'GET /audit/money', section: 'Money audit', path: 'invoice-audit', what: 'totals per month and step', level: 1 },
  { route: 'GET /audit/money/{helper}/{month}', section: 'Money audit', path: 'invoice-audit', what: "one helper's month: amounts per visit", level: 4 },
  { route: 'GET /audit/export', section: 'Money audit', path: 'invoice-audit', what: 'the payroll export file', level: 4 },
  { route: 'GET /business-alerts', section: 'Business alerts', path: 'business-alerts', what: 'alert states and counts', level: 1 },
  { route: 'GET /endpoints', section: 'Endpoints', path: 'endpoints', what: 'rate, errors, latency per route', level: 1 },
  { route: 'GET /endpoints/examples', section: 'Endpoints', path: 'endpoints', what: 'example traces of a route', level: 2, identity: 'user ids on spans' },
  { route: 'GET /database', section: 'Database', path: 'database', what: 'query stats, locks, replication', level: 1 },
  { route: 'GET /jobs', section: 'Jobs', path: 'jobs', what: 'job runs and durations', level: 1 },
  { route: 'GET /jobs/{id}/rows', section: 'Jobs', path: 'jobs', what: 'the rows a run skipped or failed', level: 2 },
  { route: 'GET /apps/{app}/errors', section: 'Helper app, Admin web', path: 'helper-app', what: 'error groups, crash-free rate', level: 1 },
  { route: 'GET /apps/{app}/errors/{id}/sessions', section: 'Helper app, Admin web', path: 'helper-app', what: 'the sessions of an error', level: 2, identity: 'helper ids' },
  { route: 'GET /sessions', section: 'Sessions', path: 'sessions', what: 'one row per session', level: 2, identity: 'helper ids' },
  { route: 'GET /sessions/{id}', section: 'Sessions', path: 'sessions', what: 'the replay, timeline, traces and logs', level: 2 },
  { route: 'GET /sessions/{id} (staff)', section: 'Sessions', path: 'sessions', what: 'an Admin web session', level: 3 },
  { route: 'GET /people/summary', section: 'People', path: 'people', what: 'people counts, login failures', level: 1 },
  { route: 'GET /people', section: 'People', path: 'people', what: 'helpers active, by id', level: 2 },
  { route: 'GET /people/helper/{id}', section: 'People', path: 'people', what: "a helper's usage, sessions, business record", level: 2, identity: 'name, IP addresses, user agents' },
  { route: 'GET /people/helper/{id}/invoice', section: 'People', path: 'people', what: "a helper's invoice amount", level: 4 },
  { route: 'GET /people/client/{id}', section: 'People', path: 'people', what: "a client's record, orders, invoices", level: 2, identity: 'name, phone, staff ids' },
  { route: 'GET /people/client/{id}/budget', section: 'People', path: 'people', what: 'budget hours and invoice amounts', level: 4 },
  { route: 'GET /people/client/{id}/personal', section: 'People', path: 'people', what: 'address and care notes', level: 5 },
  { route: 'GET /people/staff/{id}', section: 'People', path: 'people', what: "a staff member's Admin web activity", level: 3 },
  { route: 'GET /access/audit', section: 'Access & clearance', path: 'access', what: 'audit counts', level: 1 },
  { route: 'GET /access/audit/rows', section: 'Access & clearance', path: 'access', what: 'what was read, by whom', level: 3 },
  { route: 'GET /settings', section: 'Settings', path: 'settings', what: 'stores, feeds, secrets (set or not)', level: 1 },
  { route: 'GET /settings/clearance-groups', section: 'Settings', path: 'settings', what: 'levels and routes', level: 1 },
  { route: 'GET /settings/clearance-groups/holders', section: 'Settings', path: 'settings', what: 'who holds which level', level: 3 },
];

export interface Holder {
  name: string;
  level: number; // 0: no clearance group
  grafana: string;
  sentry: boolean;
  enabled: boolean;
}

export const HOLDERS: Holder[] = [
  { name: STAFF[0]!.name, level: 5, grafana: 'Admin', sentry: true, enabled: true },
  { name: 'Ronja Teacosy', level: 5, grafana: 'Admin', sentry: true, enabled: true },
  { name: STAFF[2]!.name, level: 4, grafana: 'Editor', sentry: false, enabled: true },
  { name: 'Mads Puddingstone', level: 4, grafana: 'Viewer', sentry: false, enabled: true },
  { name: STAFF[1]!.name, level: 3, grafana: 'Viewer', sentry: true, enabled: true },
  { name: 'Jolanda Buttonhook', level: 3, grafana: 'Editor', sentry: true, enabled: true },
  { name: STAFF[3]!.name, level: 2, grafana: 'Viewer', sentry: true, enabled: true },
  { name: 'Emil Snailwood', level: 2, grafana: 'Editor', sentry: true, enabled: true },
  { name: 'Frauke Gooseberry', level: 2, grafana: 'Viewer', sentry: true, enabled: true },
  { name: 'Lasse Pebblemarsh', level: 2, grafana: '', sentry: true, enabled: true },
  { name: 'Ines Haverpenny', level: 1, grafana: 'Viewer', sentry: false, enabled: true },
  { name: 'Theo Nettlecombe', level: 1, grafana: 'Viewer', sentry: false, enabled: true },
  { name: 'Wiebke Marrowby', level: 0, grafana: '', sentry: false, enabled: false },
];

export const holdersAt = (level: number) => HOLDERS.filter((h) => h.level === level).length;

export interface AuditRow {
  at: number;
  who: string;
  you: boolean;
  level: number;
  viewerLevel: number;
  object: string;
  to: string; // the page it opened
  path: string;
}

export const AUDIT: AuditRow[] = (() => {
  const r = rng(1505);
  const people = HOLDERS.filter((h) => h.level >= 3);
  const out: AuditRow[] = [];
  for (let i = 0; i < 46; i++) {
    const h = r.pick(people);
    const kind = r.next();
    const helper = r.pick(HELPERS);
    const staff = r.pick(STAFF);
    const session = r.pick(SESSIONS.filter((s) => s.app === 'admin'));
    const row =
      kind < 0.3 && h.level >= 4
        ? { level: 4, object: `helper ${helper.id} · invoice`, to: `people/helper/${helper.id}`, path: `/people/helper/${helper.id}/invoice` }
        : kind < 0.55
          ? { level: 3, object: `staff ${staff.id}`, to: `people/staff/${staff.id}`, path: `/people/staff/${staff.id}` }
          : kind < 0.8
            ? { level: 3, object: `session ${session.id.slice(0, 8)} (Admin web)`, to: `sessions/replay/${session.id}`, path: `/sessions/${session.id.slice(0, 8)}…` }
            : h.level >= 5
              ? { level: 5, object: `client ${helper.clients[0]?.client ?? '41207'} · personal`, to: `people/client/${helper.clients[0]?.client ?? '41207'}`, path: `/people/client/${helper.clients[0]?.client ?? '41207'}/personal` }
              : { level: 3, object: `helper ${helper.id} · name`, to: `people/helper/${helper.id}`, path: `/people/helper/${helper.id}` };
    out.push({ at: NOW - r.int(2, 23 * 60) * MIN, who: h.name, you: false, viewerLevel: h.level, ...row });
  }
  // The demo guest's own reads: this page's visitor, at c5.
  out.push({ at: NOW - 3 * MIN, who: 'you', you: true, level: 3, viewerLevel: 5, object: `staff ${STAFF[0]!.id}`, to: `people/staff/${STAFF[0]!.id}`, path: `/people/staff/${STAFF[0]!.id}` });
  out.push({ at: NOW - 1 * HOUR, who: 'you', you: true, level: 4, viewerLevel: 5, object: `helper ${HELPERS[0]!.id} · invoice`, to: `people/helper/${HELPERS[0]!.id}`, path: `/people/helper/${HELPERS[0]!.id}/invoice` });
  return out.sort((a, b) => b.at - a.at);
})();
