// Runs a golden app of ./project.yml through the scenarios of ../README.md on a simulator, then
// asserts the run with ../check.mjs. The apps are Release builds with dead code stripped.
//
//   eval "$(deploy/envs/ouo-env env <env>)"
//   node tests/e2e/mobile-conformance/ios/run.mjs --udid <simulator> --ui uikit|swiftui
//        [--only journey,crash] [--check C1.1] [--out dir] [--build] [--build-only] [--shared dir]
//        [--recheck --run <id> --out <dir>]   (the checks again, on a finished run)
//
// `--build` generates the Xcode project (xcodegen) and builds both apps first. Boot the simulator
// before: it must be your own, another session may use the others. Only `journey` touches the screen
// (XCUITest); a scenario goes to the background by opening Settings.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({ options: {
  udid: { type: "string" }, ui: { type: "string", default: "uikit" }, only: { type: "string" }, check: { type: "string" }, out: { type: "string" }, run: { type: "string" },
  build: { type: "boolean" }, "build-only": { type: "boolean" }, recheck: { type: "boolean" }, shared: { type: "string", default: path.join(here, "..") }, port: { type: "string", default: "18328" },
} });
const DERIVED = path.join(here, ".build/derived");
const PRODUCTS = path.join(DERIVED, "Build/Products");
if (args.build || args["build-only"]) {
  execFileSync("xcodegen", ["generate", "--quiet"], { cwd: here, stdio: "inherit" });
  execFileSync("xcodebuild", ["build-for-testing", "-quiet", "-project", "GoldenIOS.xcodeproj", "-scheme", "Golden", "-configuration", "Release",
    "-destination", "generic/platform=iOS Simulator", "-derivedDataPath", DERIVED, "ARCHS=arm64"], { cwd: here, stdio: "inherit" });
  if (args["build-only"]) process.exit(0);
}
if (!args.udid) throw new Error("--udid is needed: another session's simulator may be running");
const NAME = { uikit: "GoldenUIKit", swiftui: "GoldenSwiftUI" }[args.ui];
if (!NAME) throw new Error("--ui is uikit or swiftui");
const APP = `dev.ouo.golden.${args.ui}`;
const RUN = args.run ?? randomBytes(4).toString("hex");
const OUT = args.out ?? mkdtempSync(path.join(tmpdir(), "ouo-conformance-"));
mkdirSync(OUT, { recursive: true });
const TOKEN = process.env.OUO_PROJECT_TOKEN ?? "pt_dev_demo_0000000000000000";
const PROXY = `http://localhost:${args.port}`;

const simctl = (...a) => execFileSync("xcrun", ["simctl", ...a], { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] });
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
const mode = async (m) => {
  const r = await fetch(`${PROXY}/__control/${m}`, { method: "POST" });
  if (!r.ok) throw new Error(`proxy mode ${m}: ${r.status}`);
};
const launchArgs = (scenario, more) => ["-scenario", scenario, "-run", RUN, "-proxy", PROXY, "-token", TOKEN, "-out", OUT, ...more];

/** Starts the app, or brings it back; its process id. */
const launch = (scenario, ...more) => Number(simctl("launch", args.udid, APP, ...launchArgs(scenario, more)).split(":").pop());
const home = () => simctl("launch", args.udid, "com.apple.Preferences");
async function end() {
  home();
  await sleep(4);
  simctl("terminate", args.udid, APP);
}
const relaunch = async (scenario) => {
  launch(scenario, "-relaunch", "YES");
  await sleep(8);
  await end();
};

const SCENARIOS = {
  async journey() {
    const xctestrun = readdirSync(PRODUCTS).find((f) => f.endsWith(".xctestrun"));
    if (!xctestrun) throw new Error("not built: use --build");
    const env = { ...process.env, TEST_RUNNER_GOLDEN_APP: APP, TEST_RUNNER_GOLDEN_OUT: OUT, TEST_RUNNER_GOLDEN_ARGS: JSON.stringify(launchArgs("journey", ["-reset", "YES"])) };
    await new Promise((done, fail) => spawn("xcodebuild", ["test-without-building", "-quiet", "-xctestrun", path.join(PRODUCTS, xctestrun), "-destination", `id=${args.udid}`, "-only-testing:GoldenUITests/JourneyTests/testJourney", "-resultBundlePath", path.join(OUT, "journey.xcresult")], { env, stdio: ["ignore", "inherit", "inherit"] })
      .on("exit", (code) => (code === 0 ? done() : fail(new Error(`journey: xcodebuild exit ${code}`)))));
  },
  async rotate() {
    launch("rotate", "-reset", "YES");
    await sleep(5);
    home();
    // 60 s in the background: a busy simulator tells the app about it seconds after the switch.
    await sleep(80);
    launch("rotate");
    await sleep(5);
    await end();
  },
  async crash() {
    launch("crash", "-reset", "YES");
    // 2.5 s after Home appears: a busy simulator takes seconds to show it.
    for (let i = 0; i < 30 && !existsSync(path.join(OUT, "crash_at_crash")); i++) await sleep(1);
    await sleep(3);
    await relaunch("crash");
  },
  async "early-crash"() {
    launch("early-crash", "-reset", "YES");
    await sleep(4);
    await relaunch("early-crash");
  },
  async hang() {
    launch("hang", "-reset", "YES");
    await sleep(12);
    await end();
  },
  async kill() {
    const pid = launch("kill", "-reset", "YES");
    await sleep(6.5);
    simctl("spawn", args.udid, "notifyutil", "-p", "UISimulatedMemoryWarningNotification");
    await sleep(1.5);
    // A simulator's processes are the Mac's: what the system does when memory runs out.
    process.kill(pid, "SIGKILL");
    await sleep(2);
    await relaunch("kill");
  },
  async offline() {
    await mode("offline");
    launch("offline", "-reset", "YES");
    await sleep(5);
    await end();
    await mode("pass");
    await relaunch("offline");
  },
  async reject() {
    await mode("c11.3");
    launch("reject", "-reset", "YES");
    await sleep(16);
    await end();
    await mode("pass");
  },
};

/** The journey's Home screen as Muninn has it, read where the app showed content (C8.2). */
async function masking() {
  const get = async (p) => {
    const r = await fetch(`${process.env.OUO_MUNINN_URL}/api/v1/projects/demo${p}`, { headers: { authorization: `Bearer ${process.env.OUO_MUNINN_READ_TOKEN ?? "mrt_dev_0000000000000000"}` } });
    if (!r.ok) throw new Error(`${p}: ${r.status}`);
    return r;
  };
  const q = `{ouo_project_id="demo",service_name="conformance-ios-${RUN}"} | event_name="session.start" | service_version="journey"`;
  const url = new URL("/loki/api/v1/query_range", process.env.OUO_LOKI_URL);
  url.search = new URLSearchParams({ query: q, start: `${(Date.now() - 3600_000) * 1e6}`, limit: "1" });
  let session;
  for (let i = 0; i < 20 && !session; i++) {
    session = (await (await fetch(url)).json()).data?.result?.[0]?.stream?.session_id;
    if (!session) await sleep(2);
  }
  const base = `/sessions/${session}/replays`;
  const list = await (await get(base)).json();
  const replay = `${base}/${(list.replays ?? list)[0].replay_id}`;
  const manifest = await (await get(replay)).json();
  const lines = [];
  for (const st of manifest.streams) for (const c of st.chunks) lines.push(...(await (await get(`${replay}/streams/${st.stream_id}/chunks/${c.sequence}`)).text()).split("\n").filter(Boolean));
  const start = JSON.parse(lines[0]).t;
  // Home is on screen, and still, for the first three seconds.
  const homeLines = lines.filter((l) => JSON.parse(l).t < start + 2800).join("\n");
  writeFileSync(path.join(OUT, "home.ndjson"), homeLines);
  return JSON.parse(execFileSync("swift", [path.join(here, "masks.swift"), path.join(OUT, "frames.json"), path.join(OUT, "home.png")], { input: homeLines, encoding: "utf8" }));
}

const names = args.only?.split(",") ?? Object.keys(SCENARIOS);
const observed = { crash_at: {}, skipped: {} };
const proxy = args.recheck ? undefined : spawn(process.execPath, [path.join(args.shared, "proxy.mjs"), "--run", RUN, "--log", path.join(OUT, "requests.jsonl"), "--port", args.port], { stdio: ["ignore", "ignore", "inherit"] });
try {
  if (proxy) {
    await sleep(1);
    if (proxy.exitCode !== null) throw new Error(`the proxy did not start on port ${args.port}`);
    simctl("install", args.udid, path.join(PRODUCTS, "Release-iphonesimulator", `${NAME}.app`));
    console.log(`run ${RUN}, files in ${OUT}`);
  }
  for (const s of names) {
    if (proxy) {
      console.log(`${new Date().toISOString().slice(11, 19)} ${s}`);
      await SCENARIOS[s]();
    }
    const at = path.join(OUT, `crash_at_${s}`);
    if (existsSync(at)) observed.crash_at[s] = Number(readFileSync(at, "utf8"));
  }
} finally {
  proxy?.kill();
}
if (names.includes("journey")) observed.masking = await masking();
writeFileSync(path.join(OUT, "observed.json"), JSON.stringify(observed, null, 2));
const check = spawn(process.execPath, [path.join(args.shared, "check.mjs"), "--platform", "ios", "--run", RUN, "--observed", path.join(OUT, "observed.json"),
  "--proxy-log", path.join(OUT, "requests.jsonl"), "--out", path.join(OUT, "result.json"), ...(args.check ? ["--only", args.check] : [])], { stdio: "inherit" });
check.on("exit", (code) => process.exit(code ?? 1));
