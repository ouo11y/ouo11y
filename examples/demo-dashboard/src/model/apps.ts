// The Helper app's and the Admin web's data, from fixtures/apps.json (scripts/generate/apps.ts):
// session health, releases, error groups and the admin web's routes.
import fx from '../../fixtures/apps.json';
import { shiftTimes } from '../shift';
import { SESSIONS, type Sess } from './sessions';

export type AppId = 'helper-app' | 'admin-web';
export const APP_NAME: Record<AppId, string> = { 'helper-app': 'Helper app', 'admin-web': 'Admin web' };
export const PROJECT: Record<AppId, string> = { 'helper-app': 'tendlo-helper', 'admin-web': 'tendlo-admin' };

type Health = { ended: number; crashed: number; users: number; crashedUsers: number; crashFree: number; crashFreeUsers: number };
export interface Series {
  name: string;
  points: { t: number; v: number | null }[];
}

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

export interface Screen {
  name: string;
  views: number;
  loadP75: number; // ms
  errors: number;
}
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

export interface Build {
  hash: string;
  first: number;
  last: number;
  events: number;
  groups: number;
  status: 'current' | 'previous' | 'old';
}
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

interface Fixture {
  generatedAt: number;
  health: { iOS: Health; Android: Health };
  releases: Release[];
  crashFreeTrend: Series[];
  adoption: Series[];
  screens: Screen[];
  errors: ErrorGroup[];
  builds: Build[];
  adminRoutes: AdminRoute[];
  sessionRoute: Record<string, string>;
}
const data = shiftTimes(fx as unknown as Fixture);

export const { health, crashFreeTrend, adoption } = data;
export const RELEASES = data.releases;
export const releaseById = (id: string) => RELEASES.find((r) => r.id === id);
export const SCREENS = data.screens;
export const ERRORS = data.errors;
export const errorsOf = (app: AppId) => ERRORS.filter((e) => e.app === app);
export const errorById = (app: AppId, id: string) => ERRORS.find((e) => e.app === app && e.id === id);
export const BUILDS = data.builds;
export const buildById = (h: string) => BUILDS.find((b) => b.hash === h || `main.${b.hash}.js` === h);
export const ADMIN_ROUTES = data.adminRoutes;
export const adminRoute = (p: string) => ADMIN_ROUTES.find((x) => x.path === p);
export const ADMIN_SESSIONS = SESSIONS.filter((s) => s.app === 'admin');
/** The route each admin session spent its time on (the replay is on the month close). */
export const routeOfSession = (s: Sess) => data.sessionRoute[s.id] ?? '/admin';
