// Writes fixtures/telemetry/{logs,traces,metrics}.json (scripts/fixtures.ts): what Loki, Tempo,
// Mimir and the Sentry bridge would hold for the last 24 hours, so every Explore link of the app
// has an answer. The sessions' own requests come first (their logs and traces are the ones the
// session pages link to); then the Endpoints pages' requests, job runs, hosts, app logs and Sentry events.
import { DAY, HOUR, MIN, NOW, rng } from '../../src/synthetic/core';
import { API_RELEASES } from './endpoints';
import { foldPath } from '../../src/model/endpoint-keys';
import { HOSTS, hostSeries } from './infrastructure';
import { apiTrace } from '../../src/datasource/apitrace';
import { JOBS } from '../../src/synthetic/jobs';
import { ERRORS, PROJECT } from '../../src/synthetic/apps';
import type { LogLine, Series, Span } from '../../src/datasource/types';
import type { Sess } from '../../src/model/sessions';

const r = rng(20261206);
const API_VERSION = API_RELEASES.find((x) => x.current)?.version ?? API_RELEASES[0]!.version;


const logfmt = (o: Record<string, string | number | undefined>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => (typeof v === 'number' || /^[\w.:/{}-]+$/.test(v!) ? `${k}=${v}` : `${k}="${v}"`))
    .join(' ');

/** A request row of an Endpoints route page (fixtures/endpoints/*.json). */
export interface RouteRow {
  at: number;
  method: string;
  route: string;
  path: string;
  status: number;
  ms: number;
  trace: string;
}

export function buildTelemetry(sessions: Sess[], referenced: Map<string, { name?: string; ms?: number; at?: number }>, routeRows: RouteRow[]) {
  const lines: LogLine[] = [];
  const traces: Record<string, Span[]> = {};
  const api = (at: number, method: string, path: string, status: number, ms: number, trace: string, extra: Record<string, string | number> = {}, keepTrace = true, route = foldPath(path)) => {
    const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
    lines.push({ t: at, labels: { service_name: 'tendlo-api', service_version: API_VERSION, level, host_name: 'app-1', source: 'otel' }, line: logfmt({ level, method, route, path, status, duration_ms: ms, trace_id: trace, ...extra }) });
    if (keepTrace) traces[trace] = apiTrace(trace, at, method, route, status, ms);
  };

  // The sessions' requests.
  for (const s of sessions) for (const q of s.reqs) api(q.at, q.method, q.path, q.status, q.ms, q.trace, { session_id: s.id });

  // Background traffic: every request the Endpoints route pages list that no session made. Only the
  // log line is written; the datasource builds the trace from it when Explore asks (apitrace.ts).
  for (const q of routeRows) api(q.at, q.method, q.path, q.status, q.ms, q.trace, {}, false, q.route);

  // The nginx edge's JSON access log (Infrastructure → Nginx edge): a sample of the API requests,
  // the status vhost's 503s and the collector's 499s.
  const edge = (at: number, host: string, method: string, uri: string, status: number, ms: number, upstream: string) =>
    lines.push({ t: at, labels: { service_name: 'nginx', host_name: 'app-1', level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', source: 'otel' }, line: JSON.stringify({ host, method, uri, status, request_time: +(ms / 1000 + 0.003).toFixed(3), upstream_addr: upstream }) });
  routeRows.forEach((q, i) => i % 6 === 0 && edge(q.at, 'api.tendlo.example', q.method, q.path, q.status, q.ms, `app-${1 + (i % 2)}:3000`));
  for (let at = NOW - DAY; at < NOW; at += r.int(10, 30) * MIN) {
    edge(at, 'status.tendlo.example', 'GET', '/', 503, 1, 'ops-1:3001');
    edge(at + r.int(1, 300) * 1000, 'otel.tendlo.example', 'POST', '/v1/traces', 499, r.int(2000, 9000), 'app-1:4318');
  }

  // Every trace another page links to has its trace, named and timed as the link says.
  for (const [id, ref] of referenced) {
    if (traces[id]) continue;
    const [method, ...rest] = (ref.name ?? 'GET /v2/helpers/{id}/visits').split(' ');
    const route = rest.join(' ') || '/v2/helpers/{id}/visits';
    traces[id] = apiTrace(id, ref.at ?? NOW - r.int(5, 600) * MIN, method!, route, 200, ref.ms ?? r.int(40, 900));
  }

  // Job runs: the worker logs every job with its queue.
  for (const j of JOBS) {
    const every = j.every ?? (j.lastAgo !== undefined ? DAY * 30 : undefined);
    const last = j.lastAgo !== undefined ? NOW - j.lastAgo : NOW - r.int(1, 30) * MIN;
    for (let at = last, k = 0; at > NOW - DAY && k < 96; at -= every ?? DAY, k++) {
      const trace = r.hex(32);
      const ms = Math.round(j.p95 * (0.4 + r.next() * 0.6));
      lines.push({ t: at, labels: { service_name: 'tendlo-api', service_version: API_VERSION, level: 'info', host_name: 'app-1', source: 'otel' }, line: logfmt({ level: 'info', msg: 'job completed', queue: j.queue, attempts: 1, duration_ms: ms, trace_id: trace }) });
      if (!every) break;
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
    const releases = Object.keys(g.releases);
    for (let i = 0, n = Math.min(g.events, 40); i < n; i++) {
      const at = Math.max(NOW - DAY, g.last - r.int(0, 20 * 60) * MIN);
      const s = r.pick(sessions.filter((x) => (g.app === 'admin-web') === (x.app === 'admin')));
      const user = g.app === 'admin-web' ? s.person.id.split(' ')[1]! : r.pick(users);
      const project = PROJECT[g.app];
      const release = r.pick(releases);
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
  for (const j of JOBS.slice(0, 6)) out.push({ name: 'bullmq_job_attempts_total', labels: { queue: j.queue }, unit: 'short', points: wave(j.runs24 / 96, j.runs24 / 200, 0.2) });
  return out;
}
