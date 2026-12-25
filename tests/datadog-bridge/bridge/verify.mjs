// node bridge/verify.mjs [captures folder] [platform or platform/scenario ...]
// Checks a run through the bridge (README "Through a bridge") against what the fake Datadog got:
//
//   scenario the run has every kind of event its golden fixture has, so that a run cut short proves nothing
//   bytes    what the SDK sent is what Datadog got, and the SDK got its answer (datadogtap compare)
//   records  every event Datadog took has the ouo records it should have in Loki, by its id, with its
//            session; none twice, none that no event explains
//   views    one navigation per view, and its last state in datadog.view, with its counts
//   vitals   the numbers of each page load, once
//   logs     every log record
//   traces   every request and every span of the SDK's tracing is in Tempo under Datadog's ids
//   replay   every segment is in Muninn, equal and in order; sequences without a gap
//   readers  libs/ouo-go reads the sessions (bridge/readers)
//   metrics  the bridge's own counters are in Mimir (only when everything is checked)
//
// The expected records are worked out here from the raw captures, not taken from the receiver.
// Environment: eval "$(deploy/envs/ouo-env env <env>)". Writes <captures folder>/verify.json.
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeAll } from "../scripts/decode.mjs";

const root = new URL("..", import.meta.url).pathname;
const { OUO_LOKI_URL: LOKI, OUO_MUNINN_URL: MUNINN, OUO_TEMPO_URL: TEMPO, OUO_MIMIR_URL: MIMIR } = process.env;
if (!LOKI || !MUNINN || !TEMPO) throw new Error('run eval "$(deploy/envs/ouo-env env <env>)" first');
const GOLDEN = join(root, "../../collector/receiver/ouodatadogreceiver/testdata/golden");
const PROJECT = process.env.OUO_PROJECT_ID ?? "demo";
const READ_TOKEN = process.env.OUO_MUNINN_READ_TOKEN ?? "mrt_dev_0000000000000000";
const [dir = join(root, "captures"), ...only] = process.argv.slice(2);
/** What the apps type into fields, and the user attributes they set: they must be in no record. */
const PRIVATE = ["Ada Example", "not-a-secret", "ada@example"];
/** view_idle: a view that never said it ended is reported this long after its last state. */
const IDLE_MS = 11 * 60_000;

const hex = (id) => (id ?? "").toLowerCase().replaceAll("-", "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const count = (map, k, n = 1) => map.set(k, (map.get(k) ?? 0) + n);
const sum = (map) => [...map.values()].reduce((a, b) => a + b, 0);

// --- what ouo should hold -------------------------------------------------------------

const GESTURES = new Set(["tap", "click", "swipe", "scroll"]);

/** The names of the records an event other than a view becomes (spec section 7). */
function recordNames(ev, web, started) {
  const session = hex(ev.session?.id);
  const appStart = () => (started.has(session) ? [] : (started.add(session), ["ouo.app.start"]));
  switch (ev.type) {
    case "action": {
      const type = ev.action.type;
      const frustration = (ev.action.frustration?.type ?? []).filter((f) => /^(rage|dead|error)_/.test(f)).map(() => "ouo.user_action.frustration");
      if (type === "custom") return [ev.action.target.name];
      if (type === "application_start") return appStart();
      if (web && type === "click") return ["browser.user_action.click", ...frustration];
      if (!web && GESTURES.has(type)) return ["ui.tap", ...frustration];
      return [`datadog.action.${type}`];
    }
    case "error":
      if (!web && ev.error.source === "network") return ["http.request.failed"];
      return ev.error.is_crash ? ["exception", "session.end"] : ["exception"];
    case "resource":
      if (web) return [];
      return [ev.resource.status_code > 0 && ev.resource.status_code < 500 ? "http.request" : "http.request.failed"];
    case "long_task": return ["datadog.long_task"];
    case "vital":
      if (ev.vital.type !== "app_launch") return [ev.vital.name];
      return ev.vital.app_launch_metric === "ttid" ? appStart() : [`datadog.app_launch.${ev.vital.app_launch_metric}`];
  }
  return [];
}

/** Undefined values never overwrite: a view_update names only what changed. */
const merge = (into, from) => {
  for (const [k, v] of Object.entries(from)) into[k] = v && typeof v === "object" && !Array.isArray(v) ? merge({ ...(into[k] ?? {}) }, v) : v;
  return into;
};

/** The web vitals of a page load that have a number. */
const vitalNames = ({ web, state: { view } }) =>
  web && view.loading_type === "initial_load"
    ? Object.entries({ ttfb: view.first_byte, fcp: view.first_contentful_paint, lcp: view.largest_contentful_paint, cls: view.cumulative_layout_shift, inp: view.interaction_to_next_paint }).filter(([, n]) => n !== undefined && n !== null).map(([k]) => k)
    : [];

function expected(requests) {
  const x = { events: new Map(), views: new Map(), sessions: new Set(), logs: new Map(), spans: new Set(), segments: new Map(), repeated: 0, refused: 0, untranslated: 0, last: 0 };
  const seen = new Set(), started = new Set();
  for (const r of requests) {
    const at = Date.parse(r.req.time);
    x.last = Math.max(x.last, at);
    if (!(r.resp.status >= 200 && r.resp.status < 300)) { x.refused++; continue; }
    if (r.track === "replay") {
      r.segments.forEach((s, i) => {
        const m = r.events[i];
        if (!m?.session) return; // images of a mobile replay
        const session = hex(m.session.id), key = `${session}/${hex(m.view.id)}`;
        const id = JSON.stringify([key, m.start, m.end, m.records_count, m.index_in_view]);
        if (seen.has(id)) { x.repeated++; return; }
        seen.add(id);
        x.sessions.add(session);
        x.segments.set(key, [...(x.segments.get(key) ?? []), { index: m.index_in_view, segment: s }]);
      });
      continue;
    }
    const digest = createHash("sha256").update(r.track + JSON.stringify(r.events)).digest("hex");
    if (seen.has(digest)) { x.repeated++; continue; }
    seen.add(digest);
    if (r.track === "logs") {
      for (const l of r.events) {
        const session = hex(l.session_id ?? l.session?.id);
        count(x.logs, `${session} ${l.origin === "console" ? "console" : "log"}`);
        if (session) x.sessions.add(session);
      }
      continue;
    }
    if (r.track === "spans") {
      for (const e of r.events) for (const s of e.spans) {
        const high = s["meta._dd.p.tid"] ?? s.meta?.["_dd.p.tid"] ?? "0";
        x.spans.add(`${high.padStart(16, "0")}${BigInt(`0x${s.trace_id}`).toString(16).padStart(16, "0").slice(-16)}/${s.span_id.padStart(16, "0")}`);
      }
      continue;
    }
    if (r.track !== "rum") continue;
    const beacon = r.query.get("_dd.api") === "beacon";
    const inOrder = [...r.events.filter((e) => /^view/.test(e.type)), ...r.events.filter((e) => !/^view/.test(e.type))]; // the spec reads views first
    for (const ev of inOrder) {
      const session = hex(ev.session?.id), web = ev.source === "browser" || (!ev.source && r.query.get("ddsource") === "browser");
      if (/^view/.test(ev.type)) {
        x.sessions.add(session);
        const v = x.views.get(hex(ev.view.id)) ?? { session, web, version: 0, state: {}, at };
        x.views.set(hex(ev.view.id), v);
        const full = ev.type === "view";
        if (ev._dd.document_version < v.version || (ev._dd.document_version === v.version && (!full || v.full))) continue; // Android sends an update, then the same state in full
        v.partial = !full && (v.partial || ev._dd.document_version > v.version + 1); // Android skips versions: only the next full view has it all
        v.full = full;
        v.version = ev._dd.document_version;
        v.at = at;
        v.state = ev.type === "view" ? ev : merge(v.state, ev);
        v.ended = v.state.view.is_active === false;
        if (beacon || v.ended) v.vitals ??= vitalNames(v);
        continue;
      }
      if (ev.type === "telemetry") { x.untranslated++; continue; }
      const id = ev[ev.type]?.id;
      const names = recordNames(ev, web, started);
      const request = web ? ev.type === "resource" && ["xhr", "fetch", "beacon"].includes(ev.resource.type) : ev.type === "resource" || (ev.type === "error" && ev.error.source === "network");
      if (request && ev._dd.trace_id) {
        const trace = ev._dd.trace_id.length === 32 ? ev._dd.trace_id : BigInt(ev._dd.trace_id).toString(16).padStart(32, "0");
        x.spans.add(`${trace}/${BigInt(ev._dd.span_id).toString(16).padStart(16, "0")}`);
      }
      if (!names.length) x.untranslated++;
      if (session) x.sessions.add(session);
      x.events.set(id, { type: ev.type, session, names, crash: ev.error?.is_crash === true, errored: ev.type === "error" });
    }
  }
  return x;
}

// --- what ouo holds -------------------------------------------------------------------

async function json(url, headers) {
  const r = await fetch(url, { headers });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${r.status} ${url}: ${await r.text()}`);
  return r.json();
}
async function loki(filter, from) {
  const out = [];
  for (let start = BigInt(from) * 1_000_000n; ; ) {
    const query = `{ouo_project_id="${PROJECT}", event_name!="ouo.replay.chunk"} | ${filter}`;
    const r = await json(`${LOKI}/loki/api/v1/query_range?${new URLSearchParams({ query, start: String(start), limit: "5000", direction: "forward" })}`);
    const page = r.data.result.flatMap((s) => s.values.map(([time, body, meta]) => ({ ...s.stream, ...meta, time, body })));
    out.push(...page);
    if (page.length < 5000) return out;
    start = page.reduce((m, l) => (BigInt(l.time) > m ? BigInt(l.time) : m), start) + 1n;
  }
}
async function tempo(trace) {
  const t = await json(`${TEMPO}/api/traces/${trace}`, { accept: "application/json" });
  const id = (b64) => (/^[0-9a-f]{16}$/.test(b64) ? b64 : Buffer.from(b64, "base64").toString("hex"));
  return (t?.batches ?? t?.resourceSpans ?? []).flatMap((b) => (b.scopeSpans ?? []).flatMap((s) => s.spans.map((sp) => `${trace}/${id(sp.spanId)}`)));
}
const muninn = (path) => json(`${MUNINN}${path}`, { authorization: `Bearer ${READ_TOKEN}` });

// --- checks ---------------------------------------------------------------------------

const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const list = (problems) => (problems.length ? `\n      ${problems.slice(0, 8).join("\n      ")}` : "");

/** The kinds of events in a capture, without what comes or not with the machine's load: long tasks, telemetry, ANRs the app survived. */
const kinds = (requests) =>
  new Set(requests.flatMap((r) => (r.track === "replay" ? ["replay"] : r.track !== "rum" ? [r.track] :
    r.events.filter((e) => !["long_task", "telemetry"].includes(e.type) && !(e.error?.category === "ANR" && !e.error.is_crash)).map((e) => (e.error?.is_crash ? "crash" : e.type.replace("_update", ""))))));

async function verify(platform, scenario) {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: Boolean(ok), detail });
  const upstream = join(dir, platform, scenario);
  const requests = decodeAll(upstream);
  const golden = join(GOLDEN, platform, scenario), have = kinds(requests);
  const missing = existsSync(golden) ? [...kinds(decodeAll(golden))].filter((k) => !have.has(k)) : []; // upstream-down has no fixture: it needs a bridge
  if (existsSync(golden)) check("scenario", !missing.length, missing.length ? `the run has no ${missing.join(", ")}: run it again` : `has ${[...have].sort().join(", ")}`);
  const cmp = spawnSync(join(root, ".build/datadogtap"), ["compare", join(dir, "sdk-side", platform, scenario), upstream], { encoding: "utf8" });
  check("bytes", cmp.status === 0, cmp.stdout.trim().split("\n").slice(-8).join("\n      "));

  const x = expected(requests);
  const from = Date.parse(requests[0].req.time) - 3600_000;
  const want = [...x.events.values()].reduce((n, e) => n + e.names.length, 0) + x.views.size + sum(x.logs);

  // Records arrive through batches and queues: wait for the number, then a little for what should not come.
  const summary = (l) => ["session.start", "datadog.view", "browser.web_vital"].includes(l.event_name) || (l.event_name === "session.end" && !l.ouo_datadog_event_id);
  let got = [];
  for (let i = 0; i < 20; i++) {
    got = await loki(`session_id=~"${[...x.sessions].join("|")}"`, from);
    if (got.filter((l) => !summary(l)).length >= want) break;
    await sleep(1000);
  }
  await sleep(1000);
  got = await loki(`session_id=~"${[...x.sessions].join("|")}"`, from);

  const byID = new Map(), logs = new Map(), starts = new Map(), ends = new Map(), navigations = new Map(), views = new Map(), vitals = new Map();
  for (const l of got) {
    if (l.event_name === "session.start") count(starts, l.session_id);
    else if (l.event_name === "session.end") count(ends, l.session_id);
    else if (/^(browser\.)?navigation$/.test(l.event_name)) count(navigations, l.ouo_view_id);
    else if (l.event_name === "datadog.view") views.set(l.ouo_view_id, [...(views.get(l.ouo_view_id) ?? []), l]);
    else if (l.event_name === "browser.web_vital") count(vitals, `${l.ouo_view_id} ${l.browser_web_vital_name}`);
    else if (l.event_name === "log" || l.event_name === "console") count(logs, `${l.session_id} ${l.event_name}`);
    else byID.set(l.ouo_datadog_event_id, [...(byID.get(l.ouo_datadog_event_id) ?? []), l]);
  }

  let problems = [], matched = 0, records = 0;
  for (const [id, e] of x.events) {
    const have = byID.get(id) ?? [];
    byID.delete(id);
    records += have.length;
    const names = e.names.filter((n) => n !== "session.end").sort().join();
    if (have.map((l) => l.event_name).sort().join() !== names) problems.push(`${e.type} ${id}: want [${names}], have [${have.map((l) => l.event_name)}]`);
    else if (have.some((l) => l.session_id !== e.session)) problems.push(`${e.type} ${id}: session ${have[0].session_id}, want ${e.session}`);
    else matched++;
  }
  for (const [id, ls] of byID) problems.push(`${ls[0].event_name} ${id}: Datadog never took this event`);
  check("records", !problems.length, `${matched}/${x.events.size} events matched, ${records} records, ${x.untranslated} with none by design, ${x.repeated} repeated, ${x.refused} requests refused by Datadog${list(problems)}`);

  problems = [];
  let reported = 0, waiting = 0;
  for (const [id, v] of x.views) {
    const records = views.get(id) ?? [], versions = records.map((l) => Number(l.ouo_datadog_view_document_version));
    const last = records.find((l) => Number(l.ouo_datadog_view_document_version) === v.version);
    const counts = (get) => ["action", "error", "crash", "resource", "long_task"].map((k) => `${k} ${get(k) ?? "-"}`).join(", ");
    const wantCounts = counts((k) => v.state.view[k]?.count), haveCounts = last && counts((k) => last[`ouo_datadog_view_${k}_count`]);
    if (last && (haveCounts !== wantCounts || Boolean(last.ouo_datadog_view_partial) !== v.partial)) problems.push(`view ${id}: ${haveCounts}, partial ${last.ouo_datadog_view_partial}; want ${wantCounts}, partial ${v.partial}`);
    if (navigations.get(id) !== 1 && !["ApplicationLaunch", "Background"].includes(v.state.view.name)) problems.push(`view ${id}: ${navigations.get(id) ?? 0} navigations`);
    if (new Set(versions).size !== versions.length) problems.push(`view ${id}: versions ${versions}`);
    if (Math.max(0, ...versions) === v.version) (reported++, (v.vitals ??= vitalNames(v))); // idle: with the vitals nothing announced
    else if ((!v.ended || v.partial) && Date.now() - v.at < IDLE_MS) waiting++;
    else problems.push(`view ${id}: datadog.view ${versions}, want version ${v.version}`);
    views.delete(id), navigations.delete(id);
  }
  for (const id of new Set([...views.keys(), ...navigations.keys()])) problems.push(`view ${id}: Datadog never took it`);
  check("views", !problems.length, `${reported}/${x.views.size} views with their last state${waiting ? `, ${waiting} not idle long enough to be reported` : ""}${list(problems)}`);

  const wantVitals = [...x.views].flatMap(([id, v]) => (v.vitals ?? []).map((name) => `${id} ${name}`)).sort();
  if (platform.startsWith("web")) check("vitals", same([...vitals].sort(), wantVitals.map((k) => [k, 1])), `${sum(vitals)}/${wantVitals.length} web vitals, each once`);
  check("logs", same(Object.fromEntries(logs), Object.fromEntries(x.logs)), `${sum(logs)}/${sum(x.logs)} log records`);

  const crashed = new Set([...x.events.values()].filter((e) => e.crash).map((e) => e.session));
  const closed = new Set([...x.views.values()].filter((v) => v.state.session?.is_active === false).map((v) => v.session));
  const mustEnd = new Set([...crashed, ...closed]);
  check("sessions", [...x.sessions].every((s) => starts.get(s) === 1 && (ends.get(s) ?? 0) === (mustEnd.has(s) ? 1 : 0)), `${starts.size}/${x.sessions.size} started once, ${ends.size}/${mustEnd.size} ended once`);
  const leaked = PRIVATE.filter((t) => got.some((l) => JSON.stringify(l).includes(t)));
  check("privacy", !leaked.length, leaked.length ? `found: ${leaked}` : "no typed text and no e-mail in a record");

  let spans = new Set();
  for (let i = 0; i < 20 && x.spans.size; i++) {
    spans = new Set((await Promise.all([...new Set([...x.spans].map((s) => s.slice(0, 32)))].map(tempo))).flat());
    if ([...x.spans].every((s) => spans.has(s))) break;
    await sleep(1000);
  }
  const lost = [...x.spans].filter((s) => !spans.has(s));
  if (x.spans.size) check("traces", !lost.length, `${x.spans.size - lost.length}/${x.spans.size} spans in Tempo under Datadog's ids${list(lost)}`);

  let chunks = 0, held = 0;
  const wantRecords = [...x.segments.values()].flat().reduce((n, s) => n + s.segment.records.length, 0);
  problems = [];
  for (const session of new Set([...x.segments.keys()].map((k) => k.split("/")[0]))) {
    const mine = [...x.segments].filter(([k]) => k.startsWith(session));
    const total = mine.reduce((n, [, s]) => n + s.length, 0);
    let m;
    for (let i = 0; i < 20; i++) {
      m = await muninn(`/api/v1/projects/${PROJECT}/sessions/${session}/replays/${session}`);
      if ((m?.streams ?? []).reduce((n, s) => n + s.chunks.length, 0) >= total) break;
      await sleep(1000);
    }
    const streams = await Promise.all((m?.streams ?? []).map(async (s) => ({ ...s, segments: await Promise.all(s.chunks.map((c) => muninn(c.path))) })));
    if (streams.length !== mine.length) problems.push(`${session}: ${streams.length} streams, want ${mine.length}`);
    for (const [key, segments] of mine) {
      const view = key.split("/")[1], web = platform.startsWith("web");
      if (web) segments.sort((a, b) => a.index - b.index);
      const s = streams.find((t) => (web ? t.stream_id === view : hex(t.segments[0]?.view?.id) === view));
      if (!s) { problems.push(`${key}: not in Muninn`); continue; }
      chunks += s.chunks.length;
      held += s.segments.reduce((n, g) => n + g.records.length, 0);
      if (s.missing?.length || s.chunks.some((c, i) => c.sequence !== i)) problems.push(`${key}: sequences ${s.chunks.map((c) => c.sequence)}`);
      if (s.chunks.some((c) => c.format !== (web ? "datadog-browser/1" : "datadog-mobile/1"))) problems.push(`${key}: format ${s.chunks[0].format}`);
      if (!same(s.segments, segments.map((g) => g.segment))) problems.push(`${key}: the segments differ`);
    }
  }
  if (x.segments.size) check("replay", !problems.length, `${held}/${wantRecords} recorded events equal and in order, ${chunks} segments, ${x.segments.size} streams${list(problems)}`);

  const errored = new Set([...x.events.values()].filter((e) => e.errored && e.names.includes("exception") && !crashed.has(e.session)).map((e) => e.session));
  const read = JSON.parse(execFileSync("go", ["run", ".", "-project", PROJECT, "-from", String(from), ...x.sessions], { cwd: join(root, "bridge/readers"), encoding: "utf8", env: { ...process.env, MUNINN_READ_TOKEN: READ_TOKEN } }));
  const bad = [...x.sessions].filter((id) => {
    const s = read.sessions[id];
    return !s.listed || s.replay !== [...x.segments.keys()].some((k) => k.startsWith(id)) || s.events !== got.filter((l) => l.session_id === id).length;
  });
  const wantHealth = `${x.sessions.size - errored.size - crashed.size} healthy, ${errored.size} errored, ${crashed.size} crashed`;
  const health = `${read.health.healthy} healthy, ${read.health.errored} errored, ${read.health.crashed} crashed`;
  check("readers", !bad.length && health === wantHealth, `${x.sessions.size - bad.length}/${x.sessions.size} sessions as captured; ${health}${health === wantHealth ? "" : ` (want ${wantHealth})`}; pages ${Object.values(read.sessions).map((s) => s.pages.join(" ")).join(" | ")}${bad.length ? `\n      ${JSON.stringify(bad.map((id) => [id, read.sessions[id]]))}` : ""}`);

  const counts = {};
  for (const l of got) counts[l.event_name] = (counts[l.event_name] ?? 0) + 1;
  return { platform, scenario, sessions: [...x.sessions], requests: requests.length, events: requests.reduce((n, r) => n + (r.track === "replay" ? r.segments.length : r.events.length), 0), counts, results };
}

/** The bridge's own metrics. They add up over runs, so there are at least as many requests as in the captures. */
async function metrics(report) {
  const want = report.reduce((n, r) => n + r.requests, 0);
  let have = {};
  for (let i = 0; i < 45; i++) { // scraped every few seconds
    const r = await json(`${MIMIR}/prometheus/api/v1/query?${new URLSearchParams({ query: 'sum by (__name__) ({__name__=~"ouo_datadog_.+"})' })}`);
    have = Object.fromEntries(r.data.result.map((s) => [s.metric.__name__, Number(s.value[1])]));
    if (have.ouo_datadog_requests_total >= want) break;
    await sleep(2000);
  }
  return { name: "metrics", ok: have.ouo_datadog_requests_total >= want && have.ouo_datadog_events_total > 0 && "ouo_datadog_queue_bytes" in have && have.ouo_datadog_upstream_duration_seconds_count > 0,
    detail: `${have.ouo_datadog_requests_total} requests and ${have.ouo_datadog_events_total} events counted in Mimir, ${want} requests in the captures` };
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
