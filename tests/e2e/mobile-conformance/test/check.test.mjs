// check.mjs and the Go reader end to end, against stubs of the stores' HTTP APIs that serve the
// good run of fixtures.mjs. The stubs answer in the stores' shapes; they are not the stores.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { goodRun, RUN, S, TRACE } from "./fixtures.mjs";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
const OPS = { "=": (a, b) => a === b, "!=": (a, b) => a !== b, "=~": (a, b) => new RegExp(`^(?:${b})$`).test(a), "!~": (a, b) => !new RegExp(`^(?:${b})$`).test(a) };

/** The LogQL that check.mjs and ouo-go send: matchers and `| label="value"` filters. */
function lokiQuery(records, q) {
  const [query, orUrl] = q.get("query").split(" or url_full"); // the funnel's alternative, for the web SDK
  assert.ok(orUrl === undefined || query.includes("url_path"));
  const matchers = [...query.matchAll(/(\w+)(=~|!~|!=|=)("(?:[^"\\]|\\.)*")/g)].map(([, k, op, v]) => [k, op, JSON.parse(v)]);
  const [from, to] = ["start", "end"].map((k) => Number(BigInt(q.get(k)) / 1_000_000n));
  const hits = records.filter((r) => r.time >= from && r.time <= to && matchers.every(([k, op, v]) => OPS[op](r.labels[k] ?? "", v)));
  return { status: "success", data: { resultType: "streams", result: hits.map((r) => ({ stream: r.labels, values: [[`${r.time}000000`, r.body]] })) } };
}

const b64 = (hex) => Buffer.from(hex, "hex").toString("base64");
const otlpTrace = (spans) => ({
  batches: spans.map((s) => ({
    resource: { attributes: [{ key: "service.name", value: { stringValue: s.service } }] },
    scopeSpans: [{ spans: [{ traceId: b64(TRACE), spanId: b64(s.spanId), ...(s.parentSpanId ? { parentSpanId: b64(s.parentSpanId) } : {}), name: s.name, kind: { client: "SPAN_KIND_CLIENT", server: "SPAN_KIND_SERVER" }[s.kind] ?? "SPAN_KIND_INTERNAL", attributes: Object.entries(s.attrs).map(([key, v]) => ({ key, value: { stringValue: v } })) }] }],
  })),
});

function stores(d) {
  const replays = Object.values(d.reader.sessions).flatMap((s) => s.replays);
  return http.createServer((req, res) => {
    const u = new URL(req.url, "http://stub");
    const json = (v) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
    const muninn = /^\/api\/v1\/projects\/demo\/sessions\/(\w+)\/replays(?:\/(\w+))?(\/streams\/\w+\/chunks\/0)?$/.exec(u.pathname);
    if (u.pathname === "/loki/api/v1/query_range") return json(lokiQuery(d.records, u.searchParams));
    if (u.pathname === "/api/search") {
      const q = u.searchParams.get("q");
      const hit = d.spans.some((s) => q.includes(`span.session.id = "${s.attrs["session.id"]}"`) || q.includes(`resource.service.name = "${s.service}"`));
      return json({ traces: hit ? [{ traceID: TRACE.slice(1), rootTraceName: "golden.checkout" }] : [] });
    }
    if (u.pathname === `/api/traces/${TRACE.slice(1)}`) return json(otlpTrace(d.spans));
    if (muninn) {
      const [, session, id, chunk] = muninn;
      const own = replays.filter((r) => r.session_id === session);
      if (!id) return json({ session_id: session, replays: own });
      const { formats, problems, frames, ...manifest } = own.find((r) => r.replay_id === id);
      if (!chunk) return json(manifest);
      const lines = frames.map((f) => JSON.stringify(f.type === "frame" ? { ...f, jpeg: JPEG } : { ...f, patches: [{ x: 0, y: 0, w: 1, h: 1, jpeg: JPEG }] }));
      return res.writeHead(200, { "content-encoding": "gzip", "x-ouo-replay-format": "ouo-frames/3" }).end(gzipSync(lines.join("\n") + "\n"));
    }
    res.writeHead(404).end(`no stub for ${u.pathname}`);
  });
}

async function runCheck(t, d, ...args) {
  const server = stores(d).listen(0, "127.0.0.1");
  await once(server, "listening");
  const dir = mkdtempSync(path.join(tmpdir(), "conformance-"));
  t.after(() => {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true });
  });
  const file = (name, text) => (writeFileSync(path.join(dir, name), text), path.join(dir, name));
  const url = `http://127.0.0.1:${server.address().port}`;
  const out = path.join(dir, "result.json");
  const child = spawn(process.execPath, [
    path.join(import.meta.dirname, "../check.mjs"), "--platform", d.platform, "--run", RUN, "--out", out,
    "--observed", file("observed.json", JSON.stringify(d.observed)), "--proxy-log", file("requests.jsonl", d.proxyLog.map((e) => JSON.stringify(e)).join("\n")), ...args,
  ], { env: { ...process.env, OUO_LOKI_URL: url, OUO_TEMPO_URL: url, OUO_MUNINN_URL: url } });
  let text = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (c) => (text += c));
  const [code] = await once(child, "close");
  return { code, text, result: () => JSON.parse(readFileSync(out, "utf8")) };
}

test("a good run: every check passes with what ouo-go read, exit 0", async (t) => {
  const { code, text, result } = await runCheck(t, goodRun());
  assert.equal(code, 0, text);
  assert.match(text, /21 pass, 0 fail, 0 not run/);
  assert.match(text, /maturity \(android\): C1 L2, C2 L2, .*C11 L2/);
  assert.equal(result().sessions.find((s) => s.id === S.crash).status, "crashed");
});

test("a broken run: FAIL with the reason, exit 1", async (t) => {
  const d = goodRun();
  d.records.find((r) => r.name === "session.end" && r.labels.session_id === S.crash).labels.ouo_session_end_reason = "terminated";
  const { code, text } = await runCheck(t, d, "--only", "C2.2,C1.1", "--wait", "0");
  assert.equal(code, 1, text);
  assert.match(text, /FAIL +C2\.2 +session.end reason is "terminated"/);
  assert.match(text, /PASS +C1\.1/);
});
