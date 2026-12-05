// Settings: every store the Tendlo app reads, every feed a page depends on, every secret (set or
// not, never the value). One feed is stale and one secret missing, so "Needs attention" has work.

import { HOUR, MIN, NOW } from './core';

export type Health = 'ok' | 'not-set-up' | 'stale' | 'failing';
export type PageRef = { path: string; title: string };

const P = (path: string, title: string): PageRef => ({ path, title });

export interface Store {
  name: string;
  usedFor: string;
  pages: PageRef[];
  host: string;
  version: string;
  ms?: number;
  state: Health;
  detail?: string;
  problem?: string;
  fix?: string;
}

export const STORES: Store[] = [
  { name: 'Loki', usedFor: 'sessions, access-log aggregates, the clearance audit', pages: [P('sessions', 'Sessions'), P('people', 'People'), P('access', 'Access')], host: 'http://loki:3100', version: '3.7.1', ms: 38, state: 'ok' },
  { name: 'Tempo', usedFor: 'slow requests, example traces', pages: [P('endpoints', 'Endpoints'), P('sessions', 'Sessions')], host: 'http://tempo:3200', version: 'v2.9.0', ms: 22, state: 'ok' },
  { name: 'Mimir', usedFor: 'endpoint, job and SLO metrics', pages: [P('overview', 'Overview'), P('endpoints', 'Endpoints'), P('jobs', 'Jobs'), P('availability', 'Availability')], host: 'http://mimir:9009/prometheus', version: '2.17.0', ms: 41, state: 'ok' },
  { name: 'Muninn', usedFor: 'session replays and debug files', pages: [P('sessions', 'Sessions')], host: 'http://muninn:3400', version: '0.9.2', ms: 12, state: 'ok' },
  { name: 'Postgres', usedFor: 'business state: Flows, Features, Business alerts, People', pages: [P('flows', 'Flows'), P('features', 'Features'), P('people', 'People')], host: 'readonly_ouo@db.tendlo.example:5432/tendlo', version: '17.6', ms: 64, state: 'ok', detail: 'a column-restricted role: names (c3), amounts (c4) and personal data (c5) come through gated routes only' },
  { name: 'Keycloak', usedFor: 'verifies your ID token: your clearance', pages: [P('access', 'Access & clearance')], host: 'https://id.tendlo.example/realms/tendlo', version: '26.4', ms: 55, state: 'ok' },
];

export interface Feed {
  name: string;
  store: 'Loki' | 'Mimir' | 'Tempo';
  query: string;
  lastSeen: number;
  expect: string;
  state: Health;
  problem?: string;
  fix?: string;
  pages: PageRef[];
}

export const FEEDS: Feed[] = [
  { name: 'API access log', store: 'Loki', query: '{service_name="tendlo-api", kind="access"}', lastSeen: NOW - 4_000, expect: 'every few seconds', state: 'ok', pages: [P('people', 'People'), P('sessions', 'Sessions')] },
  { name: 'Helper app sessions', store: 'Loki', query: '{service_name="tendlo-helper-app"} | json | event="session"', lastSeen: NOW - 21_000, expect: 'every minute', state: 'ok', pages: [P('sessions', 'Sessions'), P('helper-app', 'Helper app')] },
  { name: 'Admin web sessions', store: 'Loki', query: '{service_name="tendlo-admin-web"} | json | event="session"', lastSeen: NOW - 6 * MIN, expect: 'office hours', state: 'ok', pages: [P('sessions', 'Sessions'), P('admin-web', 'Admin web')] },
  { name: 'Sentry bridge', store: 'Loki', query: '{service_name="ouo-collector", kind="sentry"}', lastSeen: NOW - 50_000, expect: 'every few minutes', state: 'ok', pages: [P('helper-app', 'Helper app'), P('admin-web', 'Admin web')] },
  { name: 'Clearance audit', store: 'Loki', query: '{service_name="tendlo-grafana-app", kind="clearance-audit"}', lastSeen: NOW - 3 * MIN, expect: 'on every c3+ read', state: 'ok', pages: [P('access', 'Access & clearance')] },
  { name: 'HTTP server metrics', store: 'Mimir', query: 'sum(rate(http_server_request_duration_seconds_count{service_name="tendlo-api"}[5m]))', lastSeen: NOW - 15_000, expect: 'every 15 s', state: 'ok', pages: [P('endpoints', 'Endpoints'), P('overview', 'Overview')] },
  { name: 'Job runs', store: 'Mimir', query: 'max by (job) (tendlo_job_last_success_timestamp_seconds)', lastSeen: NOW - 30_000, expect: 'every 30 s', state: 'ok', pages: [P('jobs', 'Jobs')] },
  { name: 'Payroll export', store: 'Mimir', query: 'tendlo_payroll_export_rows_total', lastSeen: NOW - 7 * HOUR, expect: 'hourly', state: 'stale', problem: 'last sample 7 h ago', fix: 'the export job lost its metrics port after the last deploy: add the port back in the job manifest', pages: [P('invoice-audit', 'Money audit'), P('jobs', 'Jobs')] },
  { name: 'API traces', store: 'Tempo', query: '{ resource.service.name = "tendlo-api" }', lastSeen: NOW - 2_000, expect: 'every few seconds', state: 'ok', pages: [P('endpoints', 'Endpoints'), P('sessions', 'Sessions')] },
  { name: 'Slow requests', store: 'Tempo', query: '{ resource.service.name = "tendlo-api" && duration > 1s }', lastSeen: NOW - 4 * MIN, expect: 'a few per hour', state: 'ok', pages: [P('endpoints', 'Endpoints')] },
];

export interface Secret {
  name: string;
  env: string;
  unlocks: string;
  set: boolean;
  fix?: string;
}

export const SECRETS: Secret[] = [
  { name: 'muninnReadToken', env: 'MUNINN_READ_TOKEN', unlocks: 'no replays on the session page', set: true },
  { name: 'postgresPassword', env: 'PG_READONLY_PASSWORD', unlocks: 'no business state: Flows, Features, People records', set: true },
  { name: 'sentryApiToken', env: 'SENTRY_API_TOKEN', unlocks: 'no issue links straight to Sentry (the bridge in Loki still works)', set: false, fix: 'create an internal integration token with project:read and set SENTRY_API_TOKEN' },
];

export const ENV_FILE = 'deploy/grafana/.env';
export const PROVISIONING = 'deploy/grafana/provisioning/plugins/tendlo.yaml';
export const VERSIONS = { plugin: '0.6.1', grafana: '13.0.2' };
