// Runs the golden app of sdk/android (module `sample`) through the scenarios of ../README.md on an
// emulator, then asserts the run with ../check.mjs. The minified release build is what runs.
//
//   eval "$(deploy/envs/ouo-env env <env>)"
//   (cd sdk/android && ./gradlew :sample:assembleWithRelease)
//   node tests/e2e/mobile-conformance/android/run.mjs --serial emulator-5580 [--only journey,crash] [--out dir] [--check C1.1] [--port 18328]
//
// The emulator must be one with `adb root` (a google_apis image, not google_play): the `kill`
// scenario ends the process with a signal, as the system does.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../../..");
const { values: args } = parseArgs({ options: {
  serial: { type: "string" }, only: { type: "string" }, out: { type: "string" }, check: { type: "string" }, run: { type: "string" },
  port: { type: "string", default: "18328" },
  apk: { type: "string", default: path.join(root, "sdk/android/sample/build/outputs/apk/with/release/sample-with-release.apk") },
} });
if (!args.serial) throw new Error("--serial is needed: another session's emulator may be running");
if (!existsSync(args.apk)) throw new Error(`no ${args.apk}: build it first`);

const APP = "dev.ouo.sample";
const FILES = `/sdcard/Android/data/${APP}/files`;
const ADB = process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, "platform-tools/adb") : "adb";
const RUN = args.run ?? randomBytes(4).toString("hex");
const OUT = args.out ?? mkdtempSync(path.join(tmpdir(), "ouo-conformance-"));
mkdirSync(OUT, { recursive: true });
const TOKEN = process.env.OUO_PROJECT_TOKEN ?? "pt_dev_demo_0000000000000000";
const PORT = Number(args.port);

const adb = (...a) => execFileSync(ADB, ["-s", args.serial, ...a], { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] });
const sh = (cmd) => adb("shell", cmd);
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
const mode = async (m) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/__control/${m}`, { method: "POST" });
  if (!r.ok) throw new Error(`proxy mode ${m}: ${r.status}`);
};

/** Starts the app with what this launch does in a file it reads first. */
function launch(scenario, relaunch = false) {
  const text = [`endpoint=http://10.0.2.2:${PORT}`, `run=${RUN}`, `scenario=${scenario}`, `token=${TOKEN}`, `relaunch=${relaunch}`].join("\n");
  const file = path.join(OUT, "launch.properties");
  writeFileSync(file, `${text}\n`);
  sh(`mkdir -p ${FILES}`);
  adb("push", file, `${FILES}/launch.properties`);
  sh(`am start -W -n ${APP}/.HomeActivity`);
}

async function end() {
  sh("input keyevent HOME");
  await sleep(4);
  sh(`am force-stop ${APP}`);
}

/** The middle of the view with this resource id, from the accessibility tree. */
function center(id) {
  for (let i = 0; i < 5; i++) {
    sh("uiautomator dump /data/local/tmp/ui.xml");
    const xml = sh("cat /data/local/tmp/ui.xml");
    const m = new RegExp(`resource-id="${APP}:id/${id}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`).exec(xml);
    if (m) return [(+m[1] + +m[3]) >> 1, (+m[2] + +m[4]) >> 1];
  }
  throw new Error(`no ${id} on the screen`);
}

const relaunch = async (scenario) => {
  launch(scenario, true);
  await sleep(8);
  await end();
};

const SCENARIOS = {
  async journey() {
    launch("journey");
    await sleep(3);
    sh(`input tap ${center("open_products").join(" ")}`);
    await sleep(3);
    const p = center("product_1").join(" ");
    sh(`input swipe ${p} ${p} 900`);
    await sleep(3);
    const [x, y] = center("cart_items");
    sh(`input swipe ${x} ${y + 200} ${x} ${y - 200} 300`);
    await sleep(1);
    sh(`input tap ${center("finish").join(" ")}`);
    await sleep(8);
    await end();
  },
  async rotate() {
    launch("rotate");
    await sleep(5);
    sh("input keyevent HOME");
    await sleep(65);
    sh(`am start -W -n ${APP}/.HomeActivity`);
    await sleep(5);
    await end();
  },
  async crash() {
    launch("crash");
    await sleep(6);
    await relaunch("crash");
  },
  async "early-crash"() {
    launch("early-crash");
    await sleep(4);
    await relaunch("early-crash");
  },
  async hang() {
    launch("hang");
    await sleep(12);
    await end();
  },
  async kill() {
    launch("kill");
    await sleep(9);
    sh(`kill -9 $(pidof ${APP})`);
    await sleep(2);
    await relaunch("kill");
  },
  async offline() {
    await mode("offline");
    launch("offline");
    await sleep(5);
    await end();
    await mode("pass");
    await relaunch("offline");
  },
  async reject() {
    await mode("c11.3");
    launch("reject");
    await sleep(16);
    await end();
    await mode("pass");
  },
};

const names = args.only?.split(",") ?? Object.keys(SCENARIOS);
const proxy = spawn(process.execPath, [path.join(here, "../proxy.mjs"), "--run", RUN, "--log", path.join(OUT, "requests.jsonl"), "--port", String(PORT)], { stdio: ["ignore", "ignore", "inherit"] });
// Another suite on this machine has the port: say so now, not after the run.
proxy.once("exit", (code) => { if (code) { console.error(`the proxy ended (${code}): is port ${PORT} taken? pass --port`); process.exit(1); } });
const observed = {
  crash_at: {},
  // The pixels are asserted by the instrumented tests of sdk/android; here the options the recorder got.
  masking: { text: true, inputs: true, images: true, web_views: true },
  skipped: {},
};
try {
  await sleep(1);
  adb("root");
  adb("wait-for-device");
  adb("install", "-r", "-t", args.apk);
  // `kill` needs the crash dialog of an earlier scenario out of the way.
  sh("settings put global hide_error_dialogs 1");
  for (const s of names) {
    console.log(`${new Date().toISOString().slice(11, 19)} ${s}`);
    sh(`pm clear ${APP}`);
    await SCENARIOS[s]();
    if (s.endsWith("crash")) observed.crash_at[s] = Number(sh(`cat ${FILES}/crash_at_${s}`).trim());
  }
} finally {
  proxy.kill();
}
writeFileSync(path.join(OUT, "observed.json"), JSON.stringify(observed, null, 2));
console.log(`run ${RUN}, files in ${OUT}`);
const check = spawn(process.execPath, [
  path.join(here, "../check.mjs"), "--platform", "android", "--run", RUN, "--observed", path.join(OUT, "observed.json"),
  "--proxy-log", path.join(OUT, "requests.jsonl"), "--out", path.join(OUT, "result.json"), ...(args.check ? ["--only", args.check] : []),
], { stdio: "inherit" });
check.on("exit", (code) => process.exit(code ?? 1));
