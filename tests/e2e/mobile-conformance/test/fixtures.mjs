// A run in which every check passes, in the shape checks.mjs takes. Tests break a copy of it.
import { sessionsOf } from "../checks.mjs";

export const RUN = "t1";
export const TOKEN = "pt_dev_demo_0000000000000000";
const T0 = Date.now() - 600_000;
const id = (n) => String(n).padStart(2, "0").repeat(16);
export const S = { journey: id(1), rotate1: id(2), rotate2: id(3), crash: id(4), crash2: id(5), early: id(6), early2: id(7), hang: id(8), kill: id(9), kill2: id(10), offline: id(11), offline2: id(12), reject: id(13) };
/** Starts with a zero: Tempo drops it. */
export const TRACE = "0a".repeat(16);
const steps = (...list) => JSON.stringify(list.map(([name, body], i) => ({ ts: T0 + i, name, body })));

export function goodRun(platform = "android") {
  const app = `conformance-${platform}-${RUN}`;
  const resource = {
    service_name: app, deployment_environment_name: "conformance", ouo_platform: "mobile", ouo_project_id: "demo",
    os_name: "Android", os_version: "16", device_model_identifier: "sdk_gphone64", device_manufacturer: "Google", ouo_sdk_name: "test-sdk", ouo_sdk_version: "0.0.1",
  };
  const records = [];
  const rec = (scenario, session, at, name, attrs = {}, body = name) => {
    const labels = { ...resource, service_version: scenario, session_id: session, event_name: name, severity_text: /^(exception|http\.request\.failed)$/.test(name) ? "ERROR" : "INFO", user_id: "golden-user" };
    for (const [k, v] of Object.entries(attrs)) labels[k.replaceAll(".", "_")] = String(v);
    records.push({ time: T0 + at, name, body, labels });
  };
  const start = (scenario, session, at, attrs) => rec(scenario, session, at, "session.start", { "ouo.session.started_at": T0 + at, ...attrs });
  const end = (scenario, session, at, reason, started) => rec(scenario, session, at, "session.end", { "ouo.session.end_reason": reason, "ouo.session.started_at": T0 + started });
  const exception = (scenario, session, at, kind, fatal, attrs) =>
    rec(scenario, session, at, "exception", { "exception.type": "Golden", "exception.message": "boom", "exception.stacktrace": "Golden: boom\n  at main", "ouo.exception.kind": kind, "ouo.exception.fatal": fatal, "ouo.exception.handled": kind === "captured", "ouo.last_events": steps(["navigation", "/Home"]), ...attrs });

  // journey
  const j = "journey";
  start(j, S.journey, 0);
  rec(j, S.journey, 300, "ouo.app.start", { "ouo.app.start.type": "cold", "ouo.app.start.duration_ms": 812.5 }, "");
  for (const [i, name] of ["Home", "Products", "Cart"].entries()) {
    rec(j, S.journey, 200 + i * 3000, "navigation", { "url.path": `/${name}`, "ouo.navigation.kind": "screen" });
    rec(j, S.journey, 301 + i * 3000, "ouo.screen.display", { "app.screen.name": name, "ouo.screen.ttid_ms": 90 + i, ...(i ? {} : { "ouo.screen.ttfd_ms": 400 }) }, "");
  }
  rec(j, S.journey, 3100, "app.jank", { "ouo.frames.total": 120, "ouo.frames.slow": 3, "ouo.frames.frozen": 0, "app.jank.frame_count": 3, "app.jank.period": 3 }, "");
  const tap = (at, target, gesture, on) => rec(j, S.journey, at, "ui.tap", { "ouo.ui.target": target, "ouo.ui.gesture": gesture, "ouo.ui.view_type": "button", "app.screen.name": on });
  tap(3000, "open-products", "tap", "Home");
  tap(5000, "product-1", "long_press", "Products");
  tap(8000, "cart-items", "swipe", "Cart");
  tap(9000, "finish", "tap", "Cart");
  exception(j, S.journey, 9100, "captured", false, { "exception.message": "golden handled error", "app.screen.name": "Cart" });
  rec(j, S.journey, 9110, "log", { trace_id: TRACE }, "golden log line");
  const url = "http://localhost:18328/api";
  rec(j, S.journey, 9200, "http.request", { "url.full": `${url}/cart`, "http.request.method": "GET", "http.response.status_code": 200 });
  rec(j, S.journey, 9300, "http.request.failed", { "url.full": `${url}/status/500?golden=REDACTED`, "http.request.method": "GET", "http.response.status_code": 500 });
  rec(j, S.journey, 9400, "feedback", {
    "ouo.feedback.message": "golden feedback", "ouo.feedback.contact": "qa@example.invalid", "ouo.feedback.id": "f".repeat(32), "ouo.feedback.screenshot": true,
    "ouo.last_events": steps(["navigation", "/Cart"], ["ui.tap", "Tap finish (button) on Cart"], ["exception", "Golden: golden handled error"], ["log", "golden log line"], ["http.request", `GET ${url}/cart 200`], ["http.request.failed", `GET ${url}/status/500?golden=REDACTED 500`]),
  }, "golden feedback");
  // Its end comes with the next scenario's launch: still a journey session.
  end("rotate", S.journey, 9500, "terminated", 0);

  start("rotate", S.rotate1, 20_000);
  end("rotate", S.rotate1, 85_000, "background", 20_000);
  start("rotate", S.rotate2, 90_000, { "session.previous_id": S.rotate1 });

  start("crash", S.crash, 100_000);
  exception("crash", S.crash, 103_000, "native", true, { "app.screen.name": "Home" });
  end("crash", S.crash, 103_000, "crash", 100_000);
  start("crash", S.crash2, 108_000);

  end("early-crash", S.early, 110_200, "crash", 110_000);
  exception("early-crash", S.early, 110_200, "native", true, {});
  start("early-crash", S.early2, 115_000);

  start("hang", S.hang, 120_000);
  exception("hang", S.hang, 125_000, "hang", false, { "ouo.hang.duration_ms": 3012, "app.screen.name": "Cart" });

  start("kill", S.kill, 130_000);
  exception("kill", S.kill, 135_000, "termination", true, { "ouo.termination.cause": "memory" });
  end("kill", S.kill, 135_000, "crash", 130_000);
  start("kill", S.kill2, 140_000);

  start("offline", S.offline, 150_000);
  rec("offline", S.offline, 153_000, "offline-step");
  start("offline", S.offline2, 160_000);

  start("reject", S.reject, 170_000);
  rec("reject", S.reject, 178_000, "reject-step");

  // One replay chunk per recorded session, and its reference record in Loki.
  const replays = {};
  const replay = (scenario, session, n, from, to, reason, frames) => {
    const [replayId, streamId] = [id(50 + n), id(70 + n)];
    const span = { start_time: T0 + from, end_time: T0 + to };
    const chunk = { sequence: 0, segment_index: 0, keyframe: true, ...span, format: "ouo-frames/3", encoding: "gzip", attributes: { "ouo.replay.masked": true, "ouo.replay.mode": "session" } };
    const stream = { stream_id: streamId, state: "complete", ...span, end: { end_reason: reason }, missing: [], chunks: [chunk] };
    replays[session] = [{ session_id: session, replay_id: replayId, project: "demo", state: "complete", ...span, chunk_count: 1, streams: [stream], formats: ["ouo-frames/3"], problems: [], frames: frames.map(([t, type, why]) => ({ t: T0 + t, type, reason: why })) }];
    rec(scenario, session, from, "ouo.replay.chunk", { "ouo.replay.id": replayId }, "");
    delete records.at(-1).labels.user_id;
  };
  replay("journey", S.journey, 1, 400, 11_000, "session_end", [[400, "frame", "timer"], [9000, "patch", "timer"], [10_000, "patch", platform === "flutter" ? "timer" : "feedback"]]);
  replay("rotate", S.rotate1, 2, 20_400, 24_000, "session_end", [[20_400, "frame", "timer"]]);
  replay("rotate", S.rotate2, 3, 90_400, 93_000, "session_end", [[90_400, "frame", "resume"]]);
  replay("crash", S.crash, 4, 100_400, 102_500, "crash", [[100_400, "frame", "timer"]]);

  const own = { "session.id": S.journey, "ouo.platform": "mobile", "service.version": "journey" };
  const traceId = TRACE.slice(1); // as normId writes it
  const spans = [
    { service: app, name: "golden.checkout", kind: "other", traceId, spanId: "1".repeat(16), parentSpanId: "", attrs: own },
    { service: app, name: "HTTP GET", kind: "client", traceId, spanId: "2".repeat(16), parentSpanId: "1".repeat(16), attrs: { ...own, "http.request.method": "GET", "url.full": `${url}/cart` } },
    { service: `conformance-backend-${RUN}`, name: "GET /api/cart", kind: "server", traceId, spanId: "3".repeat(16), parentSpanId: "2".repeat(16), attrs: { "url.path": "/api/cart" } },
  ];

  const request = (hash, status, extra = {}) => ({ mode: "pass", path: "/v1/logs", encoding: "gzip", hash, status, replay: false, ...extra });
  const proxyLog = [
    request("a1", 200),
    request("a2", 200, { encoding: null, replay: true }),
    request("b1", 0, { mode: "offline" }),
    request("b1", 200),
    request("c1", 500, { mode: "c11.3", injected: true }),
    request("c2", 503, { mode: "c11.3", injected: true }),
    request("c2", 200, { mode: "c11.3" }),
    request("c3", 200, { mode: "c11.3" }),
  ];
  const observed = { crash_at: { crash: T0 + 103_050, "early-crash": T0 + 110_210 }, masking: { text: true, inputs: true, images: true, web_views: true } };
  return { platform, run: RUN, records, spans, reader: readerOf(records, replays), proxyLog, observed, secrets: [TOKEN] };
}

/** What reader/ answers for these records (check.test.mjs runs the real one). */
function readerOf(records, replays) {
  const health = {}, sessions = {};
  for (const s of sessionsOf(records)) {
    const bucket = (health[s.scenario] ??= { total: 0, healthy: 0, errored: 0, crashed: 0 });
    bucket.total++;
    bucket[s.status]++;
    const vitals = s.records.filter((r) => /^(ouo\.app\.start|ouo\.screen\.display|app\.jank)$/.test(r.name));
    const num = (r, k) => (r.labels[k] === undefined ? undefined : Number(r.labels[k]));
    const summary = {};
    for (const r of vitals) {
      if (r.name === "ouo.app.start") summary.app_start = { type: r.labels.ouo_app_start_type, duration_ms: num(r, "ouo_app_start_duration_ms") };
      if (r.name === "app.jank") summary.frames = { total: num(r, "ouo_frames_total") };
    }
    sessions[s.id] = {
      events: s.records.filter((r) => r.name !== "ouo.replay.chunk").map((r) => r.name),
      truncated: false,
      trace_ids: s.scenario === "journey" ? [TRACE] : [],
      replays: replays[s.id] ?? [],
      vitals: { summary, vitals: vitals.map((r) => ({ name: r.name, screen: r.labels.app_screen_name, values: { ttid_ms: num(r, "ouo_screen_ttid_ms"), ttfd_ms: num(r, "ouo_screen_ttfd_ms") } })) },
    };
  }
  return { health, funnel: [1, 1, 1], sessions };
}
