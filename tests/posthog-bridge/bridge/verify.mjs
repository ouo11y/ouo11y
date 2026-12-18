// node bridge/verify.mjs [captures folder] [platform or platform/scenario ...]
// Checks a run through the bridge (README "Through a bridge") against what the fake PostHog got:
//
//   bytes    what the SDK sent is what PostHog got, and the SDK got PostHog's answer (posthogtap compare)
//   records  every event PostHog took has the ouo records it should have in Loki, by uuid, with its
//            session.id; none twice, none that no event explains
//   replay   every recorded event is in Muninn, equal and in order; sequences without a gap
//   readers  libs/ouo-go reads the sessions (bridge/readers)
//   metrics  the bridge's own counters are in Mimir (only when everything is checked)
//
// The expected records are worked out here from the raw captures, not taken from the receiver.
// Environment: eval "$(deploy/envs/ouo-env env <env>)". Writes <captures folder>/verify.json.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { load } from "../scripts/decode.mjs";

const root = new URL("..", import.meta.url).pathname;
const { OUO_LOKI_URL: LOKI, OUO_MUNINN_URL: MUNINN } = process.env;
if (!LOKI || !MUNINN) throw new Error('run eval "$(deploy/envs/ouo-env env <env>)" first');
const PROJECT = process.env.OUO_PROJECT_ID ?? "demo";
const READ_TOKEN = process.env.OUO_MUNINN_READ_TOKEN ?? "mrt_dev_0000000000000000";
const [dir = join(root, "captures"), ...only] = process.argv.slice(2);
/** What the apps type into fields: it must be in no record. */
const TYPED = ["Ada Example", "not-a-secret", "Sample"];

const hex = (id) => id.toLowerCase().replaceAll("-", "");
const add = (map, k, v) => map.set(k, [...(map.get(k) ?? []), v]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- what ouo should hold -------------------------------------------------------------

const TAPS = new Set(["touch", "click", "tap", "primary_action", "menu_action", "long_press", "swipe"]);
const STATES = { "Application Opened": "foreground", "Application Became Active": "foreground", "Application Backgrounded": "background" };

/** The names of the records one event becomes (spec section 7). */
function recordNames(ev, session, states) {
  const p = ev.properties ?? {};
  const web = p.$lib === "web";
  const type = p.$event_type;
  switch (ev.event) {
    case "$pageview": return ["browser.navigation"];
    case "$screen": return ["navigation"];
    case "$rageclick": case "$dead_click": return ["ouo.user_action.frustration"];
    case "$exception": return !web && p.$exception_level === "fatal" ? ["exception", "session.end"] : ["exception"];
    case "$web_vitals": return ["FCP", "LCP", "CLS", "INP"].filter((v) => p[`$web_vitals_${v}_value`] !== undefined).map(() => "browser.web_vital");
    case "$autocapture":
      if (web) return [type === "click" ? "browser.user_action.click" : `posthog.autocapture.${type}`];
      return [TAPS.has(type) ? "ui.tap" : `posthog.autocapture.${type}`];
  }
  if (!web && STATES[ev.event]) {
    if (states.get(session) === STATES[ev.event]) return [];
    states.set(session, STATES[ev.event]);
    return ["app.lifecycle"];
  }
  return ev.event.startsWith("$") ? [] : [ev.event];
}

const inflate = (v) => (typeof v === "string" && v.startsWith("\x1f\x8b") ? JSON.parse(gunzipSync(Buffer.from(v, "latin1")).toString("utf8")) : v);
/** An rrweb event without posthog-js's own compression. */
function plain({ cv, ...e }) {
  if (!cv) return e;
  if (typeof e.data === "string") return { ...e, data: inflate(e.data) };
  return { ...e, data: Object.fromEntries(Object.entries(e.data).map(([k, v]) => [k, inflate(v)])) };
}

function expected(requests) {
  const x = { events: new Map(), sessions: new Set(), streams: new Map(), logs: new Map(), untranslated: 0, resent: 0, rejected: 0 };
  const states = new Map();
  for (const r of requests) {
    const took = r.response.status >= 200 && r.response.status < 300;
    if (r.request.path.startsWith("/i/v1/logs") && took) {
      for (const rl of r.json.resourceLogs) for (const sl of rl.scopeLogs) for (const l of sl.logRecords) {
        const at = (k) => l.attributes?.find((a) => a.key === k)?.value?.stringValue ?? "";
        const key = `${hex(at("sessionId"))} ${at("log.source").startsWith("console") ? "console" : "log"}`;
        x.logs.set(key, (x.logs.get(key) ?? 0) + 1);
        x.sessions.add(hex(at("sessionId")));
      }
    }
    for (const ev of r.events) {
      if (!took) { x.rejected++; continue; }
      const session = hex(ev.session_id ?? ev.properties.$session_id ?? "");
      if (x.events.has(ev.uuid)) { x.resent++; continue; }
      const names = ev.event === "$snapshot" ? [] : recordNames(ev, session, states);
      x.events.set(ev.uuid, { event: ev.event, session, names });
      if (names.length || ev.event === "$snapshot") { if (session) x.sessions.add(session); } else x.untranslated++;
      if (ev.event === "$snapshot") {
        const p = ev.properties;
        const key = `${session}/${hex(ev.window_id ?? p.$window_id ?? p.$session_id)}`;
        const format = p.$snapshot_source === "mobile" ? "posthog-mobile/1" : "rrweb/2";
        const data = Array.isArray(p.$snapshot_data) ? p.$snapshot_data : [p.$snapshot_data];
        const s = x.streams.get(key) ?? { format, events: [] };
        s.events.push(...(format === "rrweb/2" ? data.map(plain) : data));
        x.streams.set(key, s);
      }
    }
  }
  return x;
}

// --- what ouo holds -------------------------------------------------------------------

async function loki(filter, from) {
  const query = `{ouo_project_id="${PROJECT}", event_name!="ouo.replay.chunk"} | ${filter}`;
  const r = await fetch(`${LOKI}/loki/api/v1/query_range?${new URLSearchParams({ query, start: String(BigInt(from) * 1_000_000n), limit: "5000", direction: "forward" })}`);
  if (!r.ok) throw new Error(`loki ${r.status}: ${await r.text()}`);
  return (await r.json()).data.result.flatMap((s) => s.values.map(([time, body, meta]) => ({ ...s.stream, ...meta, time, body })));
}
async function muninn(path) {
  const r = await fetch(`${MUNINN}${path}`, { headers: { authorization: `Bearer ${READ_TOKEN}` } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`muninn ${r.status} ${path}`);
  return r;
}

// --- checks ---------------------------------------------------------------------------

const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);

async function verify(platform, scenario) {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: Boolean(ok), detail });
  const sdkSide = join(dir, "sdk-side", platform, scenario);
  const upstream = join(dir, platform, scenario);
  const cmp = spawnSync(join(root, ".build/posthogtap"), ["compare", sdkSide, upstream], { encoding: "utf8" });
  const lines = cmp.stdout.trim().split("\n");
  // The mobile apps also call GET /stock on that host, for network replay: no SDK request and no token, so the
  // bridge has to answer 404 itself (spec 3.2).
  const own = load(sdkSide).filter((r) => r.request.path === "/stock");
  const differences = lines.slice(0, -1).filter((l) => !/^MISSING .* GET \/stock /.test(l));
  const ownOK = own.every((r) => r.response.status === 404) && lines.length - 1 - differences.length === own.length;
  check("bytes", cmp.status !== 2 && !differences.length && / extra at upstream: 0,/.test(lines.at(-1)) && ownOK, `${lines.at(-1)}${own.length ? ` (the app's own ${own.length} without a token: 404)` : ""}${differences.length ? `\n      ${differences.slice(0, 8).join("\n      ")}` : ""}`);

  const requests = load(upstream);
  const asked = (re) => requests.filter((r) => re.test(r.request.path));
  const other = { flags: asked(/^\/flags/), "remote config": asked(/^\/array\//), scripts: asked(/^\/static\//) };
  check("flags and config", Object.values(other).flat().every((r) => r.response.status < 300), Object.entries(other).map(([k, v]) => `${v.length} ${k}`).join(", "));
  const x = expected(requests);
  const from = Date.parse(requests[0].request.time) - 3600_000;
  const want = [...x.events.values()].reduce((n, e) => n + e.names.length, 0) + [...x.logs.values()].reduce((a, b) => a + b, 0);

  // Records arrive through batches and queues: wait for the number, then a little for what should not come.
  let got = [];
  for (let i = 0; i < 20; i++) {
    const ids = [...x.sessions].join("|");
    got = [...(await loki(`session_id=~"${ids}"`, from)), ...(await loki('ouo_posthog_session_match="none"', from)).filter((l) => x.events.has(l.ouo_posthog_event_uuid))];
    if (got.filter((l) => l.event_name !== "session.start").length >= want) break;
    await sleep(1000);
  }
  const byUUID = new Map(), logs = new Map(), starts = new Map(), problems = [];
  for (const l of got) {
    if (l.event_name === "session.start") starts.set(l.session_id, (starts.get(l.session_id) ?? 0) + 1);
    else if (l.ouo_posthog_event_uuid) add(byUUID, l.ouo_posthog_event_uuid, l);
    else logs.set(`${l.session_id} ${l.event_name}`, (logs.get(`${l.session_id} ${l.event_name}`) ?? 0) + 1);
  }
  let matched = 0;
  for (const [uuid, e] of x.events) {
    const have = byUUID.get(uuid) ?? [];
    byUUID.delete(uuid);
    const names = have.map((l) => l.event_name).sort();
    if (names.join() !== [...e.names].sort().join()) problems.push(`${e.event} ${uuid}: want [${e.names}], have [${names}]`);
    else if (have.some((l) => (l.session_id ?? "") !== e.session)) problems.push(`${e.event} ${uuid}: session ${have[0].session_id}, want ${e.session}`);
    else matched++;
  }
  for (const [uuid, ls] of byUUID) problems.push(`${ls[0].event_name} ${uuid}: PostHog never took this event`);
  const recordCount = got.length - [...starts.values()].reduce((a, b) => a + b, 0);
  check("records", !problems.length, `${matched}/${x.events.size} events matched, ${recordCount}/${want} records, ${x.untranslated} events with none by design, ${x.resent} resent, ${x.rejected} refused by PostHog${problems.length ? `\n      ${problems.slice(0, 8).join("\n      ")}` : ""}`);
  check("logs", same(Object.fromEntries(logs), Object.fromEntries(x.logs)), `${[...logs.values()].reduce((a, b) => a + b, 0)}/${[...x.logs.values()].reduce((a, b) => a + b, 0)} log records`);
  check("session.start", [...x.sessions].every((s) => starts.get(s) === 1), `${starts.size}/${x.sessions.size} sessions, one start each`);
  const leaked = TYPED.filter((t) => got.some((l) => JSON.stringify(l).includes(t)));
  check("privacy", !leaked.length, leaked.length ? `typed text found: ${leaked}` : "no typed text in a record");

  const counts = {};
  for (const l of got) counts[l.event_name] = (counts[l.event_name] ?? 0) + 1;

  let chunks = 0, held = 0, wantEvents = 0;
  const replayProblems = [];
  for (const [key, s] of x.streams) {
    const [session, stream] = key.split("/");
    wantEvents += s.events.length;
    let m, entry;
    for (let i = 0; i < 20; i++) {
      m = await (await muninn(`/api/v1/projects/${PROJECT}/sessions/${session}/replays/${session}`))?.json();
      entry = m?.streams.find((t) => t.stream_id === stream);
      if (entry && (await streamEvents(entry)).length >= s.events.length) break;
      await sleep(1000);
    }
    if (!entry) { replayProblems.push(`${key}: not in Muninn`); continue; }
    const have = await streamEvents(entry);
    chunks += entry.chunks.length;
    held += have.length;
    if (entry.missing?.length || entry.chunks.some((c, i) => c.sequence !== i)) replayProblems.push(`${key}: sequences ${entry.chunks.map((c) => c.sequence)}`);
    if (entry.chunks.some((c) => c.format !== s.format)) replayProblems.push(`${key}: format ${entry.chunks.map((c) => c.format)}, want ${s.format}`);
    const at = s.events.findIndex((e, i) => !same(e, have[i]));
    if (have.length !== s.events.length || at >= 0) replayProblems.push(`${key}: ${have.length}/${s.events.length} events, first difference at ${at}`);
  }
  if (x.streams.size) check("replay", !replayProblems.length, `${held}/${wantEvents} recorded events equal, ${chunks} chunks, ${x.streams.size} streams, ${[...new Set([...x.streams.values()].map((s) => s.format))]}${replayProblems.length ? `\n      ${replayProblems.join("\n      ")}` : ""}`);

  const having = (test) => new Set([...x.events.values()].filter(test).map((e) => e.session));
  const crashed = having((e) => e.names.includes("session.end"));
  const errored = [...having((e) => e.event === "$exception")].filter((id) => !crashed.has(id)).length;
  const wantHealth = `${x.sessions.size - errored - crashed.size} healthy, ${errored} errored, ${crashed.size} crashed`;
  // A shop funnel: who opened the shop, put something in the cart, ordered.
  const first = platform.startsWith("web") ? "page:/*" : "page:/Home*"; // Android: HomeActivity
  const read = JSON.parse(execFileSync("go", ["run", ".", "-project", PROJECT, "-from", String(from), "-funnel", `${first},event:product_added,event:order_placed`, ...x.sessions], { cwd: join(root, "bridge/readers"), encoding: "utf8", env: { ...process.env, MUNINN_READ_TOKEN: READ_TOKEN } }));
  const bad = [...x.sessions].filter((id) => {
    const s = read.sessions[id];
    return !s.listed || s.replay !== [...x.streams.keys()].some((k) => k.startsWith(id)) || s.events !== got.filter((l) => l.session_id === id).length || s.start_offset_ms !== 0;
  });
  const health = `${read.health.healthy} healthy, ${read.health.errored} errored, ${read.health.crashed} crashed`;
  const wantFunnel = [x.sessions.size, ...["product_added", "order_placed"].map((name) => having((e) => e.event === name).size)];
  const ok = !bad.length && health === wantHealth && same(read.funnel, wantFunnel);
  check("readers", ok, `${x.sessions.size - bad.length}/${x.sessions.size} sessions as captured; ${health}${health === wantHealth ? "" : ` (want ${wantHealth})`}; funnel ${read.funnel.join(" > ")}${same(read.funnel, wantFunnel) ? "" : ` (want ${wantFunnel})`}; pages ${Object.values(read.sessions).map((s) => s.pages.join(" ")).join(" | ")}${bad.length ? `\n      ${JSON.stringify(bad.map((id) => [id, read.sessions[id]]))}` : ""}`);
  return { platform, scenario, sessions: [...x.sessions], requests: requests.length, events: x.events.size, counts, results };
}

async function streamEvents(entry) {
  const out = [];
  for (const c of entry.chunks) {
    const text = Buffer.from(await (await muninn(c.path)).arrayBuffer()).toString("utf8");
    for (const line of text.split("\n")) if (line) out.push(JSON.parse(line));
  }
  return out;
}

/** The bridge's own metrics. They add up over runs, so there are at least as many events as in the captures. */
async function metrics(report) {
  const query = 'sum by (__name__) ({__name__=~"ouo_posthog_.+", event!="logs"})';
  const want = report.reduce((n, r) => n + r.events, 0);
  let have = {};
  for (let i = 0; i < 45; i++) { // scraped every few seconds
    const r = await (await fetch(`${process.env.OUO_MIMIR_URL}/prometheus/api/v1/query?${new URLSearchParams({ query })}`)).json();
    have = Object.fromEntries(r.data.result.map((s) => [s.metric.__name__, Number(s.value[1])]));
    if (have.ouo_posthog_events_total >= want) break;
    await sleep(2000);
  }
  return { name: "metrics", ok: have.ouo_posthog_events_total >= want && have.ouo_posthog_requests_total > 0 && "ouo_posthog_queue_bytes" in have && have.ouo_posthog_upstream_duration_seconds_count > 0,
    detail: `${have.ouo_posthog_events_total} events and ${have.ouo_posthog_requests_total} requests counted in Mimir, ${want} events in the captures` };
}

const report = [];
for (const platform of readdirSync(join(dir, "sdk-side")).sort()) {
  for (const scenario of readdirSync(join(dir, "sdk-side", platform)).sort()) {
    const name = `${platform}/${scenario}`;
    if (only.length && !only.some((o) => name === o || platform === o)) continue;
    if (!existsSync(join(dir, name))) continue;
    const r = await verify(platform, scenario);
    report.push(r);
    console.log(`${name}: ${r.requests} requests, ${r.events} events`);
    for (const c of r.results) console.log(`  ${c.ok ? "PASS" : "FAIL"} ${c.name}: ${c.detail}`);
  }
}
if (!only.length) {
  const m = await metrics(report);
  report.push({ platform: "bridge", scenario: "metrics", sessions: [], requests: 0, events: 0, counts: {}, results: [m] });
  console.log(`bridge\n  ${m.ok ? "PASS" : "FAIL"} ${m.name}: ${m.detail}`);
}
writeFileSync(join(dir, only.length ? "verify-part.json" : "verify.json"), JSON.stringify(report, null, 2));
const all = report.flatMap((r) => r.results);
console.log(`${all.filter((c) => c.ok).length}/${all.length} checks passed in ${report.filter((r) => r.platform !== "bridge").length} scenarios`);
process.exit(all.length && all.every((c) => c.ok) ? 0 : 1);
