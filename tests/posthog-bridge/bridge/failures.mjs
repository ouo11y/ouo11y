// node bridge/failures.mjs
// The cases a healthy stack does not show: projects without an upstream (from a real browser), unknown
// tokens, oversized and bomb bodies, quota answers, an upstream that fails or hangs. Runs the collector
// binary (OUO_COLLECTOR_BIN, default collector/dist/ouo-collector) with bridge/failures.yaml, a tap as
// PostHog, and receives the collector's OTLP/JSON itself: no stack needed.
import { spawn } from "node:child_process";
import { mkdirSync, openSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";
import { load } from "../scripts/decode.mjs";

const root = new URL("..", import.meta.url).pathname;
const bin = process.env.OUO_COLLECTOR_BIN ?? join(root, "../../collector/dist/ouo-collector");
const work = join(root, ".build/failures");
const [TAP, BRIDGE, STRICT, OTLP, METRICS, PAGE] = [4600, 4601, 4602, 4603, 4604, 4605];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0, passed = 0;
const check = (name, ok, detail = "") => {
  ok ? passed++ : failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

// --- the stack ------------------------------------------------------------------------
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const records = []; // {name, attributes} of everything the collector exports
const otlp = createServer((req, res) => {
  const parts = [];
  req.on("data", (d) => parts.push(d)).on("end", () => {
    const value = (v) => Object.values(v ?? {})[0];
    for (const rl of JSON.parse(Buffer.concat(parts)).resourceLogs ?? []) for (const sl of rl.scopeLogs) for (const l of sl.logRecords)
      records.push({ name: l.eventName, ...Object.fromEntries([...rl.resource.attributes, ...l.attributes].map((a) => [a.key, value(a.value)])) });
    res.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
}).listen(OTLP, "127.0.0.1");
const children = [];
process.on("exit", () => children.forEach((c) => c.kill())); // also when a check throws or the output is closed
for (const port of [TAP, BRIDGE, PAGE]) if (await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false)) throw new Error(`port ${port} is in use`);
const run = (name, cmd, args, env) => {
  const log = openSync(join(work, `${name}.log`), "w");
  const child = spawn(cmd, args, { stdio: ["ignore", log, log], env: { ...process.env, ...env }, cwd: join(root, "web") });
  children.push(child);
  return child;
};
async function up(url) {
  for (let i = 0; i < 100; i++) {
    if (await fetch(url).then(() => true, () => false)) return;
    await sleep(100);
  }
  throw new Error(`${url} did not come up, see ${work}`);
}
const startTap = async () => {
  const child = run("tap", join(root, ".build/posthogtap"), ["-listen", `127.0.0.1:${TAP}`, "-dir", join(work, "tap"), "-sink", "-asset-cache", join(root, ".build/assets")]);
  await up(`http://127.0.0.1:${TAP}/`);
  return child;
};
const fault = (f) => fetch(`http://127.0.0.1:${TAP}/__tap/fault`, { method: "POST", body: JSON.stringify(f) });

// --- requests -------------------------------------------------------------------------
const FORWARD = "phc_forward"; // the project without an upstream has the demo shop's token
let n = 0;
const uuid = () => `01a289da-0000-7000-8000-${String(++n).padStart(12, "0")}`;
const event = (name, properties = {}) => ({ uuid: uuid(), event: name, timestamp: new Date().toISOString(), distinct_id: "d1", properties: { $lib: "web", $session_id: "01a289da-0000-7000-8000-00000000aaaa", ...properties } });
const post = (port, path, body, headers = {}) =>
  fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", body: typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body), headers })
    .then(async (r) => ({ status: r.status, text: await r.text() }), () => ({ status: 0, text: "" }));
const translated = async (name, want = 1) => {
  for (let i = 0; i < 30 && records.filter((r) => r.name === name).length < want; i++) await sleep(100);
  await sleep(want ? 300 : 1200); // and nothing after it
  return records.filter((r) => r.name === name).length;
};
const atTap = () => load(join(work, "tap")).length;
const metric = async (pattern) => {
  const text = await (await fetch(`http://127.0.0.1:${METRICS}/metrics`)).text();
  return text.split("\n").filter((l) => pattern.test(l)).reduce((sum, l) => sum + Number(l.split(" ").at(-1)), 0);
};
const dropped = (reason) => metric(new RegExp(`^ouo_posthog_translate_dropped_total\\{.*reason="${reason}"`));

try {
  let tap = await startTap();
  run("collector", bin, ["--config", join(root, "bridge/failures.yaml")]);
  await up(`http://127.0.0.1:${BRIDGE}/`);

  // A project without an upstream, from a real posthog-js on another origin.
  run("pages", process.execPath, ["server.mjs"], { PAGE_PORT: String(PAGE) });
  await up(`http://localhost:${PAGE}/`);
  const browser = await chromium.launch({ channel: "chromium", args: ["--disable-blink-features=AutomationControlled", "--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36"] });
  for (const [mode, opts] of [["json config", {}], ["config.js", { opt_in_site_apps: true }]]) {
    records.length = 0;
    const page = await browser.newPage();
    const errors = [], answers = [];
    page.on("console", (m) => m.type() === "error" && !m.location().url.endsWith("/favicon.ico") && errors.push(m.text()));
    page.on("response", (r) => r.url().includes(`:${BRIDGE}/`) && answers.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`));
    await page.goto(`http://shop.localhost:${PAGE}/product.html?host=${encodeURIComponent(`http://127.0.0.1:${BRIDGE}`)}&opts=${encodeURIComponent(JSON.stringify(opts))}`);
    await sleep(3000);
    await page.click("#add");
    await page.click("#dead");
    await sleep(6000);
    await page.goto("about:blank"); // sends what is queued
    await sleep(1000);
    await page.close();
    const names = new Set(records.map((r) => r.name));
    const want = ["session.start", "browser.navigation", "browser.user_action.click", "product_added", "browser.web_vital", "ouo.user_action.frustration", "ouo.replay.chunk"];
    check(`upstream none, ${mode}: every signal of a browser, replay included`, want.every((w) => names.has(w)), `${records.length} records, ${answers.length} answers${want.filter((w) => !names.has(w)).map((w) => `, no ${w}`).join("")}`);
    check(`upstream none, ${mode}: every answer is 2xx and passes CORS`, answers.length > 4 && answers.every((a) => / 20\d$/.test(a)) && !errors.length, [...answers.filter((a) => !/ 20\d$/.test(a)), ...errors].slice(0, 4).join("; "));
  }
  await browser.close();

  // Tokens nobody knows.
  let before = atTap();
  let r = await post(BRIDGE, "/e/", { api_key: "phc_unknown", ...event("stranger") });
  check("unknown token with passthrough_upstream: forwarded, not translated", r.status === 200 && atTap() === before + 1 && (await translated("stranger", 0)) === 0, `${r.status}`);
  r = await post(STRICT, "/e/", { api_key: "phc_unknown", ...event("stranger") });
  const flags = await post(STRICT, "/flags/?v=2", { api_key: "phc_unknown" });
  check("unknown token without it: 401 for a capture, 404 for the rest, nothing forwarded", r.status === 401 && JSON.parse(r.text).code === "invalid_api_key" && flags.status === 404 && atTap() === before + 1, `${r.status}, ${flags.status}`);

  // Bodies over the limits (failures.yaml: 1 MiB on the wire, 4 MiB decoded).
  before = atTap();
  r = await post(BRIDGE, "/e/", Buffer.alloc((1 << 20) + 1, 32));
  check("body over max_request_body_size: 413, not forwarded", r.status === 413 && atTap() === before, `${r.status}`);
  const bomb = gzipSync(JSON.stringify({ api_key: FORWARD, ...event("bomb", { pad: "0".repeat(60 << 20) }) }));
  r = await post(BRIDGE, "/e/", bomb);
  check("gzip bomb: forwarded as sent, not translated", r.status === 200 && atTap() === before + 1 && (await translated("bomb", 0)) === 0 && (await dropped("encoding")) + (await dropped("too_large")) === 1, `${bomb.length} bytes, 60 MiB decoded`);
  r = await post(BRIDGE, "/e/", { api_key: FORWARD, ...event("after_bomb") });
  check("the next event is translated", r.status === 200 && (await translated("after_bomb")) === 1);

  // Recordings over quota.
  const snapshot = event("$snapshot", { $window_id: uuid(), $snapshot_source: "web", $snapshot_data: [{ type: 4, timestamp: Date.now(), data: { href: "http://x/", width: 1, height: 1 } }] });
  records.length = 0;
  await fault({ status: 200, paths: ["/s"], body: '{"status":"Ok","quota_limited":["recordings"]}' });
  r = await post(BRIDGE, `/s/`, [{ api_key: FORWARD, ...snapshot }]);
  check("quota_limited recordings: the SDK sees it, nothing is stored", r.text.includes("quota_limited") && (await translated("ouo.replay.chunk", 0)) === 0 && (await dropped("quota_limited")) === 1, r.text);
  await fault({});

  // PostHog fails, hangs, is gone. The same event is sent again, as the SDKs do.
  const paid = { api_key: FORWARD, ...event("paid") };
  await fault({ status: 500 });
  r = await post(BRIDGE, "/e/", paid);
  check("upstream 500: passed on, not translated", r.status === 500 && (await translated("paid", 0)) === 0, `${r.status}`);
  await fault({ hang: true });
  const t0 = Date.now();
  r = await post(BRIDGE, "/e/", paid);
  const took = Date.now() - t0;
  check("upstream hangs: connection aborted after upstream_timeout (1 s)", r.status === 0 && took >= 1000 && took < 2000 && (await translated("paid", 0)) === 0, `${took} ms`);
  await fault({});
  await new Promise((done) => (tap.once("exit", done), tap.kill()));
  r = await post(BRIDGE, "/e/", paid);
  check("upstream down: connection aborted, not translated", r.status === 0 && (await translated("paid", 0)) === 0);
  tap = await startTap();
  const both = [await post(BRIDGE, "/e/?retry_count=1", paid), await post(BRIDGE, "/e/?retry_count=2", paid)];
  check("upstream back, sent twice: both forwarded, translated once", both.every((x) => x.status === 200) && (await translated("paid")) === 1 && (await dropped("duplicate")) === 1);
} finally {
  otlp.close();
}
console.log(`${passed}/${passed + failed} checks passed`);
process.exit(failed ? 1 : 0);
