// The proxy between a golden app and an env's collector: forwards OTLP byte for byte, logs one
// JSON line per request, injects faults, and serves the demo backend of C5.1. Node 24, no
// dependencies.
//
//   eval "$(deploy/envs/ouo-env env <env>)"
//   node tests/e2e/mobile-conformance/proxy.mjs --run <id> --log requests.jsonl [--port 18328] [--host 127.0.0.1]
//
//   POST /__control/<mode>   pass | offline | c11.3 | slow | hold
//   GET  /__control          the current mode
//   ANY  /api/...            200, and a server span in the caller's trace
//   ANY  /api/status/<code>  the same with that status
//   everything else          the collector (OUO_OTLP_URL)
//
// Credentials pass through to the collector. The log only says whether there was one.
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { pipeline } from "node:stream";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";

export const MODES = ["pass", "offline", "c11.3", "slow", "hold"];
const OTLP_PATH = /\/v1\/(logs|traces)$/;

/** The body as the SDK built it: a retry may gzip the same request again to other bytes. */
function plain(body, encoding) {
  if (encoding !== "gzip") return body;
  try {
    return gunzipSync(body);
  } catch {
    return body;
  }
}

/**
 * The proxy as an http.Server. `target`: the collector's OTLP/HTTP base URL. `auth`: the
 * Authorization header of the demo backend's own spans. `log(entry)` gets every request.
 */
export function createProxy({ target, run, auth, log, slowMs = 3000 }) {
  let mode = "pass";
  let waiting = [];
  // c11.3: the request answered 500 every time, and the one answered 503 once.
  let poison, flaky;

  function setMode(next) {
    mode = next;
    poison = flaky = undefined;
    const held = waiting;
    waiting = [];
    for (const release of held) release();
  }

  /** The status c11.3 injects for this request, if any. Replay has its own queue and is left alone. */
  function fault(hash) {
    if (!poison) poison = hash;
    if (hash === poison) return 500;
    if (!flaky) {
      flaky = hash;
      return 503;
    }
    return undefined;
  }

  function send(url, method, headers, body) {
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      const req = (u.protocol === "https:" ? https : http).request(u, { method, headers }, resolve);
      req.on("error", reject);
      req.end(body);
    });
  }

  async function forward(req, res, body) {
    const { host, connection, "transfer-encoding": _, ...headers } = req.headers;
    let up;
    try {
      up = await send(target.replace(/\/$/, "") + req.url, req.method, { ...headers, "content-length": body.length }, body);
    } catch {
      res.writeHead(502).end();
      return 502;
    }
    if (res.destroyed) up.resume(); // the app died meanwhile (a crash scenario): its request arrived all the same
    else {
      const { connection: _c, "keep-alive": _k, "transfer-encoding": _t, ...back } = up.headers;
      res.writeHead(up.statusCode, back);
      pipeline(up, res, () => {}); // a side that goes away ends both
    }
    return up.statusCode;
  }

  /** The demo backend: answers, and sends its server span as a child of the caller's. */
  async function backend(req, res, path, start) {
    const status = Number(/^\/api\/status\/([2-5]\d\d)$/.exec(path)?.[1] ?? 200);
    const parent = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/.exec(req.headers.traceparent ?? "");
    const session = /(?:^|,)\s*session\.id=([\w-]+)/.exec(req.headers.baggage ?? "")?.[1];
    const attributes = { "http.request.method": req.method, "url.path": path, "http.response.status_code": status, ...(session ? { "session.id": session } : {}) };
    const attr = ([key, v]) => ({ key, value: typeof v === "number" ? { intValue: String(v) } : { stringValue: v } });
    const span = {
      traceId: parent?.[1] ?? randomBytes(16).toString("hex"),
      spanId: randomBytes(8).toString("hex"),
      ...(parent ? { parentSpanId: parent[2] } : {}),
      name: `${req.method} ${path}`,
      kind: 2,
      startTimeUnixNano: `${start}000000`,
      endTimeUnixNano: `${Date.now()}000000`,
      attributes: Object.entries(attributes).map(attr),
      status: status >= 500 ? { code: 2 } : {},
    };
    const resource = { attributes: Object.entries({ "service.name": `conformance-backend-${run}` }).map(attr) };
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ status }));
    const payload = JSON.stringify({ resourceSpans: [{ resource, scopeSpans: [{ scope: { name: "conformance-backend" }, spans: [span] }] }] });
    try {
      const up = await send(`${target.replace(/\/$/, "")}/v1/traces`, "POST", { "content-type": "application/json", authorization: auth }, payload);
      up.resume();
      if (up.statusCode >= 300) console.error(`the demo backend's span was answered ${up.statusCode}`);
    } catch (err) {
      console.error(`the demo backend's span was not sent: ${err.code ?? err.message}`);
    }
    return status;
  }

  return http.createServer(async (req, res) => {
    const path = req.url.split("?")[0]; // the log never holds a query
    if (path.startsWith("/__control")) {
      const next = path.slice("/__control/".length);
      if (req.method === "POST" && MODES.includes(next)) setMode(next);
      else if (req.method !== "GET" || next) return res.writeHead(400).end(`modes: ${MODES.join(", ")}\n`);
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ mode }));
    }

    const start = Date.now();
    const parts = [];
    try {
      for await (const part of req) parts.push(part);
    } catch {
      return; // the app went away while sending
    }
    const body = Buffer.concat(parts);
    const encoding = req.headers["content-encoding"] ?? null;
    const raw = plain(body, encoding);
    const otlp = OTLP_PATH.test(path);
    const entry = {
      time: start,
      mode,
      method: req.method,
      path,
      type: req.headers["content-type"] ?? null,
      encoding,
      bytes: body.length,
      hash: body.length ? createHash("sha256").update(raw).digest("hex").slice(0, 16) : null,
      replay: otlp && (raw.includes("ouo.replay.chunk") || raw.includes("ouo.replay.ended")),
      authorization: req.headers.authorization !== undefined,
      status: 0,
    };

    if (otlp && mode === "slow") await new Promise((r) => setTimeout(r, slowMs));
    while (otlp && mode === "hold") await new Promise((r) => waiting.push(r));
    // Offline counts when the answer is due: a held request can be released into it.
    if (mode === "offline") {
      req.socket.destroy();
      return log({ ...entry, mode });
    }
    const injected = otlp && mode === "c11.3" && !entry.replay ? fault(entry.hash) : undefined;
    if (injected) {
      res.writeHead(injected, { "content-type": "application/json" }).end(JSON.stringify({ message: "injected by the conformance proxy" }));
      return log({ ...entry, status: injected, injected: true });
    }
    const status = path.startsWith("/api/") ? await backend(req, res, path, start) : await forward(req, res, body);
    log({ ...entry, status });
  });
}

if (import.meta.main) {
  const { values: a } = parseArgs({ options: { port: { type: "string", default: "18328" }, host: { type: "string", default: "127.0.0.1" }, run: { type: "string" }, log: { type: "string" }, target: { type: "string", default: process.env.OUO_OTLP_URL } } });
  if (!a.run || !a.log || !a.target) {
    console.error('usage: proxy.mjs --run <id> --log <file> [--port 18328] [--host 127.0.0.1] [--target <url>]   (after eval "$(deploy/envs/ouo-env env <env>)")');
    process.exit(2);
  }
  const project = process.env.OUO_PROJECT_ID ?? "demo";
  const token = process.env.OUO_PROJECT_TOKEN ?? "pt_dev_demo_0000000000000000";
  writeFileSync(a.log, "");
  createProxy({
    target: a.target,
    run: a.run,
    auth: "Basic " + Buffer.from(`${project}:${token}`).toString("base64"),
    log: (entry) => appendFileSync(a.log, JSON.stringify(entry) + "\n"),
  }).listen(Number(a.port), a.host, () => console.log(`proxy on http://${a.host}:${a.port} -> ${a.target}`));
}
