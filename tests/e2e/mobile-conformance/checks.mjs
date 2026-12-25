// The checks of docs/specs/mobile-sdk.md section 3 as pure functions: what the stores hold in,
// PASS / FAIL / NOT RUN out. No I/O here (check.mjs reads the stores, reader/ is ouo-go).
//
// Input (`data`):
//   platform  "android" | "ios" | "flutter"
//   run       the driver's run id
//   records   every Loki record of the run: { time (ms), name, body, labels }, labels as Loki
//             writes them ("." as "_"), replay chunk references included
//   spans     every Tempo span of the run's traces, the demo backend's included:
//             { service, name, kind, traceId, spanId, parentSpanId, attrs }, attrs with dots
//   reader    the output of reader/ (libs/ouo-go): { health, funnel, sessions }
//   proxyLog  the lines of proxy.mjs, or null when the suite gave none
//   observed  facts the stores cannot show (README.md): { crash_at, masking, skipped }
//   secrets   strings that must appear nowhere (the project token)

/** A fact the check needs was not given: NOT RUN, never PASS. */
class Missing extends Error {}

const must = (ok, reason) => {
  if (!ok) throw new Error(reason);
};
const given = (value, what) => {
  if (value === undefined || value === null) throw new Missing(what);
  return value;
};
const show = (v) => JSON.stringify(v);
const same = (got, want, what) => must(show(got) === show(want), `${what}: got ${show(got)}, want ${show(want)}`);

export const HEX32 = /^[0-9a-f]{32}$/;
/** Tempo drops the leading zeros of a trace id. */
export const normId = (id) => String(id ?? "").toLowerCase().replace(/^0+/, "");
const get = (record, key) => record?.labels[key.replaceAll(".", "_")];
const isReplay = (r) => r.name === "ouo.replay.chunk" || r.name === "ouo.replay.ended";
const lastEvents = (record) => {
  const raw = get(record, "ouo.last_events");
  if (raw === undefined) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
};

// ---- sessions ------------------------------------------------------------------------------

/** ADR-0004, as ouo-go classifies: crashed > errored > healthy. */
function classOf(records) {
  let status = "healthy";
  for (const r of records) {
    if (r.name === "exception" && get(r, "ouo.exception.fatal") === "true") return "crashed";
    if (r.name === "session.end" && get(r, "ouo.session.end_reason") === "crash") return "crashed";
    if (r.name === "exception" || r.name === "http.request.failed") status = "errored";
  }
  return status;
}

/**
 * The run's sessions, oldest first. A session belongs to the scenario of its first record: its
 * session.end may be sent by the next scenario's launch.
 */
export function sessionsOf(records) {
  const by = new Map();
  for (const r of records) {
    const id = r.labels.session_id;
    if (!id) continue;
    if (!by.has(id)) by.set(id, []);
    by.get(id).push(r);
  }
  return [...by].map(([id, list]) => {
    list.sort((a, b) => a.time - b.time);
    const started = Math.min(list[0].time, ...list.map((r) => Number(get(r, "ouo.session.started_at"))).filter((n) => n > 0));
    return { id, scenario: list[0].labels.service_version, started, records: list, status: classOf(list) };
  }).sort((a, b) => a.started - b.started);
}

function context(data) {
  const sessions = sessionsOf(data.records);
  const ctx = {
    ...data,
    observed: data.observed ?? {},
    sessions,
    app: `conformance-${data.platform}-${data.run}`,
    backend: `conformance-backend-${data.run}`,
    /** The sessions of a scenario; at least `n`, exactly `n` with `exact`. */
    of(scenario, n, exact = false) {
      const list = sessions.filter((s) => s.scenario === scenario);
      must(list.length > 0, `no session with service.version "${scenario}"`);
      must(exact ? list.length === n : list.length >= n, `scenario ${scenario} has ${list.length} session(s), want ${exact ? "" : "at least "}${n}: ${list.map((s) => s.id).join(", ")}`);
      return list;
    },
    /** What ouo-go read for a session. */
    read: (s) => data.reader.sessions[s.id] ?? { events: [], trace_ids: [], replays: [], vitals: { summary: {}, vitals: [] } },
    crashAt: (scenario) => given(data.observed?.crash_at?.[scenario], `observed.crash_at["${scenario}"] (Unix ms, the device's clock)`),
    log: () => given(data.proxyLog, "the proxy's request log (--proxy-log)"),
  };
  return ctx;
}

const named = (s, name) => s.records.filter((r) => r.name === name);
const one = (list, what) => {
  must(list.length === 1, `${list.length} ${what}, want exactly 1`);
  return list[0];
};
const exceptions = (s, kind) => named(s, "exception").filter((r) => get(r, "ouo.exception.kind") === kind);

/** The session's class, by its records and by ouo-go (its count of that class in the scenario). */
function classIs(ctx, s, want) {
  must(s.status === want, `session ${s.id} is ${s.status}, want ${want}`);
  const n = ctx.sessions.filter((x) => x.scenario === s.scenario && x.status === want).length;
  const counted = ctx.reader.health[s.scenario]?.[want] ?? 0;
  must(counted === n, `ouo-go counts ${counted} ${want} session(s) in ${s.scenario}, want ${n}`);
}

/** The error context of C2: the screen and 1 to 20 last events. */
function hasContext(record, screen) {
  must(get(record, "app.screen.name") === screen, `app.screen.name is ${show(get(record, "app.screen.name"))}, want "${screen}"`);
  const n = lastEvents(record).length;
  must(n >= 1 && n <= 20, `ouo.last_events has ${n} entries, want 1 to 20`);
}

/** The session ended with `crash`, within 1 s of `at` when it is given. */
function endedByCrash(s, at) {
  const end = one(named(s, "session.end"), "session.end");
  must(get(end, "ouo.session.end_reason") === "crash", `session.end reason is ${show(get(end, "ouo.session.end_reason"))}, want "crash"`);
  if (at !== undefined) must(Math.abs(end.time - at) <= 1000, `the session ended ${end.time - at} ms from the crash, want within 1000 ms`);
  return end;
}

/** The session's one replay in `ouo-frames/3`, held from sequence 0 with no gap. */
function framesReplay(ctx, s) {
  const r = one(ctx.read(s).replays, `replays of session ${s.id}`);
  same(r.formats, ["ouo-frames/3"], "replay formats");
  same(r.problems, [], "invalid chunks");
  must(r.frames.length > 0, `the replay of ${s.id} has no frame`);
  for (const st of r.streams) {
    must(st.chunks[0]?.sequence === 0, `stream ${st.stream_id} starts at sequence ${st.chunks[0]?.sequence}, want 0`);
    same(st.missing ?? [], [], `missing sequences of stream ${st.stream_id}`);
  }
  return r;
}

const spansOf = (ctx, s) => ctx.spans.filter((x) => x.service === ctx.app && x.attrs["session.id"] === s.id);
const isClient = (x) => x.kind === "client" && x.attrs["http.request.method"] !== undefined;
const isOtlp = (e) => /\/v1\/(logs|traces)$/.test(e.path);

// ---- the checks ----------------------------------------------------------------------------

// Each returns its evidence, or throws: Error is FAIL, Missing is NOT RUN.
export const CHECKS = {
  "C1.1"(ctx) {
    const [first, second] = ctx.of("rotate", 2, true);
    const end = one(named(first, "session.end"), "session.end of the first session");
    must(get(end, "ouo.session.end_reason") === "background", `the first session ended with ${show(get(end, "ouo.session.end_reason"))}, want "background"`);
    const start = one(named(second, "session.start"), "session.start of the second session");
    must(get(start, "session.previous_id") === first.id, `session.previous_id is ${show(get(start, "session.previous_id"))}, want ${first.id}`);
    return `${first.id} ended with background, ${second.id} names it`;
  },

  "C2.1"(ctx) {
    const [s] = ctx.of("journey", 1, true);
    // A slow emulator can really hang during the journey: that report is not this check's.
    const e = one(named(s, "exception").filter((x) => get(x, "ouo.exception.kind") !== "hang"), "exceptions in the journey");
    must(get(e, "exception.message") === "golden handled error", `exception.message is ${show(get(e, "exception.message"))}`);
    must(get(e, "ouo.exception.handled") === "true", "ouo.exception.handled is not true");
    must(get(e, "ouo.exception.fatal") === "false", "ouo.exception.fatal is not false");
    must(Boolean(get(e, "exception.stacktrace")), "no exception.stacktrace");
    hasContext(e, "Cart");
    classIs(ctx, s, "errored");
    return `${get(e, "exception.type")} on Cart, ${lastEvents(e).length} last events, session errored`;
  },

  "C2.2"(ctx) {
    const [s] = ctx.of("crash", 2);
    const at = ctx.crashAt("crash");
    const e = one(exceptions(s, "native"), "native exceptions");
    must(get(e, "ouo.exception.fatal") === "true", "the native exception is not fatal");
    hasContext(e, "Home");
    one(named(s, "session.start"), "session.start");
    const end = endedByCrash(s, at);
    classIs(ctx, s, "crashed");
    return `${get(e, "exception.type")} on Home, ended ${end.time - at} ms from the crash`;
  },

  // The session.start record may be lost with the process: session.end carries the start then.
  "C2.3"(ctx) {
    const [s] = ctx.of("early-crash", 2);
    const at = ctx.crashAt("early-crash");
    const end = endedByCrash(s, at);
    const started = Number(get(end, "ouo.session.started_at"));
    must(started > 0, "session.end has no ouo.session.started_at");
    // The crash comes 200 ms after the start; 100 ms leaves room for the timer, not for "at the crash".
    must(at - started >= 100 && at - started <= 5000, `the session started ${at - started} ms before the crash, want 100 to 5000 (about 200)`);
    classIs(ctx, s, "crashed");
    return `started ${at - started} ms before the crash, ended ${end.time - at} ms from it`;
  },

  "C3.1"(ctx) {
    const [s] = ctx.of("hang", 1, true);
    const e = one(exceptions(s, "hang"), "hang exceptions");
    const ms = Number(get(e, "ouo.hang.duration_ms"));
    must(ms >= 2000, `ouo.hang.duration_ms is ${ms}, want at least 2000`);
    must(get(e, "ouo.exception.fatal") === "false", "the hang is fatal");
    hasContext(e, "Cart");
    classIs(ctx, s, "errored");
    return `one hang of ${ms} ms on Cart`;
  },

  "C3.2"(ctx) {
    const [s] = ctx.of("kill", 2);
    const e = one(exceptions(s, "termination"), "termination exceptions");
    must(get(e, "ouo.exception.fatal") === "true", "the termination is not fatal");
    const cause = get(e, "ouo.termination.cause");
    must(["memory", "cpu", "launch_timeout", "watchdog", "unknown"].includes(cause), `ouo.termination.cause is ${show(cause)}`);
    endedByCrash(s);
    classIs(ctx, s, "crashed");
    return `cause ${cause}`;
  },

  "C4.1"(ctx) {
    const [s] = ctx.of("journey", 1, true);
    const { summary, vitals } = ctx.read(s).vitals;
    const start = summary.app_start;
    must(start?.type === "cold", `app start is ${show(start?.type)}, want "cold"`);
    must(start.duration_ms > 0 && start.duration_ms < 60_000, `app start took ${start.duration_ms} ms`);
    const screens = vitals.filter((v) => v.name === "ouo.screen.display");
    same(screens.map((v) => v.screen), ["Home", "Products", "Cart"], "screens with ouo.screen.display");
    for (const v of screens) must(v.values.ttid_ms > 0, `${v.screen} has no TTID`);
    must(summary.frames?.total > 0, "no frame counts (app.jank)");
    return `cold start ${start.duration_ms} ms, TTID ${screens.map((v) => `${v.screen} ${v.values.ttid_ms}`).join(", ")} ms, ${summary.frames.total} frames`;
  },

  "C4.2"(ctx) {
    const [s] = ctx.of("journey", 1, true);
    const home = one(ctx.read(s).vitals.vitals.filter((v) => v.name === "ouo.screen.display" && v.screen === "Home"), "ouo.screen.display of Home");
    const { ttid_ms: ttid, ttfd_ms: ttfd } = home.values;
    must(ttfd > 0, "Home has no ouo.screen.ttfd_ms");
    must(ttfd >= ttid, `TTFD ${ttfd} ms is below TTID ${ttid} ms`);
    return `Home TTFD ${ttfd} ms`;
  },

  // `session.id` baggage is opt-in: without it the shared trace carries the session on the app's span.
  "C5.1"(ctx) {
    const [s] = ctx.of("journey", 1, true);
    const clients = spansOf(ctx, s).filter(isClient);
    must(clients.length > 0, `no client span with session.id ${s.id}`);
    const servers = ctx.spans.filter((x) => x.service === ctx.backend);
    const pair = clients.map((c) => [c, servers.find((b) => b.traceId === c.traceId && b.parentSpanId === c.spanId)]).find(([, b]) => b);
    must(pair, "no backend span is the child of an app's client span (is traceparent sent to the demo backend?)");
    const [client, server] = pair;
    const carried = server.attrs["session.id"];
    must(carried === undefined || carried === s.id, `the backend span carries session.id ${carried}, want ${s.id}`);
    must(ctx.read(s).trace_ids.map(normId).includes(client.traceId), `ouo-go does not list trace ${client.traceId} for the session`);
    return `trace ${client.traceId}, baggage ${carried ? "sent" : "not sent"}`;
  },

  "C6.1"(ctx) {
    const [s] = ctx.of("journey", 1, true);
    const taps = named(s, "ui.tap");
    same(
      taps.map((t) => [get(t, "ouo.ui.target"), get(t, "ouo.ui.gesture"), get(t, "app.screen.name")]),
      [["open-products", "tap", "Home"], ["product-1", "long_press", "Products"], ["cart-items", "swipe", "Cart"], ["finish", "tap", "Cart"]],
      "ui.tap records",
    );
    for (const t of taps) {
      const type = get(t, "ouo.ui.view_type");
      must(Boolean(type) && type !== get(t, "ouo.ui.target"), `ouo.ui.view_type of ${get(t, "ouo.ui.target")} is ${show(type)}`);
    }
    return `view types ${taps.map((t) => get(t, "ouo.ui.view_type")).join(", ")}`;
  },

  "C7.1"(ctx) {
    const [s] = ctx.of("journey", 1, true);
    const nav = named(s, "navigation");
    same(nav.map((r) => get(r, "url.path")), ["/Home", "/Products", "/Cart"], "navigation paths");
    for (const r of nav) must(get(r, "ouo.navigation.kind") === "screen", `ouo.navigation.kind of ${get(r, "url.path")} is ${show(get(r, "ouo.navigation.kind"))}`);
    same(ctx.reader.funnel, [1, 1, 1], "ouo-go's funnel page:/Home, page:/Products, page:/Cart");
    return "three screens, the funnel counts the session at step 3";
  },

  "C8.1"(ctx) {
    const [first, second] = ctx.of("rotate", 2, true);
    const [a, b] = [framesReplay(ctx, first), framesReplay(ctx, second)];
    must(a.replay_id !== b.replay_id, "both sessions share one replay id");
    return `${a.frames.length} and ${b.frames.length} frames`;
  },

  "C8.2"(ctx) {
    const [s] = ctx.of("journey", 1, true);
    const r = framesReplay(ctx, s);
    const chunks = r.streams.flatMap((st) => st.chunks);
    const open = chunks.filter((c) => c.attributes?.["ouo.replay.masked"] !== true);
    must(open.length === 0, `${open.length} of ${chunks.length} chunks without ouo.replay.masked = true`);
    const masking = given(ctx.observed.masking, "observed.masking { text, inputs, images, web_views }");
    for (const k of ["text", "inputs", "images", "web_views"]) must(given(masking[k], `observed.masking.${k}`) === true, `${k} are not masked by default`);
    return `${chunks.length} chunks masked; the suite saw text, inputs, images and web views masked`;
  },

  "C8.3"(ctx) {
    const [s] = ctx.of("crash", 2);
    const at = ctx.crashAt("crash");
    const r = framesReplay(ctx, s);
    must(Math.abs(r.end_time - at) <= 1500, `the replay ends ${r.end_time - at} ms from the crash, want within 1500 ms`);
    return `the replay ends ${r.end_time - at} ms from the crash (${r.streams.map((st) => st.end?.end_reason ?? "no end record").join(", ")})`;
  },

  "C9.1"(ctx) {
    const [s] = ctx.of("journey", 1, true);
    const root = one(spansOf(ctx, s).filter((x) => x.name === "golden.checkout"), `"golden.checkout" spans`);
    must(!root.parentSpanId, "golden.checkout is not the root of its trace");
    must(spansOf(ctx, s).some((x) => isClient(x) && x.traceId === root.traceId && x.parentSpanId === root.spanId), "no request span under golden.checkout");
    const line = one(named(s, "log").filter((r) => r.body === "golden log line"), `"golden log line" records`);
    must(normId(get(line, "trace_id")) === root.traceId, `the log line has trace id ${show(get(line, "trace_id"))}, want ${root.traceId}`);
    return `trace ${root.traceId}`;
  },

  "C10.1"(ctx) {
    const [s] = ctx.of("journey", 1, true);
    const f = one(named(s, "feedback"), "feedback records");
    must(get(f, "ouo.feedback.message") === "golden feedback", `ouo.feedback.message is ${show(get(f, "ouo.feedback.message"))}`);
    must(get(f, "ouo.feedback.contact") === "qa@example.invalid", `ouo.feedback.contact is ${show(get(f, "ouo.feedback.contact"))}`);
    must(Boolean(get(f, "ouo.feedback.id")), "no ouo.feedback.id");
    must(get(f, "ouo.feedback.screenshot") === "true", "ouo.feedback.screenshot is not true");
    // The journey's last steps, in order, the failed request last (vitals and drop reports are not steps).
    const steps = lastEvents(f).filter((e) => !/^(ouo\.|app\.jank)/.test(e.name)).map((e) => `${e.name} ${e.body}`);
    must(steps.length > 0 && lastEvents(f).length <= 20, `ouo.last_events has ${lastEvents(f).length} entries, want 1 to 20`);
    let i = 0;
    const want = [/^ui\.tap .*finish/, /^exception .*golden handled error/, /^log golden log line/, /^http\.request\.failed .*\/api\/status\/500/];
    for (const step of steps) if (want[i]?.test(step)) i++;
    must(i === want.length && want.at(-1).test(steps.at(-1)), `ouo.last_events ends with ${show(steps.slice(-5))}, want the tap on finish, the error, the log line and the failed request`);
    const { frames } = framesReplay(ctx, s);
    must(frames.some((x) => x.t <= f.time), "no replay frame at or before the feedback");
    // The frame of the feedback itself can carry the same millisecond.
    const after = frames.filter((x) => x.t > f.time || (x.t === f.time && x.reason === "feedback"));
    must(after.length > 0, "no replay frame after the feedback");
    if (ctx.platform === "ios" || ctx.platform === "android") must(after.some((x) => x.reason === "feedback" && x.t <= f.time + 2000), `no frame with reason "feedback" within 2 s after the record: ${show(after.slice(0, 5).map((x) => `${x.reason} +${x.t - f.time} ms`))}`);
    return `id ${get(f, "ouo.feedback.id")}, next frame ${after[0].t - f.time} ms after`;
  },

  "C11.1"(ctx) {
    const down = ctx.log().filter((e) => e.mode === "offline" && isOtlp(e));
    if (down.length === 0) throw new Missing("a request in proxy mode offline: nothing shows that the run was offline");
    const [s] = ctx.of("offline", 2);
    one(named(s, "offline-step"), `"offline-step" events in the offline run's session`);
    one(named(s, "session.start"), "session.start of the offline run");
    return `${down.length} request(s) refused, the events arrived with the next launch`;
  },

  // Replay requests are protobuf whose body is compressed inside the record (no content-encoding).
  "C11.2"(ctx) {
    const otlp = ctx.log().filter((e) => isOtlp(e) && !e.replay);
    must(otlp.length > 0, "no OTLP request in the proxy's log");
    const plain = otlp.filter((e) => e.encoding !== "gzip");
    must(plain.length === 0, `${plain.length} of ${otlp.length} OTLP requests without content-encoding: gzip`);
    return `${otlp.length} requests, all gzip`;
  },

  "C11.3"(ctx) {
    const log = ctx.log();
    const poison = log.find((e) => e.injected && e.status === 500);
    const flaky = log.find((e) => e.injected && e.status === 503);
    if (!poison || !flaky) throw new Missing("an injected 500 and an injected 503 in the proxy's log (mode c11.3)");
    const sends = (e) => log.filter((x) => x.hash === e.hash).map((x) => x.status);
    must(sends(poison).length === 1, `the request answered 500 was sent ${sends(poison).length} times, want once`);
    const statuses = sends(flaky);
    must(statuses.length >= 2 && statuses.at(-1) >= 200 && statuses.at(-1) < 300, `the request answered 503 got ${show(statuses)}, want a retry until it is accepted`);
    // One session: no relaunch delivered the step.
    const [s] = ctx.of("reject", 1, true);
    one(named(s, "reject-step"), `"reject-step" events`);
    return `500 sent once, 503 then ${statuses.slice(1).join(", ")}, the later step arrived`;
  },

  // ---- every record of the run, whatever the scenario ----

  WIRE(ctx) {
    const problems = new Map();
    const note = (what, where) => problems.set(what, [...(problems.get(what) ?? []), where]);
    must(ctx.records.length > 0, "no record of the run");
    for (const r of ctx.records) {
      const where = r.name || "(no event.name)";
      if (!r.name) note("no event.name", where);
      if (!HEX32.test(r.labels.session_id ?? "")) note("session.id is not 32 lowercase hex characters", where);
      for (const k of RESOURCE) if (!get(r, k)) note(`no ${k}`, where);
      if (get(r, "ouo.platform") !== "mobile") note(`ouo.platform is not "mobile"`, where);
      if (!isReplay(r) && get(r, "user.id") !== USER) note(`user.id is not "${USER}"`, where);
      if (["exception", "http.request.failed"].includes(r.name) && get(r, "severity_text") !== "ERROR") note("severity is not ERROR", where);
      for (const [k, v] of [["body", r.body], ...Object.entries(r.labels)]) text(k, v, where);
    }
    const spans = ctx.spans.filter((x) => x.service === ctx.app);
    for (const x of spans) {
      if (!HEX32.test(x.attrs["session.id"] ?? "")) note("a span's session.id is not 32 lowercase hex characters", x.name);
      if (x.attrs["ouo.platform"] !== "mobile") note(`a span's ouo.platform is not "mobile"`, x.name);
      for (const [k, v] of Object.entries(x.attrs)) text(k, v, `span ${x.name}`);
    }
    function text(key, value, where) {
      const v = String(value ?? "");
      // Never print the value: it may hold the secret.
      if (ctx.secrets.some((s) => s && v.includes(s))) note("a credential", `${where} ${key}`);
      if (openQuery(v, /^url[._]/.test(key))) note("a query value that is not REDACTED", `${where} ${key}`);
    }
    // The journey's failing request has a query, so redaction is seen, not assumed.
    const journey = ctx.sessions.find((s) => s.scenario === "journey");
    if (journey && !named(journey, "http.request.failed").some((r) => /\/api\/status\/500\?golden=REDACTED$/.test(get(r, "url.full") ?? ""))) {
      note("no http.request.failed with url.full …/api/status/500?golden=REDACTED", "journey");
    }
    must(problems.size === 0, [...problems].map(([what, list]) => `${what}: ${[...new Set(list)].slice(0, 5).join(", ")} (${list.length})`).join("; "));
    return `${ctx.records.length} records and ${spans.length} spans`;
  },

  // ouo-go returns every session as stored.
  READER(ctx) {
    must(ctx.sessions.length > 0, "no session of the run");
    for (const s of ctx.sessions) {
      const got = ctx.read(s);
      must(!got.truncated, `ouo-go truncated session ${s.id}`);
      same([...got.events].sort(), s.records.filter((r) => r.name !== "ouo.replay.chunk").map((r) => r.name || "log").sort(), `events of ${s.id} read with ouo-go`);
    }
    return `${ctx.sessions.length} sessions`;
  },
};

/** Rule 3 of the spec's section 1. */
const RESOURCE = ["service.name", "service.version", "deployment.environment.name", "os.name", "os.version", "device.model.identifier", "device.manufacturer", "ouo.sdk.name", "ouo.sdk.version"];
/** The user every golden app sets at init. */
const USER = "golden-user";

/** A URL (or a path in a url.* attribute) with a query part that is not redacted. */
export function openQuery(text, isUrl) {
  const urls = isUrl ? [text] : text.match(/\bhttps?:\/\/[^\s"'<>()\\]+/g) ?? [];
  return urls.some((u) => {
    const q = u.split("#")[0].split("?").slice(1).join("?");
    return q !== "" && q.split("&").some((pair) => pair !== "" && !/^([^=]*=)?REDACTED(:\d+)*$/.test(pair)); // a stack frame adds :line:column
  });
}

// ---- results -------------------------------------------------------------------------------

/** Runs the checks: [{ check, result: "pass" | "fail" | "not run", reason }]. */
export function judge(data, only = Object.keys(CHECKS)) {
  const ctx = context(data);
  return only.map((check) => {
    const skipped = ctx.observed.skipped?.[check];
    if (skipped) return { check, result: "not run", reason: `skipped by the suite: ${skipped}` };
    try {
      return { check, result: "pass", reason: CHECKS[check](ctx) };
    } catch (err) {
      return err instanceof Missing ? { check, result: "not run", reason: `missing ${err.message}` } : { check, result: "fail", reason: err.message };
    }
  });
}

/** The records that show a capability exists at all (L1 against L0). */
const EVIDENCE = {
  C1: (r) => /^session\.(start|end)$/.test(r.name),
  C2: (r) => r.name === "exception" && !["hang", "termination"].includes(get(r, "ouo.exception.kind")),
  C3: (r) => ["hang", "termination"].includes(get(r, "ouo.exception.kind")),
  C4: (r) => ["ouo.app.start", "ouo.screen.display", "app.jank", "ouo.stall"].includes(r.name),
  C5: (r) => r.name.startsWith("http.request"),
  C6: (r) => r.name === "ui.tap",
  C7: (r) => r.name === "navigation",
  C8: (r) => r.name === "ouo.replay.chunk",
  C9: (r) => r.name === "log",
  C10: (r) => r.name === "feedback",
  C11: () => true,
};

/**
 * The maturity row (spec section 4): L2 when every check of the capability passed, L1 when its
 * records exist, L0 when there is none, "-" when none of its checks ran.
 */
export function maturity(results, records) {
  const by = new Map(results.map((r) => [r.check, r.result]));
  return Object.fromEntries(Object.keys(EVIDENCE).map((cap) => {
    const own = Object.keys(CHECKS).filter((c) => c.startsWith(`${cap}.`)).map((c) => by.get(c) ?? "not run");
    if (own.every((r) => r === "pass")) return [cap, "L2"];
    if (own.every((r) => r === "not run")) return [cap, "-"];
    return [cap, own.includes("pass") || records.some(EVIDENCE[cap]) ? "L1" : "L0"];
  }));
}
