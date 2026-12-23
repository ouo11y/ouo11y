// Asserts a run of a golden app against an env, with the checks of docs/specs/mobile-sdk.md
// section 3 (checks.mjs), and prints them with the maturity row. README.md has the contract.
//
//   eval "$(deploy/envs/ouo-env env <env>)"
//   node tests/e2e/mobile-conformance/check.mjs --platform android --run <id> \
//     [--observed observed.json] [--proxy-log requests.jsonl] [--out result.json] [--only C1.1,C2.2] [--wait 120]
//
// Exit code: 1 when a check fails, 2 on a usage error, else 0. A check that did not run is
// printed as NOT RUN and does not fail the run.
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs, promisify } from "node:util";
import { CHECKS, HEX32, judge, maturity, normId, sessionsOf } from "./checks.mjs";

const usage = (message) => {
  console.error(message);
  process.exit(2);
};
const { values: args } = parseArgs({ options: { platform: { type: "string" }, run: { type: "string" }, observed: { type: "string" }, "proxy-log": { type: "string" }, out: { type: "string" }, only: { type: "string" }, wait: { type: "string", default: "120" } } });
if (!["android", "ios", "flutter"].includes(args.platform)) usage("--platform must be android, ios or flutter");
if (!/^[a-z0-9]{1,32}$/.test(args.run ?? "")) usage("--run must be 1 to 32 lowercase letters and digits");
const only = args.only?.split(",") ?? Object.keys(CHECKS);
for (const c of only) if (!CHECKS[c]) usage(`unknown check ${c}: ${Object.keys(CHECKS).join(", ")}`);
const store = (key) => (process.env[key] ?? usage(`${key} is not set: eval "$(deploy/envs/ouo-env env <env>)"`)).replace(/\/$/, "");
const [LOKI, TEMPO, MUNINN] = ["OUO_LOKI_URL", "OUO_TEMPO_URL", "OUO_MUNINN_URL"].map(store);

const PROJECT = process.env.OUO_PROJECT_ID ?? "demo";
const TOKEN = process.env.OUO_PROJECT_TOKEN ?? "pt_dev_demo_0000000000000000";
const SECRETS = [TOKEN, Buffer.from(`${PROJECT}:${TOKEN}`).toString("base64")];
const SERVICE = `conformance-${args.platform}-${args.run}`;
const FROM = Date.now() - 24 * 3600_000;
const until = () => Date.now() + 5 * 60_000; // a device clock can be ahead
const LIMIT = 5000; // Loki's max_entries_limit_per_query

async function getJSON(url, params = {}) {
  const res = await fetch(`${url}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

/** Every record of the run, with or without an event.name. */
async function readRecords() {
  const body = await getJSON(`${LOKI}/loki/api/v1/query_range`, { query: `{service_name="${SERVICE}"}`, start: `${FROM}000000`, end: `${until()}000000`, limit: LIMIT, direction: "forward" });
  const records = body.data.result.flatMap((s) => s.values.map(([ns, line]) => ({ time: Number(BigInt(ns) / 1_000_000n), name: s.stream.event_name ?? "", body: line, labels: s.stream })));
  if (records.length >= LIMIT) throw new Error(`the run has ${LIMIT} records or more: use a new run id`);
  return records;
}

/** A protobuf bytes field in Tempo's JSON: base64, or already hex. */
const hexId = (id, bytes) => (!id ? "" : new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(id) ? id : Buffer.from(id, "base64").toString("hex"));
const attributes = (list = []) => Object.fromEntries(list.map(({ key, value = {} }) => [key, value.intValue !== undefined ? Number(value.intValue) : Object.values(value)[0]]));

/** Every span of the traces the app's service has a span in, the demo backend's included. */
async function readSpans() {
  const found = await getJSON(`${TEMPO}/api/search`, { q: `{ resource.service.name = "${SERVICE}" }`, start: Math.floor(FROM / 1000), end: Math.floor(until() / 1000), limit: 1000, spss: 1 });
  const traces = await Promise.all((found.traces ?? []).map((t) => getJSON(`${TEMPO}/api/traces/${t.traceID}`)));
  return traces.flatMap((t) => (t.batches ?? t.trace?.resourceSpans ?? t.resourceSpans ?? []).flatMap((rs) => {
    const service = attributes(rs.resource?.attributes)["service.name"];
    return (rs.scopeSpans ?? []).flatMap((ss) => (ss.spans ?? []).map((s) => ({
      service,
      name: s.name,
      kind: { 2: "server", 3: "client", SPAN_KIND_SERVER: "server", SPAN_KIND_CLIENT: "client" }[s.kind] ?? "other",
      traceId: normId(hexId(s.traceId, 16)),
      spanId: hexId(s.spanId, 8),
      parentSpanId: hexId(s.parentSpanId, 8),
      attrs: attributes(s.attributes),
    })));
  }));
}

/** The sessions as libs/ouo-go reads them (reader/). */
async function readWithOuoGo(records) {
  const ids = sessionsOf(records).map((s) => s.id).filter((id) => HEX32.test(id));
  const { stdout } = await promisify(execFile)("go", ["run", ".", "-project", PROJECT, "-service", SERVICE, "-from", String(FROM), "-to", String(until()), ...ids], {
    cwd: path.join(import.meta.dirname, "reader"),
    env: { ...process.env, OUO_LOKI_URL: LOKI, OUO_TEMPO_URL: TEMPO, OUO_MUNINN_URL: MUNINN, OUO_MUNINN_READ_TOKEN: process.env.OUO_MUNINN_READ_TOKEN ?? "mrt_dev_0000000000000000" },
    maxBuffer: 256 << 20,
  });
  return JSON.parse(stdout);
}

const observed = args.observed ? JSON.parse(readFileSync(args.observed, "utf8")) : {};
const proxyLog = args["proxy-log"] ? readFileSync(args["proxy-log"], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : null;

// Records take seconds to reach Loki, traces up to a minute to be searchable: read until nothing
// fails twice in a row (a duplicate can arrive after a first good read), or the time is up.
const deadline = Date.now() + Number(args.wait) * 1000;
let results, records, good = 0;
for (;;) {
  let problem;
  try {
    const now = await readRecords();
    const [spans, reader] = await Promise.all([readSpans(), readWithOuoGo(now)]);
    records = now;
    results = judge({ platform: args.platform, run: args.run, records, spans, reader, proxyLog, observed, secrets: SECRETS }, only);
  } catch (err) {
    problem = err;
  }
  good = !problem && results.every((r) => r.result !== "fail") ? good + 1 : 0;
  if (good === 2) break;
  if (Date.now() >= deadline) {
    if (!problem) break;
    console.error(`the stores could not be read: ${problem.stderr || problem.message}`);
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, 5000));
}

const levels = maturity(results, records);
for (const r of results) console.log(`${r.result.toUpperCase().padEnd(8)} ${r.check.padEnd(7)} ${r.reason}`);
const count = (what) => results.filter((r) => r.result === what).length;
console.log(`\n${SERVICE}: ${count("pass")} pass, ${count("fail")} fail, ${count("not run")} not run`);
console.log(`maturity (${args.platform}): ${Object.entries(levels).map(([c, l]) => `${c} ${l}`).join(", ")}`);
if (args.out) writeFileSync(args.out, JSON.stringify({ platform: args.platform, run: args.run, service: SERVICE, at: new Date().toISOString(), results, maturity: levels, sessions: sessionsOf(records).map(({ id, scenario, status }) => ({ id, scenario, status })) }, null, 2) + "\n");
process.exit(count("fail") > 0 ? 1 : 0);
