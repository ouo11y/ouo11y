import assert from "node:assert/strict";
import test from "node:test";
import { CHECKS, judge, maturity, openQuery } from "../checks.mjs";
import { goodRun, S, TOKEN } from "./fixtures.mjs";

const find = (d, session, name, nth = 0) => d.records.filter((r) => r.labels.session_id === session && r.name === name)[nth];
const set = (session, name, key, value, nth) => (d) => {
  const { labels } = find(d, session, name, nth);
  if (value === undefined) delete labels[key];
  else labels[key] = value;
};
const move = (session, name, ms) => (d) => void (find(d, session, name).time += ms);
const drop = (session, name, nth) => (d) => void d.records.splice(d.records.indexOf(find(d, session, name, nth)), 1);
const twice = (session, name) => (d) => void d.records.push(structuredClone(find(d, session, name)));
const without = (...ids) => (d) => void (d.records = d.records.filter((r) => !ids.includes(r.labels.session_id)));
const vitals = (d) => d.reader.sessions[S.journey].vitals;
const display = (d, screen) => vitals(d).vitals.find((v) => v.name === "ouo.screen.display" && v.screen === screen);
const replay = (d, s) => d.reader.sessions[s].replays[0];
const events = (...list) => JSON.stringify(list.map(([name, body]) => ({ ts: 1, name, body })));

// The ways a check must fail: [check, what is broken, the reason it gives, how to break it].
const BROKEN = [
  ["C1.1", "ended for another reason", /want "background"/, set(S.rotate1, "session.end", "ouo_session_end_reason", "terminated")],
  ["C1.1", "no previous id", /session.previous_id/, set(S.rotate2, "session.start", "session_previous_id", undefined)],
  ["C1.1", "no rotation", /1 session\(s\), want 2/, without(S.rotate2)],
  ["C1.1", "the scenario never arrived", /no session with service.version "rotate"/, without(S.rotate1, S.rotate2)],
  ["C2.1", "not handled", /handled is not true/, set(S.journey, "exception", "ouo_exception_handled", "false")],
  ["C2.1", "fatal", /fatal is not false/, set(S.journey, "exception", "ouo_exception_fatal", "true")],
  ["C2.1", "no stack", /stacktrace/, set(S.journey, "exception", "exception_stacktrace", undefined)],
  ["C2.1", "wrong screen", /want "Cart"/, set(S.journey, "exception", "app_screen_name", "Home")],
  ["C2.1", "no last events", /0 entries/, set(S.journey, "exception", "ouo_last_events", undefined)],
  ["C2.1", "21 last events", /21 entries/, set(S.journey, "exception", "ouo_last_events", events(...Array(21).fill(["log", ""])))],
  ["C2.1", "reported twice", /2 exceptions/, twice(S.journey, "exception")],
  ["C2.1", "ouo-go disagrees", /ouo-go counts 0 errored/, (d) => void (d.reader.health.journey.errored = 0)],
  ["C2.2", "ended 2 s after the crash", /within 1000 ms/, move(S.crash, "session.end", 2000)],
  ["C2.2", "ended as terminated", /want "crash"/, set(S.crash, "session.end", "ouo_session_end_reason", "terminated")],
  ["C2.2", "session.start lost", /0 session.start/, drop(S.crash, "session.start")],
  ["C2.2", "not a native exception", /0 native/, set(S.crash, "exception", "ouo_exception_kind", "uncaught")],
  ["C2.2", "not fatal", /not fatal/, set(S.crash, "exception", "ouo_exception_fatal", "false")],
  ["C2.2", "no screen", /want "Home"/, set(S.crash, "exception", "app_screen_name", undefined)],
  ["C2.2", "never relaunched", /want at least 2/, without(S.crash2)],
  ["C2.3", "started at the crash", /started 0 ms before the crash/, (d) => set(S.early, "session.end", "ouo_session_started_at", String(d.observed.crash_at["early-crash"]))(d)],
  ["C2.3", "no start", /started_at/, set(S.early, "session.end", "ouo_session_started_at", undefined)],
  ["C2.3", "ended late", /within 1000 ms/, move(S.early, "session.end", 3000)],
  ["C3.1", "two records for one hang", /2 hang/, twice(S.hang, "exception")],
  ["C3.1", "too short", /at least 2000/, set(S.hang, "exception", "ouo_hang_duration_ms", "1400")],
  ["C3.1", "fatal", /fatal/, set(S.hang, "exception", "ouo_exception_fatal", "true")],
  ["C3.1", "wrong screen", /want "Cart"/, set(S.hang, "exception", "app_screen_name", "Home")],
  ["C3.2", "no cause", /cause is/, set(S.kill, "exception", "ouo_termination_cause", undefined)],
  ["C3.2", "no termination", /0 termination/, drop(S.kill, "exception")],
  ["C3.2", "not ended by a crash", /want "crash"/, set(S.kill, "session.end", "ouo_session_end_reason", "terminated")],
  ["C4.1", "warm", /want "cold"/, (d) => void (vitals(d).summary.app_start.type = "warm")],
  ["C4.1", "a screen twice", /screens with/, (d) => void vitals(d).vitals.push(display(d, "Cart"))],
  ["C4.1", "no TTID", /Products has no TTID/, (d) => void delete display(d, "Products").values.ttid_ms],
  ["C4.1", "no frames", /frame counts/, (d) => void delete vitals(d).summary.frames],
  ["C4.2", "no TTFD", /no ouo.screen.ttfd_ms/, (d) => void delete display(d, "Home").values.ttfd_ms],
  ["C4.2", "TTFD below TTID", /below TTID/, (d) => void (display(d, "Home").values.ttfd_ms = 5)],
  ["C5.1", "no propagation", /no backend span/, (d) => void (d.spans[2].traceId = "ff")],
  ["C5.1", "another session's baggage", /carries session.id/, (d) => void (d.spans[2].attrs["session.id"] = S.hang)],
  ["C5.1", "client span without the session", /no client span/, (d) => void (d.spans[1].attrs = { "http.request.method": "GET" })],
  ["C5.1", "ouo-go does not find the trace", /does not list/, (d) => void (d.reader.sessions[S.journey].trace_ids = [])],
  ["C6.1", "wrong gesture", /ui.tap records/, set(S.journey, "ui.tap", "ouo_ui_gesture", "tap", 1)],
  ["C6.1", "a tap is missing", /ui.tap records/, drop(S.journey, "ui.tap", 2)],
  ["C6.1", "no view type", /view_type of open-products/, set(S.journey, "ui.tap", "ouo_ui_view_type", undefined)],
  ["C6.1", "the label as view type", /view_type of open-products/, set(S.journey, "ui.tap", "ouo_ui_view_type", "open-products")],
  ["C7.1", "a screen twice", /navigation paths/, twice(S.journey, "navigation")],
  ["C7.1", "no kind", /navigation.kind of \/Home/, set(S.journey, "navigation", "ouo_navigation_kind", undefined)],
  ["C7.1", "the funnel stops at step 2", /funnel/, (d) => void (d.reader.funnel = [1, 1, 0])],
  ["C8.1", "no replay after the rotation", /0 replays/, (d) => void (d.reader.sessions[S.rotate2].replays = [])],
  ["C8.1", "another format", /replay formats/, (d) => void (replay(d, S.rotate1).formats = ["ouo-video/1"])],
  ["C8.1", "a lost chunk", /missing sequences/, (d) => void (replay(d, S.rotate1).streams[0].missing = [[1, 1]])],
  ["C8.1", "the sequence goes on after the rotation", /starts at sequence 4/, (d) => void (replay(d, S.rotate2).streams[0].chunks[0].sequence = 4)],
  ["C8.1", "an unreadable chunk", /invalid chunks/, (d) => void replay(d, S.rotate1).problems.push("chunk 0: a frame without a JPEG")],
  ["C8.2", "a chunk not masked", /1 of 1 chunks/, (d) => void (replay(d, S.journey).streams[0].chunks[0].attributes["ouo.replay.masked"] = false)],
  ["C8.2", "images visible", /images are not masked/, (d) => void (d.observed.masking.images = false)],
  ["C8.3", "ends 2 s too early", /within 1500 ms/, (d) => void (replay(d, S.crash).end_time -= 2000)],
  ["C8.3", "no replay", /0 replays/, (d) => void (d.reader.sessions[S.crash].replays = [])],
  ["C9.1", "not a root", /not the root/, (d) => void (d.spans[0].parentSpanId = "9".repeat(16))],
  ["C9.1", "the request outside the span", /no request span/, (d) => void (d.spans[1].parentSpanId = "")],
  ["C9.1", "no log line", /0 "golden log line"/, drop(S.journey, "log")],
  ["C9.1", "the log line without the trace", /has trace id/, set(S.journey, "log", "trace_id", undefined)],
  ["C10.1", "another message", /feedback.message/, set(S.journey, "feedback", "ouo_feedback_message", "x")],
  ["C10.1", "no contact", /feedback.contact/, set(S.journey, "feedback", "ouo_feedback_contact", undefined)],
  ["C10.1", "no id", /feedback.id/, set(S.journey, "feedback", "ouo_feedback_id", undefined)],
  ["C10.1", "no screenshot", /screenshot/, set(S.journey, "feedback", "ouo_feedback_screenshot", undefined)],
  ["C10.1", "older steps only", /last_events ends with/, set(S.journey, "feedback", "ouo_last_events", events(["navigation", "/Cart"]))],
  ["C10.1", "no frame before", /at or before/, (d) => void replay(d, S.journey).frames.splice(0, 2)],
  ["C10.1", "no frame after", /after the feedback/, (d) => void replay(d, S.journey).frames.pop()],
  ["C11.1", "the step is lost", /0 "offline-step"/, drop(S.offline, "offline-step")],
  ["C11.1", "the start is lost", /0 session.start/, drop(S.offline, "session.start")],
  ["C11.2", "one request not gzip", /1 of 7/, (d) => void (d.proxyLog[0].encoding = null)],
  ["C11.3", "the 500 sent again", /sent 2 times/, (d) => void d.proxyLog.push({ ...d.proxyLog[4], injected: undefined, status: 200 })],
  ["C11.3", "the 503 never retried", /want a retry/, (d) => void d.proxyLog.splice(6, 1)],
  ["C11.3", "the later step is lost", /0 "reject-step"/, drop(S.reject, "reject-step")],
  ["WIRE", "a dashed session id", /session.id is not/, set(S.hang, "session.start", "session_id", "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a")],
  ["WIRE", "no event.name", /no event.name/, (d) => void (find(d, S.hang, "session.start").name = "")],
  ["WIRE", "no device model", /no device.model.identifier/, set(S.hang, "session.start", "device_model_identifier", undefined)],
  ["WIRE", "another platform", /not "mobile"/, set(S.hang, "session.start", "ouo_platform", "web")],
  ["WIRE", "no user", /user.id/, set(S.hang, "session.start", "user_id", undefined)],
  ["WIRE", "an exception at INFO", /severity/, set(S.hang, "exception", "severity_text", "INFO")],
  ["WIRE", "the token in an attribute", /a credential: session.start x/, set(S.hang, "session.start", "x", `Basic ${TOKEN}`)],
  ["WIRE", "the token on a span", /a credential: span HTTP GET/, (d) => void (d.spans[1].attrs.h = TOKEN)],
  ["WIRE", "a query value", /not REDACTED: http.request url_full/, set(S.journey, "http.request", "url_full", "http://x/api/cart?token=abc")],
  ["WIRE", "a query value in last events", /not REDACTED: exception ouo_last_events/, set(S.hang, "exception", "ouo_last_events", events(["http.request", "GET http://x/y?a=b 200"]))],
  ["WIRE", "the failing request is not reported", /no http.request.failed/, drop(S.journey, "http.request.failed")],
  ["READER", "ouo-go misses an event", /read with ouo-go/, (d) => void d.reader.sessions[S.hang].events.pop()],
];

test("a good run passes every check, on every platform", () => {
  for (const platform of ["android", "ios", "flutter"]) {
    const d = goodRun(platform);
    assert.deepEqual(judge(d).filter((r) => r.result !== "pass"), []);
    assert.deepEqual([...new Set(Object.values(maturity(judge(d), d.records)))], ["L2"]);
  }
});

test("every check has a broken fixture", () => {
  assert.deepEqual(Object.keys(CHECKS).filter((c) => !BROKEN.some(([id]) => id === c)), []);
});

for (const [check, what, reason, breakIt] of BROKEN) {
  test(`${check} fails: ${what}`, () => {
    const d = goodRun();
    breakIt(d);
    const [r] = judge(d, [check]);
    assert.equal(r.result, "fail", r.reason);
    assert.match(r.reason, reason);
  });
}

test("C10.1 on iOS and Android needs the feedback frame", () => {
  const d = goodRun("ios");
  replay(d, S.journey).frames.at(-1).reason = "timer";
  assert.match(judge(d, ["C10.1"])[0].reason, /reason "feedback"/);
});

test("a missing fact is not run, never pass", () => {
  const d = goodRun();
  d.observed = {};
  d.proxyLog = null;
  assert.deepEqual(judge(d).filter((r) => r.result !== "pass").map((r) => `${r.check} ${r.result}`), ["C2.2", "C2.3", "C8.2", "C8.3", "C11.1", "C11.2", "C11.3"].map((c) => `${c} not run`));
  d.proxyLog = [];
  assert.deepEqual(judge(d, ["C11.1", "C11.2", "C11.3"]).map((r) => r.result), ["not run", "fail", "not run"]);
  const partly = goodRun();
  delete partly.observed.masking.web_views;
  assert.equal(judge(partly, ["C8.2"])[0].result, "not run");
});

test("a check the suite skips says why", () => {
  const d = goodRun();
  d.observed.skipped = { "C3.2": "no memory warning here" };
  assert.deepEqual(judge(d, ["C3.2"]), [{ check: "C3.2", result: "not run", reason: "skipped by the suite: no memory warning here" }]);
});

test("a credential is never printed", () => {
  const d = goodRun();
  set(S.hang, "session.start", "x", TOKEN)(d);
  assert.ok(!JSON.stringify(judge(d)).includes(TOKEN));
});

test("maturity: L1 with records and a failed check, L0 without records, - when not run", () => {
  const d = goodRun();
  set(S.hang, "exception", "ouo_hang_duration_ms", "10")(d);
  drop(S.journey, "feedback")(d);
  const row = maturity(judge(d).filter((r) => !r.check.startsWith("C1.")), d.records);
  assert.deepEqual([row.C3, row.C10, row.C1, row.C2], ["L1", "L0", "-", "L2"]);
});

test("query redaction", () => {
  for (const [v, isUrl, open] of [
    ["http://h/p?a=REDACTED&b=REDACTED", true, false], ["http://h/p?REDACTED", true, false], ["http://h/p", true, false], ["/p?a=1", true, true],
    ["http://h/p?flag", true, true], ["is it? yes", false, false], ["at f (http://h/b.js?v=REDACTED:10:5)", false, false], ["see https://h/p?a=1.", false, true],
  ]) assert.equal(openQuery(v, isUrl), open, v);
});
