// One request's trace in tendlo-api: the HTTP span, auth, Redis, a few queries, maybe the PDF
// renderer. The fixtures writer builds the traces the pages link to with it
// (scripts/generate/telemetry.ts); the datasource builds the rest from their access-log line
// when Explore opens one (module.ts), so a request needs only its log line in the fixtures.
import { rng } from '../synthetic/core';
import type { Span } from './types';

const DB = [
  ['SELECT', 'visits'],
  ['SELECT', 'helpers'],
  ['SELECT', 'monthly_visits'],
  ['UPDATE', 'visits'],
  ['INSERT', 'signatures'],
  ['SELECT', 'client_budgets'],
] as const;

/** A trace of tendlo-api: the HTTP span, auth, Redis, a few queries, maybe the PDF renderer. */
export function apiTrace(trace: string, at: number, method: string, route: string, status: number, ms: number): Span[] {
  const t = rng(Number.parseInt(trace.slice(0, 8), 16));
  const span = () => t.hex(16);
  const root: Span = {
    traceID: trace,
    spanID: span(),
    name: `${method} ${route}`,
    service: 'tendlo-api',
    start: at,
    duration: ms,
    attributes: { 'http.request.method': method, 'http.route': route, 'http.response.status_code': status },
    ...(status >= 500 ? { error: true } : {}),
  };
  const spans: Span[] = [root];
  const child = (name: string, service: string, start: number, duration: number, attributes: Record<string, string | number> = {}) =>
    spans.push({ traceID: trace, spanID: span(), parentSpanID: root.spanID, name, service, start: Math.round(at + start), duration: Math.max(0.2, Math.round(duration * 10) / 10), ...(Object.keys(attributes).length ? { attributes } : {}) });
  child('middleware auth', 'tendlo-api', 1, ms * 0.05);
  child('GET session:*', 'redis', 2, ms * 0.02 + 0.3, {});
  let x = ms * 0.08;
  for (let i = 0, n = t.int(2, 5); i < n && x < ms * 0.9; i++) {
    const [op, table] = t.pick(DB);
    const d = ms * (0.04 + t.next() * 0.16);
    child(`${op} ${table}`, 'postgres', x, d, { 'db.collection.name': table, 'db.query.summary': `${op} ${table}` });
    x += d + 1;
  }
  if (route.includes('contract') || route.includes('payroll')) child('POST /render', 'pdf-renderer', x, Math.max(1, ms - x - 2));
  return spans;
}
