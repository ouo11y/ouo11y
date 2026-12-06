// Writes the JSON the demo reads: fixtures/<page>.json for the pages already on JSON, and
// fixtures/telemetry/*.json for Explore. Run it when a generator in scripts/generate/ changes:
//
//   npm run fixtures -w examples/demo-dashboard
//
// Times are written as they are now, with `generatedAt`; the app moves them to the reader's
// "now" (src/shift.ts). The output is deterministic apart from that moment.
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NOW } from '../src/synthetic/core';
import { SESSION_TILES, buildSessions } from './generate/sessions';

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
// The Business pages: alerts first (features and flows name them by number), then the audit.
const { ALERTS } = await import('./generate/alerts');
const { FEATURES, ROUTES } = await import('./generate/features');
const { FLOWS } = await import('./generate/flows');
const { auditFixture } = await import('./generate/audit');
const business = { alerts: { alerts: ALERTS }, features: { features: FEATURES, routes: ROUTES }, flows: { flows: FLOWS }, audit: auditFixture(sessions) };
for (const [name, data] of Object.entries(business)) write(`${name}.json`, data);
const { overviewFixture } = await import('./generate/overview');
write('overview.json', overviewFixture());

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
walk(business);
// The generators still in src/synthetic/ (the files there that only re-export a model were walked above).
const MOVED = new Set(['alerts.ts', 'features.ts', 'flows.ts', 'audit.ts', 'sessions.ts']);
const dir = fileURLToPath(new URL('../src/synthetic/', import.meta.url));
for (const f of readdirSync(dir).filter((f) => f.endsWith('.ts') && !MOVED.has(f))) walk(await import(`../src/synthetic/${f}`));
// The Overview's slow-login link (its own fixture names the trace only in text).
referenced.set('7c41e0d9a2f84b6c', { name: 'POST /v2/auth/helper/session', ms: 11_800 });

const { buildTelemetry, buildMetrics } = await import('./generate/telemetry');
const { lines, traces } = buildTelemetry(sessions, referenced);
write('telemetry/logs.json', { lines });
write('telemetry/traces.json', { traces });
write('telemetry/metrics.json', { series: buildMetrics() });
console.log(`${lines.length} log lines, ${Object.keys(traces).length} traces (${referenced.size} linked from pages)`);
