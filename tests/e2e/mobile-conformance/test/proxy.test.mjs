import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createProxy } from "../proxy.mjs";

const SECRET = "Basic c2VjcmV0OnRva2Vu";

/** A collector that keeps what it gets, and the proxy before it. */
async function setup(t) {
  const got = [], log = [];
  const collector = http.createServer(async (req, res) => {
    const parts = [];
    for await (const p of req) parts.push(p);
    got.push({ path: req.url, headers: req.headers, body: Buffer.concat(parts) });
    res.writeHead(req.url.startsWith("/v1/busy") ? 429 : 200, { "content-type": "application/json", "retry-after": "7" }).end("{}");
  });
  const listen = async (s) => {
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    return `http://127.0.0.1:${s.address().port}`;
  };
  const proxy = createProxy({ target: await listen(collector), run: "t1", auth: SECRET, log: (e) => log.push(e), slowMs: 80 });
  const url = await listen(proxy);
  t.after(() => {
    for (const s of [proxy, collector]) {
      s.closeAllConnections();
      s.close();
    }
  });
  const post = (body, { path = "/v1/logs", level = 6 } = {}) =>
    fetch(url + path, { method: "POST", body: gzipSync(body, { level }), headers: { "content-type": "application/json", "content-encoding": "gzip", authorization: SECRET } });
  const mode = (m) => fetch(`${url}/__control/${m}`, { method: "POST" });
  return { url, got, log, post, mode };
}

test("pass: the same bytes and headers reach the collector, the answer comes back", async (t) => {
  const { got, log, post } = await setup(t);
  const res = await post("hello", { path: "/v1/busy?key=abc" });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "7");
  assert.deepEqual(got[0].body, gzipSync("hello"));
  assert.equal(got[0].headers.authorization, SECRET);
  assert.equal(got[0].path, "/v1/busy?key=abc");
  const { time, hash, ...rest } = log[0];
  assert.ok(time > 0 && /^[0-9a-f]{16}$/.test(hash));
  assert.deepEqual(rest, { mode: "pass", method: "POST", path: "/v1/busy", type: "application/json", encoding: "gzip", bytes: gzipSync("hello").length, replay: false, authorization: true, status: 429 });
});

test("the log holds no credential and no query", async (t) => {
  const { url, log, post, mode } = await setup(t);
  await post("a");
  await fetch(`${url}/api/status/404?golden=secret`, { headers: { authorization: SECRET } });
  await mode("c11.3");
  await post("b");
  while (log.length < 3) await new Promise((r) => setTimeout(r, 5));
  assert.doesNotMatch(JSON.stringify(log), /c2VjcmV0|secret/);
});

test("a retry has the hash of the first send, whatever its gzip bytes", async (t) => {
  const { log, post } = await setup(t);
  const body = Array.from({ length: 2000 }, (_, i) => `line ${i * 7}`).join();
  await post(body, { level: 1 });
  await post(body, { level: 9 });
  await post("other");
  assert.notEqual(log[0].bytes, log[1].bytes);
  assert.equal(log[0].hash, log[1].hash);
  assert.notEqual(log[0].hash, log[2].hash);
});

test("c11.3: the first request 500 always, the second 503 once, replay and the rest pass", async (t) => {
  const { got, log, post, mode } = await setup(t);
  await mode("c11.3");
  const answers = [];
  for (const body of ["ouo.replay.chunk", "one", "one", "two", "two", "three", "one"]) answers.push((await post(body)).status);
  assert.deepEqual(answers, [200, 500, 500, 503, 200, 200, 500]);
  assert.equal(got.length, 3);
  assert.deepEqual(log.map((e) => [e.status, e.injected === true, e.replay]), [[200, false, true], [500, true, false], [500, true, false], [503, true, false], [200, false, false], [200, false, false], [500, true, false]]);
});

test("offline: the connection is destroyed and logged with status 0, the backend is down too", async (t) => {
  const { url, got, log, post, mode } = await setup(t);
  await mode("offline");
  await assert.rejects(post("a"));
  await assert.rejects(fetch(`${url}/api/cart`));
  assert.equal(got.length, 0);
  assert.ok(log.length >= 2 && log.every((e) => e.mode === "offline" && e.status === 0));
  await mode("pass");
  assert.equal((await post("a")).status, 200);
  assert.equal(log.at(-1).hash, log[0].hash);
});

test("slow delays, hold waits for the next mode", async (t) => {
  const { got, post, mode } = await setup(t);
  await mode("slow");
  const start = performance.now();
  await post("a");
  assert.ok(performance.now() - start >= 75);
  await mode("hold");
  const held = post("b");
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(got.length, 1);
  await mode("pass");
  assert.equal((await held).status, 200);
  assert.equal(got.length, 2);
});

test("control: the mode is readable, an unknown one is refused", async (t) => {
  const { url, mode } = await setup(t);
  assert.equal((await mode("nope")).status, 400);
  await mode("slow");
  assert.deepEqual(await (await fetch(`${url}/__control`)).json(), { mode: "slow" });
});

test("the demo backend's server span is a child of the caller's, with the session when baggage has it", async (t) => {
  const { url, got } = await setup(t);
  const [trace, span, session] = ["ab".repeat(16), "cd".repeat(8), "ef".repeat(16)];
  const traceparent = `00-${trace}-${span}-01`;
  const arrived = async (n) => {
    while (got.length < n) await new Promise((r) => setTimeout(r, 5));
  };
  assert.equal((await fetch(`${url}/api/cart`, { headers: { traceparent } })).status, 200);
  await arrived(1);
  assert.equal((await fetch(`${url}/api/status/500`, { headers: { traceparent, baggage: `a=b,session.id=${session};p=1` } })).status, 500);
  await arrived(2);
  const sent = got.map((g) => JSON.parse(g.body).resourceSpans[0]);
  const attr = (list, key) => list.find((a) => a.key === key)?.value;
  const [first, second] = sent.map((r) => r.scopeSpans[0].spans[0]);
  assert.equal(attr(sent[0].resource.attributes, "service.name").stringValue, "conformance-backend-t1");
  assert.deepEqual([first.traceId, first.parentSpanId, first.kind], [trace, span, 2]);
  assert.equal(attr(first.attributes, "session.id"), undefined);
  assert.equal(attr(second.attributes, "session.id").stringValue, session);
  assert.equal(attr(second.attributes, "http.response.status_code").intValue, "500");
  assert.equal(got[0].headers.authorization, SECRET);
});

test("an app that dies before its answer: the request arrived, and the proxy goes on", async (t) => {
  const { url, got, log, post, mode } = await setup(t);
  await mode("slow");
  const req = http.request(`${url}/v1/logs`, { method: "POST" });
  req.on("error", () => {});
  req.end("last words");
  setTimeout(() => req.destroy(), 30);
  while (log.length < 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal(got.length, 1);
  assert.equal(log[0].status, 200);
  assert.equal((await post("next")).status, 200);
});
