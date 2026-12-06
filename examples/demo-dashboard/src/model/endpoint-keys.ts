// The pieces of the Endpoints model that do not read its fixture, so the generator
// (scripts/generate/endpoints.ts) can use them before the fixture exists.

export type App = 'Helper app' | 'Admin web' | 'Webhook' | 'Other';

export interface Ep {
  method: string;
  route: string;
  flow?: string;
  app: App;
  rpm: number;
  p50: number;
  p95: number;
  p99: number;
  r4: number; // share of 4xx
  s5: number; // count of 5xx in the range
  req: number | null; // average request content-length
  resp: number;
  sqlPer: number | null;
  sqlShare: number | null;
  n1?: { op: string; table: string; times: number };
  screen?: string; // the app screen that calls it
  upstream?: { name: string; ms: number };
  perDay: number[];
}

export interface ReqRow {
  at: number;
  status: number;
  path: string;
  app: App;
  release: string;
  person: string;
  session?: string; // a session the Sessions page has
  sessionShort: string;
  ms: number;
  trace: string;
}

export interface Detail {
  hours: number[];
  perHour: number[];
  p50s: number[];
  p95s: number[];
  worst: { at: number; v: number };
  split: { code: number; pool: number; db: number; up: number; all: number; statements: number; trace: string };
  callers: { app: string; release: string; n: number }[];
  rows: ReqRow[];
  total: number;
  statuses: [number, number][];
  traces: { id: string; at: number; ms: number; spans: number; status: number }[];
}

export interface ApiRelease {
  version: string;
  at: number;
  commit: string;
  by: string;
  changes: string;
  requests: number;
  p95: number;
  r5: number;
  r4: number;
  current?: boolean;
  verdict: 'better' | 'same' | 'worse';
  note: string;
}

export const keyOf = (method: string, route: string) => `${method} ${route}`;
export const reqs24 = (e: Ep) => Math.round(e.rpm * 1440);
export const n4 = (e: Ep) => Math.round(reqs24(e) * e.r4);

/** The fixture of one route's page: "POST /v2/visits/{id}/signature" → "post-v2-visits-id-signature.json". */
export const routeFile = (e: { method: string; route: string }) =>
  `${`${e.method} ${e.route}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'root'}.json`;

/** A path the Sessions page shows, folded to its route: numbers become {id}, the query goes. */
export function foldPath(path: string) {
  const p = path.split('?')[0]!;
  return p.replace(/\/helpers\/\d+\/months\/[\d-]+\//, '/helpers/{id}/months/{month}/').replace(/\/\d+(?=\/|$)/g, '/{id}');
}
