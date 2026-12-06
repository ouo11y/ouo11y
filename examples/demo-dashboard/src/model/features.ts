// Tendlo's features, from fixtures/features.json (scripts/generate/features.ts): one row per thing
// a helper, a client, the office or a job does, with its adoption, its business outcome, the
// alerts that catch its silent failures and the backend routes it calls.
import fx from '../../fixtures/features.json';
import { shiftTimes } from '../shift';
import { ALERTS, type Alert } from './alerts';

export type Persona = 'Helper app' | 'Admin web' | 'Client' | 'Backend jobs';
export type Health = 'broken' | 'watch' | 'healthy' | 'nosignal';

/** An example trace of a route, as Explore finds it. */
export interface Example {
  trace: string;
  endpoint: string;
  ms: number;
  at: number;
}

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
  examples: Example[];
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
  /** Time from start to outcome, for measured features. */
  timeToOutcome?: { p50: string; p90: string };
  /** Monthly series of the adoption, oldest first (6 months). */
  trend?: number[];
  alerts: number[];
}

const data = shiftTimes(fx as unknown as { generatedAt: number; features: Feature[]; routes: ApiRoute[] });

export const FEATURES: Feature[] = data.features;
export const ROUTES: ApiRoute[] = data.routes;
export const featureOf = (id: string) => FEATURES.find((f) => f.id === id);
export const routesOf = (featureIds: string[]) => ROUTES.filter((r) => featureIds.includes(r.feature));
/** "3.7": the feature's number in the app, money-chain order. */
export const featureNo = (f: Feature) => `3.${FEATURES.indexOf(f) + 1}`;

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
  if (f.outcome || f.outcomeText || f.alerts.length) return { health: 'healthy', why: ['measured, nothing above its line'], firing };
  return { health: 'nosignal', why: ['no rule, no outcome query and no API traffic'], firing };
}

export const PERSONAS: Persona[] = ['Helper app', 'Admin web', 'Client', 'Backend jobs'];
