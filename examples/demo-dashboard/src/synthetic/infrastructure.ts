// Tendlo's fleet for the Infrastructure pages: five boxes, the nginx edge, certificates, probes,
// backups and deploys. Every name, address and number is invented.
import { DAY, HOUR, MIN, NOW, rng } from './core';
import { GB, MB, KB } from '../backend/format';
import { totals } from './endpoints';

export interface Proc {
  name: string;
  what: string;
  mem: number;
  peak: number;
  cpu: number; // % of box
  started: number;
}

export interface Host {
  key: string;
  ip: string;
  role: string;
  hw: string;
  cpus: number;
  memTotal: number;
  disk: number; // bytes total
  os: string;
  up: number; // since
  cpu: number;
  cpuPeak: number;
  mem: number; // %
  diskPct: number;
  swap: number;
  growth: number; // bytes / day
  inodes: number;
  warn?: string;
  question: string;
  procs: Proc[];
  services: { name: string; image: string; state: string; restarts: number; mem: number }[];
}

const P = (name: string, what: string, mem: number, peakF: number, cpu: number, startedDaysAgo: number): Proc => ({ name, what, mem, peak: mem * peakF, cpu, started: NOW - startedDaysAgo * DAY - 3 * HOUR });

export const HOSTS: Host[] = [
  {
    key: 'app-1', ip: '10.20.0.11', role: 'API (api-1, api-2), public edge, Postgres leader, Redis master', hw: 'Xeon E-2386G, 12 threads, 64 GB, 2 × 960 GB NVMe RAID1', cpus: 12, memTotal: 62.5 * GB, disk: 870 * GB, os: 'Ubuntu 24.04.1', up: NOW - 26 * DAY - 5 * HOUR,
    cpu: 6.1, cpuPeak: 22, mem: 31, diskPct: 18, swap: 0, growth: 1.1 * GB, inodes: 1.2, warn: 'carries all of production',
    question: 'What runs on the production box, is it healthy, and what does it expose?',
    procs: [
      P('postgres', 'PostgreSQL, every backend summed', 14.2 * GB, 1.6, 1.4, 26), P('node', 'tendlo-api (api-1, api-2) and tendlo-worker', 2.1 * GB, 1.3, 2.9, 2), P('redis-server', 'Redis', 553 * MB, 1.1, 0.4, 26),
      P('otelcol', 'the ouo collector agent', 312 * MB, 1.05, 0.5, 9), P('nginx', 'nginx, master and workers summed', 286 * MB, 1.04, 0.3, 11), P('pgbouncer', 'the Postgres pooler', 41 * MB, 1.1, 0.2, 26),
      P('systemd-journald', 'the systemd journal', 131 * MB, 1, 0, 26), P('containerd', 'container runtime', 118 * MB, 1.02, 0.1, 26), P('patroni', 'Postgres failover agent (Python)', 96 * MB, 1, 0.1, 26), P('chromium', 'PDF rendering for invoices', 402 * MB, 2.4, 0.2, 2),
    ],
    services: [
      { name: 'api-1', image: 'tendlo-api:2026.12.4', state: 'running 2 d', restarts: 0, mem: 1.02 * GB },
      { name: 'api-2', image: 'tendlo-api:2026.12.4', state: 'running 2 d', restarts: 0, mem: 0.98 * GB },
      { name: 'worker', image: 'tendlo-worker:2026.12.4', state: 'running 2 d', restarts: 1, mem: 410 * MB },
      { name: 'pdf-render', image: 'tendlo-pdf:1.8.0', state: 'running 2 d', restarts: 0, mem: 402 * MB },
      { name: 'ouo-agent', image: 'ghcr.io/ouo11y/collector', state: 'running 9 d', restarts: 0, mem: 312 * MB },
    ],
  },
  {
    key: 'app-2', ip: '10.20.0.12', role: 'Postgres replica, Redis replica and Sentinel, standby edge', hw: 'Xeon E-2386G, 12 threads, 64 GB, 2 × 960 GB NVMe RAID1', cpus: 12, memTotal: 62.5 * GB, disk: 870 * GB, os: 'Ubuntu 24.04.1', up: NOW - 26 * DAY - 4 * HOUR,
    cpu: 1.7, cpuPeak: 9.4, mem: 22, diskPct: 11, swap: 0, growth: 0.9 * GB, inodes: 0.6,
    question: 'Is the standby ready to take production, and how far behind is it?',
    procs: [P('postgres', 'PostgreSQL replica', 11.8 * GB, 1.2, 0.6, 26), P('redis-server', 'Redis replica', 548 * MB, 1.05, 0.2, 26), P('otelcol', 'the ouo collector agent', 204 * MB, 1.05, 0.3, 9), P('nginx', 'standby edge', 88 * MB, 1, 0, 11), P('redis-sentinel', 'Redis Sentinel', 12 * MB, 1, 0, 26), P('patroni', 'Postgres failover agent', 94 * MB, 1, 0.1, 26)],
    services: [{ name: 'ouo-agent', image: 'ghcr.io/ouo11y/collector', state: 'running 9 d', restarts: 0, mem: 204 * MB }],
  },
  {
    key: 'ops-1', ip: '10.20.0.21', role: 'ouo (collector, Mimir, Loki, Tempo, Muninn, Grafana), backups', hw: 'Ryzen 9 7950X3D, 32 threads, 128 GB, 2 × 3.84 TB NVMe RAID1', cpus: 32, memTotal: 124.8 * GB, disk: 3.5 * 1024 * GB, os: 'Ubuntu 24.04.1', up: NOW - 61 * DAY,
    cpu: 8.8, cpuPeak: 19, mem: 44, diskPct: 46, swap: 1.2 * GB, growth: 14.6 * GB, inodes: 21, warn: 'disk grows 14.6 GiB a day',
    question: 'Is the observability stack keeping up, and how long until its disk fills?',
    procs: [P('mimir', 'Mimir', 18.4 * GB, 1.2, 2.1, 9), P('loki', 'Loki', 9.6 * GB, 1.4, 1.4, 9), P('tempo', 'Tempo', 7.2 * GB, 1.3, 1.2, 9), P('otelcol', 'the ouo collector (gateway)', 1.8 * GB, 1.2, 1.9, 9), P('muninn', 'Muninn: replays and debug files', 640 * MB, 1.3, 0.3, 9), P('grafana', 'Grafana', 410 * MB, 1.1, 0.2, 9), P('restic', 'nightly backups', 220 * MB, 6, 0.1, 0)],
    services: [
      { name: 'collector', image: 'ghcr.io/ouo11y/collector', state: 'running 9 d', restarts: 0, mem: 1.8 * GB },
      { name: 'mimir', image: 'grafana/mimir', state: 'running 9 d', restarts: 0, mem: 18.4 * GB },
      { name: 'loki', image: 'grafana/loki', state: 'running 9 d', restarts: 0, mem: 9.6 * GB },
      { name: 'tempo', image: 'grafana/tempo', state: 'running 9 d', restarts: 0, mem: 7.2 * GB },
      { name: 'muninn', image: 'ghcr.io/ouo11y/muninn', state: 'running 9 d', restarts: 0, mem: 640 * MB },
      { name: 'grafana', image: 'grafana/grafana', state: 'running 9 d', restarts: 0, mem: 410 * MB },
    ],
  },
  {
    key: 'ci-1', ip: '10.20.0.31', role: 'CI runners, image builds, the registry mirror', hw: 'EPYC 4464P, 24 threads, 96 GB, 1.92 TB NVMe', cpus: 24, memTotal: 93.6 * GB, disk: 1.75 * 1024 * GB, os: 'Ubuntu 24.04.1', up: NOW - 33 * DAY,
    cpu: 11.2, cpuPeak: 88, mem: 27, diskPct: 63, swap: 0, growth: 4.2 * GB, inodes: 38,
    question: 'Are the CI runners healthy, and what fills their disk?',
    procs: [P('dockerd', 'Docker, builds summed', 6.2 * GB, 2.8, 6.1, 33), P('runner', 'CI runners (4)', 1.1 * GB, 1.4, 0.8, 33), P('node', 'test jobs', 3.4 * GB, 4.1, 3.9, 0), P('registry', 'registry mirror', 180 * MB, 1.1, 0.1, 33), P('otelcol', 'the ouo collector agent', 160 * MB, 1, 0.2, 9)],
    services: [{ name: 'runner-1…4', image: 'ci-runner', state: 'running 33 d', restarts: 2, mem: 1.1 * GB }, { name: 'registry', image: 'registry:2', state: 'running 33 d', restarts: 0, mem: 180 * MB }],
  },
  {
    key: 'staging-1', ip: '10.20.0.41', role: 'Staging: API, admin web, Postgres and Redis copies', hw: 'Xeon E-2276G, 12 threads, 64 GB, 2 × 512 GB NVMe RAID1', cpus: 12, memTotal: 62.5 * GB, disk: 460 * GB, os: 'Ubuntu 24.04.1', up: NOW - 14 * DAY,
    cpu: 3.4, cpuPeak: 11, mem: 38, diskPct: 52, swap: 210 * MB, growth: 0.4 * GB, inodes: 9,
    question: 'Is staging up for the next release?',
    procs: [P('postgres', 'PostgreSQL (staging copy)', 4.1 * GB, 1.3, 0.5, 14), P('node', 'tendlo-api staging', 1.2 * GB, 1.2, 0.9, 1), P('redis-server', 'Redis (staging)', 120 * MB, 1, 0.1, 14), P('nginx', 'staging edge', 61 * MB, 1, 0.1, 14), P('otelcol', 'the ouo collector agent', 150 * MB, 1, 0.2, 9)],
    services: [{ name: 'api', image: 'tendlo-api:2026.12.5-rc.1', state: 'running 1 d', restarts: 0, mem: 1.2 * GB }, { name: 'admin', image: 'tendlo-admin:2026.12.2-rc.1', state: 'running 1 d', restarts: 0, mem: 90 * MB }],
  },
];

export const hostByKey = (k: string) => HOSTS.find((h) => h.key === k);

/** 15-minute series over the last 24 h for one host's charts. */
export function hostSeries(h: Host) {
  const r = rng(h.ip.split('.').reduce((a, x) => a * 31 + Number(x), 7));
  const n = 96;
  const t = Array.from({ length: n }, (_, i) => NOW - (n - 1 - i) * 15 * MIN);
  const cpu = t.map((_, i) => Math.max(0.3, h.cpu * (0.7 + r.next() * 0.5) + (r.chance(0.04) ? h.cpuPeak * 0.6 : 0) + Math.sin(i / 10) * h.cpu * 0.15));
  const mem = t.map(() => h.mem * (0.95 + r.next() * 0.07));
  const write = t.map(() => (0.6 + r.next() * 0.5) * MB * (h.key === 'ops-1' ? 9 : 1) + (r.chance(0.03) ? 1.6 * MB : 0));
  const used = (h.diskPct / 100) * h.disk;
  const disk = t.map((_, i) => used - h.growth * ((n - 1 - i) / n) + (r.next() - 0.5) * 0.05 * GB);
  const swap = t.map(() => h.swap * (0.99 + r.next() * 0.02));
  return { t, cpu, mem, write, disk, swap };
}

export const DEPLOYS = [
  { at: NOW - 2 * DAY - 5 * HOUR - 12 * MIN, what: 'tendlo-api 2026.12.4 (api-1, api-2, worker)', where: 'app-1', how: 'CI deploy annotation' },
  { at: NOW - 1 * DAY - 8 * HOUR, what: 'tendlo-api 2026.12.5-rc.1', where: 'staging-1', how: 'CI deploy annotation' },
  { at: NOW - 9 * HOUR - 41 * MIN, what: 'certificate renewed: admin.tendlo.example', where: 'app-1', how: 'certbot (journald)' },
  { at: NOW - 3 * HOUR - 2 * MIN, what: 'worker container restarted (OOM at 512 MiB)', where: 'app-1', how: 'docker events' },
  { at: NOW - 52 * MIN, what: 'restic backup: Postgres base + WAL, Redis RDB, Muninn', where: 'ops-1', how: 'backup job metrics' },
];

const CERT_NAMES = ['api.tendlo.example', 'admin.tendlo.example', 'app.tendlo.example', 'www.tendlo.example', 'grafana.tendlo.example', 'otel.tendlo.example', 'status.tendlo.example', 'files.tendlo.example', 'staging-api.tendlo.example', 'staging-admin.tendlo.example', 'ci.tendlo.example', 'registry.tendlo.example', 'docs.tendlo.example', 'help.tendlo.example'];
export const CERTS = CERT_NAMES.map((name, i) => ({ name, left: [83, 71, 71, 71, 58, 58, 44, 44, 23, 23, 61, 61, 89, 12][i]! })).map((c) => ({ ...c, expires: NOW + c.left * DAY })).sort((a, b) => a.left - b.left);

export const PROBES = [
  ...CERT_NAMES.map((n) => ({ url: `https://${n}/`, code: n.startsWith('api') || n.startsWith('staging-api') ? 404 : n.startsWith('otel') ? 405 : 200, ms: 40 + (n.length * 7) % 160, err: '' })),
  { url: 'https://help.tendlo.example/kb', code: 502, ms: 61, err: '' },
  { url: 'https://status.tendlo.example/api', code: 503, ms: 12, err: '' },
  { url: 'https://old-admin.tendlo.example/', code: 0, ms: 0, err: 'DNS: no such name' },
  { url: 'https://beta.tendlo.example/', code: 0, ms: 0, err: 'DNS: no such name' },
  { url: 'https://partners.tendlo.example/', code: 0, ms: 0, err: 'TLS: certificate expired' },
];

export const BACKUPS = [
  { what: 'Postgres base backup', where: 'app-2 → object storage', last: NOW - 52 * MIN, size: 2.9 * GB, ok: true, restore: NOW - 6 * DAY },
  { what: 'Postgres WAL archive', where: 'app-1 → object storage', last: NOW - 41 * 1000, size: 16 * MB, ok: true, restore: NOW - 6 * DAY },
  { what: 'Redis RDB', where: 'app-1 → ops-1', last: NOW - 53 * MIN, size: 212 * MB, ok: true, restore: NOW - 20 * DAY },
  { what: 'Muninn replays', where: 'ops-1 → object storage', last: NOW - 50 * MIN, size: 18.4 * GB, ok: true, restore: 0 },
  { what: 'Signed PDFs (object storage)', where: 'bucket versioning + copy', last: NOW - 25 * HOUR, size: 41 * GB, ok: false, restore: 0 },
];

// ----- the edge ------------------------------------------------------------------------------

export const VHOSTS = [
  { host: 'api.tendlo.example', binds: 'public', ups: ['app-1:8081', 'app-1:8082'], req: totals.requests, s5: totals.c5, c499: 41, c4: totals.c4, p50: 29, p95: 162, timeout: '120s', body: '25m' },
  { host: 'admin.tendlo.example', binds: 'public', ups: ['app-1:3001'], req: 9_311, s5: 0, c499: 2, c4: 64, p50: 11, p95: 48, timeout: '60s (default)', body: '1m (default)' },
  { host: 'app.tendlo.example', binds: 'public', ups: ['app-1:3002'], req: 3_904, s5: 0, c499: 0, c4: 12, p50: 6, p95: 21, timeout: '60s (default)', body: '1m (default)' },
  { host: 'otel.tendlo.example', binds: 'public', ups: ['ops-1:4318'], req: 61_480, s5: 0, c499: 118, c4: 9, p50: 4, p95: 19, timeout: '30s', body: '16m' },
  { host: 'files.tendlo.example', binds: 'public', ups: ['object storage (proxy)'], req: 2_210, s5: 0, c499: 3, c4: 31, p50: 38, p95: 210, timeout: '300s', body: '100m' },
  { host: 'www.tendlo.example', binds: 'public', ups: ['static'], req: 6_820, s5: 0, c499: 0, c4: 188, p50: 2, p95: 6, timeout: '60s (default)', body: '1m (default)' },
  { host: 'grafana.tendlo.example', binds: 'VPN only', ups: ['ops-1:3000'], req: 4_118, s5: 0, c499: 7, c4: 3, p50: 22, p95: 410, timeout: '300s', body: '10m' },
  { host: 'status.tendlo.example', binds: 'public', ups: ['ops-1:8090'], req: 1_440, s5: 1_440, c499: 0, c4: 0, p50: 12, p95: 15, timeout: '60s (default)', body: '1m (default)' },
  { host: 'help.tendlo.example', binds: 'public', ups: ['static'], req: 980, s5: 31, c499: 0, c4: 22, p50: 4, p95: 12, timeout: '60s (default)', body: '1m (default)' },
  { host: 'ci.tendlo.example', binds: 'VPN only', ups: ['ci-1:8000'], req: 2_906, s5: 0, c499: 1, c4: 18, p50: 31, p95: 240, timeout: '3600s', body: '2000m' },
  { host: 'registry.tendlo.example', binds: 'VPN only', ups: ['ci-1:5000'], req: 1_204, s5: 0, c499: 0, c4: 41, p50: 18, p95: 620, timeout: '600s', body: '2000m' },
  { host: 'staging-api.tendlo.example', binds: 'VPN only', ups: ['staging-1:8081'], req: 3_310, s5: 2, c499: 1, c4: 140, p50: 33, p95: 190, timeout: '120s', body: '25m' },
  { host: 'staging-admin.tendlo.example', binds: 'VPN only', ups: ['staging-1:3001'], req: 612, s5: 0, c499: 0, c4: 4, p50: 12, p95: 50, timeout: '60s (default)', body: '1m (default)' },
  { host: 'docs.tendlo.example', binds: 'VPN only', ups: ['static'], req: 288, s5: 0, c499: 0, c4: 2, p50: 2, p95: 5, timeout: '60s (default)', body: '1m (default)' },
];

export const EDGE_SETTINGS: [string, string][] = [
  ['worker_connections', '4096 per worker, 12 workers'],
  ['keepalive_timeout', '65 s'],
  ['client_max_body_size', '1m (default) × 7 · 25m × 2 · 2000m × 2 · 100m × 1 · 16m × 1 · 10m × 1'],
  ['proxy_read_timeout', '60s (default) × 7 · 120s × 2 · 300s × 2 · 3600s × 1 · 600s × 1 · 30s × 1'],
  ['limit_req', 'login: 10 r/min per IP on POST /v2/auth/*; uploads: 30 r/min per helper on /v2/visits/*/signature'],
  ['access log format', 'json: $host $status $request_time $upstream_addr $upstream_response_time $request_length $bytes_sent'],
  ['vhosts by bind', `public ${VHOSTS.filter((v) => v.binds === 'public').length} · VPN only ${VHOSTS.filter((v) => v.binds === 'VPN only').length}`],
  ['log shipping', 'the ouo collector filelog receiver → Loki, service_name="nginx"'],
];

/** Requests per hour on the edge by status class, the last 24 h. */
export const STATUS_MIX = (() => {
  const r = rng(4242);
  const total = VHOSTS.reduce((a, v) => a + v.req, 0);
  const hours = Array.from({ length: 24 }, (_, i) => NOW - (23 - i) * HOUR);
  const w = hours.map((_, i) => 0.3 + Math.max(0, Math.sin(((i - 4) / 24) * Math.PI * 2 - 1)) + r.next() * 0.15);
  const ws = w.reduce((a, b) => a + b, 0);
  const all = w.map((x) => (total * x) / ws);
  return {
    hours,
    s2: all.map((n) => n * 0.948),
    s3: all.map((n) => n * 0.021),
    s4: all.map((n) => n * 0.028),
    s5: all.map((n) => n * 0.003),
    total,
  };
})();

export const edgeTotals = (() => {
  const req = VHOSTS.reduce((a, v) => a + v.req, 0);
  const s5 = VHOSTS.reduce((a, v) => a + v.s5, 0);
  const c499 = VHOSTS.reduce((a, v) => a + v.c499, 0);
  const api = VHOSTS[0]!;
  return { req, s5, c499, api, limited: 212, kb: KB };
})();
