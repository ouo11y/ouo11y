// node bridge/failures.mjs
// The cases a healthy stack does not show: a project without an upstream (from a real browser), unknown
// tokens, attempts to use the bridge as an open proxy, oversized, bomb and garbage bodies, an intake that
// refuses, fails, hangs or is gone. Runs the collector binary (OUO_COLLECTOR_BIN, default
// collector/dist/ouo-collector) with bridge/failures.yaml, a tap as Datadog, and receives the collector's
// OTLP/JSON itself: no stack needed.
import { spawn } from "node:child_process";
import { mkdirSync, openSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";

const root = new URL("..", import.meta.url).pathname;
const bin = process.env.OUO_COLLECTOR_BIN ?? join(root, "../../collector/dist/ouo-collector");
const work = join(root, ".build/failures");
const [TAP, BRIDGE, STRICT, OTLP, METRICS, PAGE] = [4640, 4641, 4642, 4643, 4644, 4645];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0, passed = 0;
const check = (name, ok, detail = "") => {
  ok ? passed++ : failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

// --- the stack ------------------------------------------------------------------------
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const records = []; // {name, attributes} of every record and span the collector exports
const otlp = createServer((req, res) => {
  const chunks = [];
  req.on("data", (d) => chunks.push(d)).on("end", () => {
    const body = JSON.parse(Buffer.concat(chunks));
    const add = (name, resource, x) => records.push({ name, ...Object.fromEntries([...resource.attributes, ...(x.attributes ?? [])].map((a) => [a.key, Object.values(a.value ?? {})[0]])) });
    for (const r of body.resourceLogs ?? []) for (const s of r.scopeLogs) for (const l of s.logRecords) add(l.eventName, r.resource, l);
    for (const r of body.resourceSpans ?? []) for (const s of r.scopeSpans) for (const x of s.spans) add("span", r.resource, x);
    res.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
}).listen(OTLP, "127.0.0.1");
const children = [];
process.on("exit", () => children.forEach((c) => c.kill())); // also when a check throws or the output is closed
for (const port of [TAP, BRIDGE, STRICT, PAGE]) if (await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false)) throw new Error(`port ${port} is in use`);
const run = (name, cmd, args, env) => {
  const log = openSync(join(work, `${name}.log`), "w");
  const child = spawn(cmd, args, { stdio: ["ignore", log, log], env: { ...process.env, ...env }, cwd: join(root, "web") });
  children.push(child);
  return child;
};
async function up(url) {
  for (let i = 0; i < 200; i++) {
    if (await fetch(url).then(() => true, () => false)) return;
    await sleep(100);
  }
  throw new Error(`${url} did not come up, see ${work}`);
}
const fault = (f) => fetch(`http://127.0.0.1:${TAP}/__tap/fault`, { method: "POST", body: JSON.stringify(f) });
const startTap = async () => {
  const child = run("tap", join(root, ".build/datadogtap"), ["-listen", `127.0.0.1:${TAP}`, "-dir", join(work, "tap"), "-sink"]);
  await up(`http://127.0.0.1:${TAP}/__tap/fault`);
  return child;
};

// --- requests -------------------------------------------------------------------------
const path = (token) => `/?ddforward=${encodeURIComponent(`/api/v2/rum?ddsource=browser&dd-api-key=${token}`)}`;
const uuid = () => crypto.randomUUID();
const session = uuid(), view = uuid();
/** An action of the app's own: it becomes one record with its name. */
const action = (name, more = {}) => JSON.stringify({
  type: "action", date: Date.now(), service: "shop", source: "browser", session: { id: session, type: "user" }, view: { id: view, url: "http://shop.example/" },
  action: { id: uuid(), type: "custom", target: { name } }, _dd: { format_version: 2 }, ...more,
});
const post = (port, target, body) =>
  fetch(`http://127.0.0.1:${port}${target}`, { method: "POST", body, headers: { "content-type": "text/plain;charset=UTF-8" } })
    .then(async (r) => ({ status: r.status, cors: r.headers.get("access-control-allow-origin"), text: await r.text() }), () => ({ status: 0 }));
const named = (name) => records.filter((r) => r.name === name);
const translated = async (name, want = 1) => {
  for (let i = 0; i < 30 && named(name).length < want; i++) await sleep(100);
  await sleep(want ? 300 : 1000); // and nothing after it
  return named(name).length;
};
const atTap = () => readdirSync(join(work, "tap")).filter((n) => /^\d{6}$/.test(n)).length;
const dropped = async (reason) => {
  const text = await (await fetch(`http://127.0.0.1:${METRICS}/metrics`)).text();
  return text.split("\n").filter((l) => l.startsWith("ouo_datadog_translate_dropped_total{") && l.includes(`reason="${reason}"`)).reduce((n, l) => n + Number(l.split(" ").at(-1)), 0);
};

try {
  let tap = await startTap();
  run("collector", bin, ["--config", join(root, "bridge/failures.yaml")]);
  await up(`http://127.0.0.1:${BRIDGE}/`);

  // A project without an upstream, from the real SDK on another origin.
  run("pages", process.execPath, ["server.mjs"], { PAGE_PORT: String(PAGE) });
  await up(`http://localhost:${PAGE}/`);
  const browser = await chromium.launch();
  for (const [form, query] of [["proxy as a string", ""], ["proxy as a function, compressed", "&direct"]]) {
    records.length = 0;
    const page = await browser.newPage();
    const errors = [], answers = [];
    page.on("console", (m) => m.type() === "error" && !m.location().url.endsWith("/favicon.ico") && errors.push(m.text()));
    page.on("response", (r) => r.url().includes(`:${BRIDGE}/`) && answers.push(r.status()));
    const rum = JSON.stringify(query ? { compressIntakeRequests: true } : {});
    await page.goto(`http://localhost:${PAGE}/product.html?host=${encodeURIComponent(`http://127.0.0.1:${BRIDGE}`)}&rum=${encodeURIComponent(rum)}${query}`);
    await sleep(2000);
    await page.click("#add");
    await sleep(6000); // a replay segment is sent every 5 s
    await page.goto("about:blank"); // sends what is queued
    await sleep(1500);
    await page.close();
    const want = ["session.start", "browser.navigation", "browser.user_action.click", "product_added", "browser.web_vital", "ouo.replay.chunk"];
    const missing = want.filter((w) => !named(w).length);
    check(`upstream none, ${form}: every signal of a browser, replay included`, !missing.length, `${records.length} records${missing.map((w) => `, no ${w}`).join("")}`);
    check(`upstream none, ${form}: every answer is 202 and passes CORS`, answers.length > 0 && answers.every((a) => a === 202) && !errors.length, `${answers.length} answers ${[...new Set(answers)]} ${errors.slice(0, 3).join("; ")}`);
  }
  await browser.close();

  // Tokens nobody knows.
  let before = atTap();
  let r = await post(BRIDGE, path("pubunknown"), action("stranger"));
  check("unknown token with passthrough_upstream: forwarded, not translated", r.status === 202 && atTap() === before + 1 && (await translated("stranger", 0)) === 0, `${r.status}`);
  r = await post(STRICT, path("pubunknown"), action("stranger"));
  const none = await post(STRICT, "/api/v2/rum", action("stranger"));
  check("unknown or missing token without it: 403 the browser can read, not forwarded", r.status === 403 && r.cors === "*" && none.status === 403 && atTap() === before + 1, `${r.status}, ${none.status}`);

  // The bridge only talks to its configured upstream.
  before = atTap();
  const key = "dd-api-key=pubforward";
  const attempts = [`https://evil.example/api/v2/rum?${key}`, `//evil.example/api/v2/rum?${key}`, `@evil.example/api/v2/rum?${key}`, `/api/v2/../../internal?${key}`, `/api/v2/%2e%2e/x?${key}`, `/internal?${key}`, `/api/v2/rum\r\nHost: evil?${key}`]
    .map((t) => `/?ddforward=${encodeURIComponent(t)}`).concat(`/?ddforwardSubdomain=quota&ddforward=${encodeURIComponent(`/api/v2/profiling/quota?${key}`)}`, `/metrics?${key}`);
  const statuses = [];
  for (const a of attempts) statuses.push((await post(BRIDGE, a, action("proxy"))).status);
  check("open proxy attempts: 404, nothing forwarded", statuses.every((s) => s === 404) && atTap() === before, `${attempts.length} targets, ${[...new Set(statuses)]}`);

  // Two projects.
  await post(BRIDGE, path("pubforward"), action("whose"));
  await post(BRIDGE, path("pubsecond"), action("whose"));
  const n = await translated("whose", 2);
  check("two projects: each token's data in its own project", n === 2 && named("whose").map((x) => x["ouo.project.id"]).sort().join() === "forward,second", named("whose").map((x) => x["ouo.project.id"]).join());

  // Bodies over the limits (failures.yaml: 1 MiB on the wire, 4 MiB inflated), and no JSON at all.
  before = atTap();
  r = await post(BRIDGE, path("pubforward"), Buffer.alloc((1 << 20) + 1, 32));
  check("body over max_request_body_size: 413, not forwarded", r.status === 413 && atTap() === before, `${r.status}`);
  const bomb = gzipSync(action("bomb", { pad: "0".repeat(60 << 20) }));
  r = await post(BRIDGE, path("pubforward"), bomb);
  check("gzip bomb: forwarded as sent, not translated", r.status === 202 && atTap() === before + 1 && (await translated("bomb", 0)) === 0 && (await dropped("too_large")) === 1, `${bomb.length} bytes, 60 MiB inflated`);
  r = await post(BRIDGE, path("pubforward"), Buffer.from([1, 2, 3, 255, 254, 10, 123]));
  await sleep(500);
  check("garbage: forwarded as sent, counted malformed", r.status === 202 && atTap() === before + 2 && (await dropped("malformed")) > 0);
  r = await post(BRIDGE, path("pubforward"), action("after_garbage"));
  check("the next event is translated", r.status === 202 && (await translated("after_garbage")) === 1);

  // Datadog refuses, fails, hangs, is gone. The same bytes are sent again, as the SDKs do.
  const paid = action("paid");
  for (const status of [429, 500]) {
    await fault({ status });
    r = await post(BRIDGE, path("pubforward"), paid);
    check(`upstream ${status}: the SDK gets it, nothing is translated`, r.status === status && r.text.includes("configured to fail") && (await translated("paid", 0)) === 0, `${r.status}`);
  }
  await fault({ hang: true });
  const started = Date.now();
  r = await post(BRIDGE, path("pubforward"), paid);
  const took = Date.now() - started;
  check("upstream hangs: 503 the browser can read after upstream_timeout, not translated", r.status === 503 && r.cors === "*" && took > 900 && took < 5000 && (await translated("paid", 0)) === 0, `${r.status} after ${took} ms`);
  await new Promise((done) => (tap.once("exit", done), tap.kill()));
  r = await post(BRIDGE, path("pubforward"), paid);
  check("upstream down: 503, not translated", r.status === 503 && r.cors === "*" && (await translated("paid", 0)) === 0, `${r.status}`);
  tap = await startTap();
  const both = [await post(BRIDGE, path("pubforward"), paid), await post(BRIDGE, path("pubforward"), paid)];
  check("upstream back, sent twice: both forwarded, translated once", both.every((x) => x.status === 202) && (await translated("paid")) === 1 && (await dropped("duplicate")) === 1, both.map((x) => x.status).join());
} finally {
  otlp.close();
}
console.log(`${passed}/${passed + failed} checks passed`);
process.exit(failed ? 1 : 0);
