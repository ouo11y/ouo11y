// Writes fixtures/telemetry/{logs,traces,metrics}.json (scripts/fixtures.ts): what Loki, Tempo,
// Mimir and the Sentry bridge would hold for the last 24 hours, so every Explore link of the app
// has an answer. The sessions' own requests come first (their logs and traces are the ones the
// session pages link to); then background traffic, job runs, hosts, app logs and Sentry events.
import { DAY, HOUR, MIN, NOW, rng } from '../../src/synthetic/core';
import { ENDPOINTS, API_RELEASES } from '../../src/synthetic/endpoints';
import { HOSTS, hostSeries } from '../../src/synthetic/infrastructure';
import { JOBS, type jobsFixture } from './jobs';
import { ERRORS, PROJECT } from './apps';
import { availabilityFixture } from './availability';
import type { LogLine, Series, Span } from '../../src/datasource/types';
import type { Sess } from '../../src/model/sessions';

const r = rng(20261206);
const API_VERSION = API_RELEASES.find((x) => x.current)?.version ?? API_RELEASES[0]!.version;

/** "/v2/helpers/23376/visits?day=today" → "/v2/helpers/{id}/visits" */
export const routeOf = (path: string) => path.split('?')[0]!.replace(/\/\d+(?=\/|$)/g, '/{id}');

const DB = [
  ['SELECT', 'visits'],
  ['SELECT', 'helpers'],
  ['SELECT', 'monthly_visits'],
  ['UPDATE', 'visits'],
  ['INSERT', 'signatures'],
  ['SELECT', 'client_budgets'],
] as const;

/** A trace of tendlo-api: the HTTP span, auth, Redis, a few queries, maybe the PDF renderer. */
function apiTrace(trace: string, at: number, method: string, route: string, status: number, ms: number): Span[] {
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

const logfmt = (o: Record<string, string | number | undefined>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => (typeof v === 'number' || /^[\w.:/{}-]+$/.test(v!) ? `${k}=${v}` : `${k}="${v}"`))
    .join(' ');

export function buildTelemetry(sessions: Sess[], referenced: Map<string, { name?: string; ms?: number; at?: number }>, jobs: ReturnType<typeof jobsFixture>) {
  const lines: LogLine[] = [];
  const traces: Record<string, Span[]> = {};
  const api = (at: number, method: string, path: string, status: number, ms: number, trace: string, extra: Record<string, string | number> = {}) => {
    const route = routeOf(path);
    const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
    lines.push({ t: at, labels: { service_name: 'tendlo-api', service_version: API_VERSION, level, host_name: 'app-1', source: 'otel' }, line: logfmt({ level, method, route, path, status, duration_ms: ms, trace_id: trace, ...extra }) });
    traces[trace] = apiTrace(trace, at, method, route, status, ms);
  };

  // The sessions' requests.
  for (const s of sessions) for (const q of s.reqs) api(q.at, q.method, q.path, q.status, q.ms, q.trace, { session_id: s.id });

  // Background traffic over the day, by each route's share of requests.
  const weights = ENDPOINTS.filter((e) => e.route !== '/').map((e) => ({ e, w: e.rpm }));
  const total = weights.reduce((n, x) => n + x.w, 0);
  for (let at = NOW - DAY; at < NOW - HOUR; at += r.int(60, 240) * 1000) {
    let pick = r.next() * total;
    const { e } = weights.find((x) => (pick -= x.w) <= 0) ?? weights[0]!;
    const status = r.chance(e.r4) ? r.pick([400, 401, 404, 409, 422]) : r.chance(e.s5 ? 0.02 : 0.0005) ? 500 : e.method === 'POST' ? 201 : 200;
    const ms = Math.round(e.p50 * (0.5 + r.next()) + (r.chance(0.05) ? e.p95 : 0));
    api(at, e.method, e.route.replace(/\{\w+\}/g, () => String(r.int(3000, 99999))), status, ms, r.hex(32));
  }

  // Every SLO route has a few requests of its own, one failed and one slow, so the SLO page's
  // "5xx" and "over 1 s" trace searches find them.
  for (const s of availabilityFixture().slos)
    for (const x of s.routes) for (let i = 0; i < 4; i++) api(NOW - r.int(10, 23 * 60) * MIN, x.method, x.route, i === 0 ? 500 : x.method === 'POST' ? 201 : 200, i === 1 ? r.int(1_200, 4_000) : r.int(40, 400), r.hex(32));

  // Every trace another page links to has its trace, named and timed as the link says.
  for (const [id, ref] of referenced) {
    if (traces[id]) continue;
    const [method, ...rest] = (ref.name ?? 'GET /v2/helpers/{id}/visits').split(' ');
    const route = rest.join(' ') || '/v2/helpers/{id}/visits';
    traces[id] = apiTrace(id, ref.at ?? NOW - r.int(5, 600) * MIN, method!, route, 200, ref.ms ?? r.int(40, 900));
  }

  // Job runs: every run the Jobs pages show, with its trace (the worker's span and its queries) and
  // the log lines its run page lists, so "Open the trace" and "Logs of this run" find them.
  for (const j of jobs.jobs) {
    for (const run of jobs.runs[j.queue] ?? []) {
      const detail = jobs.details[j.queue]?.[run.id];
      const t = rng(Number.parseInt(run.trace.slice(0, 8), 16));
      const root = { traceID: run.trace, spanID: t.hex(16), name: `process ${j.queue}`, service: 'tendlo-api', start: run.started, duration: Math.max(1, run.ms), attributes: { 'messaging.system': 'bullmq', 'messaging.destination.name': j.queue, 'messaging.message.id': run.id, 'job.attempts': run.attempts }, ...(run.result === 'failed' ? { error: true } : {}) } as Span;
      const spans: Span[] = [root];
      for (let k = 0, x = 5; k < 3 && x < run.ms; k++) {
        const [op, table] = t.pick(DB);
        const d = Math.max(1, run.ms * (0.05 + t.next() * 0.2));
        spans.push({ traceID: run.trace, spanID: t.hex(16), parentSpanID: root.spanID, name: `${op} ${table}`, service: 'postgres', start: Math.round(run.started + x), duration: Math.round(d), attributes: { 'db.collection.name': table, 'db.query.summary': `${op} ${table}` } });
        x += d + 2;
      }
      traces[run.trace] = spans;
      for (const l of detail?.logs ?? []) {
        lines.push({ t: l.at, labels: { service_name: 'tendlo-api', service_version: API_VERSION, level: l.level, host_name: 'app-1', source: 'otel' }, line: logfmt({ level: l.level, msg: l.msg, queue: j.queue, job_id: run.id, trace_id: run.trace }) });
      }
    }
  }

  // Hosts: journald and the containers.
  for (const h of HOSTS) {
    for (let at = NOW - DAY; at < NOW; at += r.int(10, 40) * MIN) {
      lines.push({ t: at, labels: { host_name: h.key, service_name: 'journald', level: 'info', source: 'otel' }, line: r.pick([`systemd[1]: Started docker-${r.hex(12)}.scope.`, 'CRON[2211]: (root) CMD (/usr/local/bin/backup-check)', 'kernel: nvme0n1: I/O 0 QID 3 timeout, completion polled', 'sshd[812]: Accepted publickey for deploy', 'systemd-timesyncd: Network configuration changed, trying to establish connection.']) });
      for (const c of h.services) {
        if (!r.chance(0.35)) continue;
        lines.push({ t: at + r.int(1, 500) * 1000, labels: { host_name: h.key, container: c.name, service_name: c.name, level: 'info', source: 'otel' }, line: `${c.name}: ${r.pick(['ready to accept connections', 'checkpoint complete', 'GET /healthz 200', 'flushed 2 blocks', 'rotated log file'])}` });
      }
    }
  }

  // The apps' own logs, with every error group's type.
  for (const [app, svc] of Object.entries(PROJECT)) {
    for (let at = NOW - DAY; at < NOW; at += r.int(2, 12) * MIN) {
      lines.push({ t: at, labels: { service_name: svc, level: 'info', source: 'otel' }, line: r.pick(app === 'helper-app' ? ['signature captured', 'visit report saved', 'signature uploaded', 'app foregrounded', 'sync finished'] : ['month close loaded', 'invoice list loaded', 'helper opened', 'confirm-all started']) });
    }
  }

  // Sentry events: every error group's events over its last day, with a user and a replay.
  const users = sessions.filter((s) => s.person.kind === 'helper').map((s) => s.person.id.split(' ')[1]!);
  for (const g of ERRORS) {
    // Each release as often as the group counts it.
    const releases = Object.entries(g.releases).flatMap(([v, k]) => Array<string>(k).fill(v));
    for (let i = 0, n = Math.min(g.events, 40); i < n; i++) {
      const at = Math.max(NOW - DAY, g.last - r.int(0, 20 * 60) * MIN);
      const s = r.pick(sessions.filter((x) => (g.app === 'admin-web') === (x.app === 'admin')));
      const user = g.app === 'admin-web' ? s.person.id.split(' ')[1]! : r.pick(users);
      const project = PROJECT[g.app];
      const release = releases[i] ?? r.pick(releases);
      const labels = { source: 'sentry', project, level: g.fatal ? 'fatal' : 'error', release: `${project}@${release}`, 'user.id': user, replay_id: s.id };
      lines.push({ t: at, labels, line: logfmt({ title: `${g.type}: ${g.message}`, culprit: g.culprit, release: labels.release, 'user.id': user, replay_id: s.id }) });
      lines.push({ t: at, labels: { service_name: project, level: 'error', source: 'otel' }, line: `${g.type}: ${g.message}` });
    }
  }

  lines.sort((a, b) => b.t - a.t);
  return { lines, traces };
}

/** Mimir: the series the app's metric links name, every 15 minutes over the last 24 hours. */
export function buildMetrics(): Series[] {
  const n = 96;
  const t = Array.from({ length: n }, (_, i) => NOW - (n - 1 - i) * 15 * MIN);
  const wave = (base: number, amp: number, noise: number) => t.map((x, i) => [x, Math.max(0, base + Math.sin(i / 12) * amp + (r.next() - 0.5) * noise)] as [number, number]);
  const out: Series[] = [];
  for (const h of HOSTS) {
    const s = hostSeries(h);
    const pts = (v: number[]) => s.t.map((x, i) => [x, v[i]!] as [number, number]);
    out.push({ name: 'system_cpu_time_seconds_total', labels: { host_name: h.key }, unit: 'percent', points: pts(s.cpu) });
    out.push({ name: 'system_memory_utilization', labels: { host_name: h.key }, unit: 'percent', points: pts(s.mem) });
    out.push({ name: 'system_disk_io_bytes_total', labels: { host_name: h.key, direction: 'write' }, unit: 'Bps', points: pts(s.write) });
    out.push({ name: 'system_filesystem_usage', labels: { host_name: h.key, mountpoint: '/', state: 'used' }, unit: 'bytes', points: pts(s.disk) });
    out.push({ name: 'system_paging_usage', labels: { host_name: h.key, state: 'used' }, unit: 'bytes', points: pts(s.swap) });
  }
  for (const status of ['2xx', '4xx', '5xx']) {
    out.push({ name: 'http_server_request_duration_seconds', labels: { service_name: 'tendlo-api', status }, unit: 'reqps', points: wave(status === '2xx' ? 70 : status === '4xx' ? 1.6 : 0.01, status === '2xx' ? 30 : 0.6, status === '2xx' ? 8 : 0.4) });
  }
  out.push({ name: 'db_client_operation_duration', labels: { db_system: 'postgresql', quantile: '0.95' }, unit: 's', points: wave(0.012, 0.004, 0.006) });
  out.push({ name: 'postgresql_db_size', labels: { postgresql_database_name: 'tendlo' }, unit: 'bytes', points: wave(41.2e9, 0.05e9, 0.01e9) });
  out.push({ name: 'redis_memory_used', labels: { job: 'tendlo/redis' }, unit: 'bytes', points: wave(612e6, 40e6, 12e6) });
  for (const j of JOBS) out.push({ name: 'bullmq_job_attempts_total', labels: { queue: j.queue }, unit: 'short', points: wave(j.runs24 / 96, j.runs24 / 200, 0.2) });
  return out;
}
