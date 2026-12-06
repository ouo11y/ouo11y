// Writes the JSON the demo reads: fixtures/<page>.json for the pages already on JSON, and
// fixtures/telemetry/*.json for Explore. Run it when a generator in scripts/generate/ changes:
//
//   npm run fixtures -w examples/demo-dashboard
//
// Times are written as they are now, with `generatedAt`; the app moves them to the reader's
// "now" (src/shift.ts). The output is deterministic apart from that moment.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NOW } from '../src/synthetic/core';
import { SESSION_TILES, buildSessions } from './generate/sessions';
import type { RouteRow } from './generate/telemetry';
import { routeFile as routeFileOf } from '../src/model/endpoint-keys';

const out = (p: string) => fileURLToPath(new URL(`../fixtures/${p}`, import.meta.url));
const write = (p: string, data: object) => {
  const json = JSON.stringify({ generatedAt: NOW, ...data });
  writeFileSync(out(p), json + '\n');
  console.log(`fixtures/${p}  ${(json.length / 1024).toFixed(0)} kB`);
};
mkdirSync(out('telemetry'), { recursive: true });

// Sessions and the Overview first: the generators still in src/synthetic/ read them back.
const sessions = buildSessions();
write('sessions.json', { sessions, tiles: SESSION_TILES });
const { overviewFixture } = await import('./generate/overview');
write('overview.json', overviewFixture());

// The Backend pages: Endpoints (a list, and one file per route, fetched on its page), Database,
// Redis, Infrastructure.
const { endpointsFixtures } = await import('./generate/endpoints');
const endpoints = endpointsFixtures(sessions);
write('endpoints.json', endpoints.list);
rmSync(out('endpoints'), { recursive: true, force: true });
mkdirSync(out('endpoints'));
let bytes = 0;
for (const [file, d] of endpoints.details) {
  const json = JSON.stringify({ generatedAt: NOW, ...d });
  writeFileSync(out(`endpoints/${file}`), json + '\n');
  bytes += json.length;
}
console.log(`fixtures/endpoints/*.json  ${endpoints.details.size} routes, ${(bytes / 1024).toFixed(0)} kB`);
const { databaseFixture } = await import('./generate/database');
write('database.json', databaseFixture());
const { redisFixture } = await import('./generate/redis');
write('redis.json', redisFixture());
const { infrastructureFixture } = await import('./generate/infrastructure');
write('infrastructure.json', infrastructureFixture());

// Every trace id a page links to (a field named like "trace" holding 16 or 32 hex characters),
// with what the link says about it, so Explore finds each one.
const referenced = new Map<string, { name?: string; ms?: number; at?: number }>();
const seen = new Set<unknown>();
function walk(v: unknown) {
  if (!v || typeof v !== 'object' || seen.has(v)) return;
  seen.add(v);
  if (Array.isArray(v)) return v.forEach(walk);
  const o = v as Record<string, unknown>;
  for (const [k, x] of Object.entries(o)) {
    if (/trace/i.test(k) && typeof x === 'string' && /^[0-9a-f]{16}([0-9a-f]{16})?$/.test(x)) {
      const name = [o.method, o.route ?? o.path].every((p) => typeof p === 'string') ? `${o.method} ${o.route ?? o.path}` : typeof o.endpoint === 'string' ? o.endpoint : undefined;
      const ms = typeof o.ms === 'number' ? o.ms : typeof o.duration === 'number' ? o.duration : undefined;
      const at = typeof o.at === 'number' ? o.at : typeof o.start === 'number' ? o.start : undefined;
      referenced.set(x, { name, ms, at });
    } else walk(x);
  }
}
const dir = fileURLToPath(new URL('../src/synthetic/', import.meta.url));
for (const f of readdirSync(dir).filter((f) => f.endsWith('.ts'))) walk(await import(`../src/synthetic/${f}`));
// The Overview's slow-login link (its own fixture names the trace only in text).
referenced.set('7c41e0d9a2f84b6c', { name: 'POST /v2/auth/helper/session', ms: 11_800 });
// Each route page's typical trace ("Open trace"), and its requests that no session made: those
// are log lines only, and the datasource builds their traces from them.
const routeRows: RouteRow[] = [];
for (const e of endpoints.list.endpoints) {
  const d = endpoints.details.get(routeFileOf(e))!;
  referenced.set(d.split.trace, { name: `${e.method} ${e.route}`, ms: d.split.all, at: d.rows[0]?.at });
  for (const q of d.rows) if (!q.session) routeRows.push({ at: q.at, method: e.method, route: e.route, path: q.path, status: q.status, ms: q.ms, trace: q.trace });
}

const { buildTelemetry, buildMetrics } = await import('./generate/telemetry');
const { lines, traces } = buildTelemetry(sessions, referenced, routeRows);
write('telemetry/logs.json', { lines });
write('telemetry/traces.json', { traces });
write('telemetry/metrics.json', { series: buildMetrics() });
console.log(`${lines.length} log lines, ${Object.keys(traces).length} traces (${referenced.size} linked from pages)`);
