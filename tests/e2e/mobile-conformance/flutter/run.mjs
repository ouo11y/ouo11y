// Runs the golden Flutter app through the scenarios of the shared contract (../README.md) on an iOS
// simulator or an Android emulator, then asserts the run with the shared checker (../check.mjs).
//
//   eval "$(deploy/envs/ouo-env env <env>)"
//   node tests/e2e/mobile-conformance/flutter/run.mjs --platform ios --device <udid> [--build]
//   node tests/e2e/mobile-conformance/flutter/run.mjs --platform android --device emulator-5554 [--build]
//        [--only journey,crash] [--check C1.1] [--out dir] [--shared dir] [--ndk <an installed version>]
//
// `--build` makes the platform folders of the app with `flutter create` (so they are always those of
// the Flutter in use) and builds it: a release build on Android, obfuscated and shrunk; a debug build on
// iOS, the only kind Flutter has for a simulator. The device must be your own and running.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({ options: {
  platform: { type: "string" }, device: { type: "string" }, only: { type: "string" }, check: { type: "string" }, out: { type: "string" }, run: { type: "string" },
  build: { type: "boolean" }, "build-only": { type: "boolean" }, shared: { type: "string", default: path.join(here, "..") }, port: { type: "string", default: String(20000 + (randomBytes(2).readUInt16BE() % 10000)) }, ndk: { type: "string" },
} });
const ios = args.platform === "ios";
if (!ios && args.platform !== "android") throw new Error("--platform is ios or android");
const ID = "dev.ouo.golden";
const appDir = path.join(here, "app");
const uiTests = path.join(here, "ui-tests");
const APK = path.join(appDir, "build/app/outputs/flutter-apk/app-release.apk");
const APP = path.join(appDir, "build/ios/iphonesimulator/Runner.app");
const run = (cmd, a, cwd = here) => execFileSync(cmd, a, { cwd, stdio: "inherit" });

if (args.build || args["build-only"]) {
  rmSync(path.join(appDir, args.platform), { recursive: true, force: true });
  run("flutter", ["create", "--no-pub", "--platforms", args.platform, "--org", "dev.ouo", "--project-name", "golden", "."], appDir);
  rmSync(path.join(appDir, "test"), { recursive: true, force: true });
  if (ios) {
    const plist = path.join(appDir, "ios/Runner/Info.plist");
    run("plutil", ["-replace", "NSAppTransportSecurity", "-json", '{"NSAllowsLocalNetworking":true}', plist]);
    const project = path.join(appDir, "ios/Runner.xcodeproj/project.pbxproj"); // the template of Flutter 3.35 starts at iOS 13
    writeFileSync(project, readFileSync(project, "utf8").replaceAll("IPHONEOS_DEPLOYMENT_TARGET = 13.0", "IPHONEOS_DEPLOYMENT_TARGET = 15.0"));
    run("flutter", ["build", "ios", "--simulator", "--debug"], appDir);
    run("xcodegen", ["generate", "--quiet"], uiTests);
    run("xcodebuild", ["build-for-testing", "-quiet", "-project", "Journey.xcodeproj", "-scheme", "Journey", "-destination", "generic/platform=iOS Simulator", "-derivedDataPath", "build", "ARCHS=arm64"], uiTests);
  } else {
    const manifest = path.join(appDir, "android/app/src/main/AndroidManifest.xml");
    writeFileSync(manifest, readFileSync(manifest, "utf8").replace("<application", '<uses-permission android:name="android.permission.INTERNET"/>\n    <application android:usesCleartextTraffic="true"'));
    // Gradle downloads the NDK of the Flutter template (2 GB) when it is not there; any does here.
    if (args.ndk) {
      const gradle = path.join(appDir, "android/app/build.gradle.kts");
      writeFileSync(gradle, readFileSync(gradle, "utf8").replace("flutter.ndkVersion", `"${args.ndk}"`));
    }
    copyFileSync(path.join(here, "template/MainActivity.kt"), path.join(appDir, "android/app/src/main/kotlin/dev/ouo/golden/MainActivity.kt"));
    run("flutter", ["build", "apk", "--release", "--target-platform", "android-arm64", "--obfuscate", "--split-debug-info=build/symbols"], appDir);
  }
  if (args["build-only"]) process.exit(0);
}
if (!args.device) throw new Error("--device is needed: another session's device may be running");

const RUN = args.run ?? randomBytes(4).toString("hex");
const OUT = args.out ?? mkdtempSync(path.join(tmpdir(), "ouo-conformance-"));
mkdirSync(OUT, { recursive: true });
const TOKEN = process.env.OUO_PROJECT_TOKEN ?? "pt_dev_demo_0000000000000000";
const FILES = `/sdcard/Android/data/${ID}/files`;
const ADB = process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, "platform-tools/adb") : "adb";
const quiet = { encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] };
const simctl = (a, env = {}) => execFileSync("xcrun", ["simctl", ...a], { ...quiet, env: { ...process.env, ...env } });
const adb = (...a) => execFileSync(ADB, ["-s", args.device, ...a], quiet);
const sh = (cmd) => adb("shell", cmd);
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
const mode = async (m) => {
  const r = await fetch(`http://127.0.0.1:${args.port}/__control/${m}`, { method: "POST" });
  if (!r.ok) throw new Error(`proxy mode ${m}: ${r.status}`);
};
const config = (scenario, relaunch) => JSON.stringify({ scenario, relaunch, run: RUN, token: TOKEN, out: OUT, proxy: `http://${ios ? "localhost" : "10.0.2.2"}:${args.port}` });

/** What a scenario needs from a device. */
const device = ios
  ? {
      prepare() {},
      reset() {
        try { simctl(["uninstall", args.device, ID]); } catch { /* was not there */ }
        simctl(["install", args.device, APP]);
      },
      /** Starts the app, or brings it back; its process id. */
      launch: (scenario, relaunch = false) => Number(simctl(["launch", args.device, ID], { SIMCTL_CHILD_GOLDEN: config(scenario, relaunch) }).split(":").pop()),
      screenshot: (file) => simctl(["io", args.device, "screenshot", file]),
      home: () => simctl(["launch", args.device, "com.apple.Preferences"]),
      stop: () => simctl(["terminate", args.device, ID]),
      memoryWarning: () => simctl(["spawn", args.device, "notifyutil", "-p", "UISimulatedMemoryWarningNotification"]),
      // The processes of a simulator are the Mac's; this one was started here.
      kill: (pid) => process.kill(pid, "SIGKILL"),
      crashedAt: (s) => readFileSync(path.join(OUT, `crash_at_${s}`), "utf8"),
      async journey() {
        const products = path.join(uiTests, "build/Build/Products");
        const plan = readdirSync(products).find((f) => f.endsWith(".xctestrun"));
        await new Promise((done, fail) => spawn("xcodebuild", ["test-without-building", "-quiet", "-xctestrun", path.join(products, plan), "-destination", `id=${args.device}`, "-resultBundlePath", path.join(OUT, "journey.xcresult")],
          { env: { ...process.env, TEST_RUNNER_GOLDEN: config("journey", false) }, stdio: "inherit" })
          .on("exit", (code) => (code === 0 ? done() : fail(new Error(`journey: xcodebuild exit ${code}`)))));
      },
    }
  : {
      prepare() {
        adb("root");
        adb("wait-for-device");
        adb("install", "-r", "-t", APK);
        sh("settings put global hide_error_dialogs 1");
      },
      reset: () => sh(`pm clear ${ID}`),
      launch(scenario, relaunch = false) {
        writeFileSync(path.join(OUT, "launch.json"), config(scenario, relaunch));
        sh(`mkdir -p ${FILES}`);
        adb("push", path.join(OUT, "launch.json"), `${FILES}/launch.json`);
        sh(`chmod -R 777 ${path.dirname(FILES)}`);
        sh(`am start -W -n ${ID}/.MainActivity`);
      },
      screenshot(file) {
        sh("screencap -p /data/local/tmp/ouo-golden.png");
        adb("pull", "/data/local/tmp/ouo-golden.png", file);
        sh("rm /data/local/tmp/ouo-golden.png");
      },
      home: () => sh("input keyevent HOME"),
      stop: () => sh(`am force-stop ${ID}`),
      memoryWarning() {},
      kill: () => sh(`kill -9 $(pidof ${ID})`),
      crashedAt: (s) => sh(`cat ${FILES}/crash_at_${s}`),
      async journey() {
        const at = async (name) => {
          for (let last, i = 0; i < 40; i++, await sleep(0.7)) {
            const p = JSON.parse(sh(`cat ${FILES}/places.json 2>/dev/null || echo {}`))[name];
            if (p && String(p) === last) return p; // twice the same: the transition is over
            last = String(p);
          }
          throw new Error(`no ${name} on the screen`);
        };
        this.launch("journey");
        await sleep(4);
        sh(`input tap ${(await at("open-products")).join(" ")}`);
        await sleep(3);
        const p = (await at("product-1")).join(" ");
        sh(`input swipe ${p} ${p} 900`);
        await sleep(3);
        const [x, y] = await at("cart-items");
        sh(`input swipe ${x} ${y + 200} ${x} ${y - 200} 300`);
        await sleep(1);
        sh(`input tap ${(await at("finish")).join(" ")}`);
        await sleep(7);
        await end();
      },
    };

async function end() {
  device.home();
  await sleep(4);
  device.stop();
}
const relaunch = async (scenario) => {
  device.launch(scenario, true);
  await sleep(8);
  await end();
};
const SCENARIOS = {
  journey: () => device.journey(),
  async rotate() {
    device.launch("rotate");
    await sleep(5);
    device.home();
    await sleep(80); // a busy machine takes seconds to put the app in the background
    device.launch("rotate");
    await sleep(5);
    await end();
  },
  async crash() {
    device.launch("crash");
    await sleep(7);
    await relaunch("crash");
  },
  async "early-crash"() {
    device.launch("early-crash");
    await sleep(5);
    await relaunch("early-crash");
  },
  async hang() {
    device.launch("hang");
    await sleep(12);
    await end();
  },
  async kill() {
    const pid = device.launch("kill");
    await sleep(8);
    device.memoryWarning();
    await sleep(1.5);
    device.kill(pid);
    await sleep(2);
    await relaunch("kill");
  },
  async offline() {
    await mode("offline");
    device.launch("offline");
    await sleep(5);
    await end();
    await mode("pass");
    await relaunch("offline");
  },
  async reject() {
    await mode("c11.3");
    device.launch("reject");
    await sleep(17);
    await end();
    await mode("pass");
  },
};

/** Not in the shared contract: what moves is masked too. The app scrolls and changes pages by itself. */
const MOVING = {
  async masking() {
    device.launch("masking");
    // What the screen itself shows: the search below must be able to find each colour.
    await sleep(3.5);
    const shot = path.join(OUT, "unmasked.png");
    device.screenshot(shot);
    const seen = look(shot, nothing());
    console.log(`unmasked screenshot: ${JSON.stringify(seen)}`);
    if (Object.values(seen).includes(0)) throw new Error("the colours to look for are not on the screen");
    await sleep(50);
    await end();
  },
};

/** Counts, into [seen], the pixels in the colours of Home's text, input, image and web view. */
function look(file, seen) {
  execFileSync("sips", ["-s", "format", "bmp", file, "--out", `${file}.bmp`], quiet);
  const bmp = readFileSync(`${file}.bmp`);
  const start = bmp.readUInt32LE(10), width = bmp.readInt32LE(18), height = Math.abs(bmp.readInt32LE(22)), size = bmp.readUInt16LE(28) / 8;
  const row = Math.ceil((width * size) / 4) * 4;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [b, g, r] = bmp.subarray(start + y * row + x * size);
    if (r > g + 60 && b > g + 60) seen.text++;
    else if (r > g + 60 && r > b + 60) seen.inputs++;
    else if (g > r + 60 && g > b + 60) seen.images++;
    else if (b > r + 60 && b > g + 60) seen.web_views++;
  }
  rmSync(`${file}.bmp`);
  return seen;
}
const nothing = () => ({ text: 0, inputs: 0, images: 0, web_views: 0 });

/** Looks for the colours of the text, input, image and web view in every picture of a scenario (C8.2). */
async function masking(scenario, least = 1) {
  const get = async (p) => {
    const r = await fetch(`${process.env.OUO_MUNINN_URL}/api/v1/projects/demo${p}`, { headers: { authorization: `Bearer ${process.env.OUO_MUNINN_READ_TOKEN ?? "mrt_dev_0000000000000000"}` } });
    if (!r.ok) throw new Error(`${p}: ${r.status}`);
    return r;
  };
  const url = new URL("/loki/api/v1/query_range", process.env.OUO_LOKI_URL);
  url.search = new URLSearchParams({ query: `{ouo_project_id="demo",service_name="conformance-flutter-${RUN}"} | event_name="session.start" | service_version="${scenario}"`, start: `${(Date.now() - 3600_000) * 1e6}`, limit: "1" });
  let session;
  for (let i = 0; i < 20 && !session; i++) {
    session = (await (await fetch(url)).json()).data?.result?.[0]?.stream?.session_id;
    if (!session) await sleep(2);
  }
  const base = `/sessions/${session}/replays`;
  const list = await (await get(base)).json();
  const replay = `${base}/${(list.replays ?? list)[0].replay_id}`;
  const lines = [];
  for (const st of (await (await get(replay)).json()).streams) for (const c of st.chunks) lines.push(...(await (await get(`${replay}/streams/${st.stream_id}/chunks/${c.sequence}`)).text()).split("\n").filter(Boolean).map((l) => JSON.parse(l)));
  const seen = nothing();
  const pictures = lines.flatMap((l) => (l.jpeg ? [l.jpeg] : (l.patches ?? []).map((p) => p.jpeg)));
  if (pictures.length < least) throw new Error(`${pictures.length} pictures of ${scenario}, want ${least} or more to say anything`);
  pictures.forEach((jpeg, i) => {
    const file = path.join(OUT, `${scenario}-${i}.jpg`);
    writeFileSync(file, Buffer.from(jpeg, "base64"));
    look(file, seen);
  });
  console.log(`${scenario}: ${pictures.length} pictures, readable pixels ${JSON.stringify(seen)}`);
  return Object.fromEntries(Object.entries(seen).map(([k, n]) => [k, n === 0]));
}

const names = args.only?.split(",") ?? [...Object.keys(SCENARIOS), "masking"];
const proxy = spawn(process.execPath, [path.join(args.shared, "proxy.mjs"), "--run", RUN, "--log", path.join(OUT, "requests.jsonl"), "--port", args.port], { stdio: ["ignore", "ignore", "inherit"] });
const observed = { crash_at: {}, skipped: {} };
try {
  await sleep(1);
  if (proxy.exitCode !== null) throw new Error(`the proxy did not start on port ${args.port}`);
  device.prepare();
  for (const s of names) {
    console.log(`${new Date().toISOString().slice(11, 19)} ${s}`);
    device.reset();
    await { ...SCENARIOS, ...MOVING }[s]();
    if (s.endsWith("crash")) observed.crash_at[s] = Number(device.crashedAt(s));
  }
} finally {
  proxy.kill();
}
if (names.includes("journey")) observed.masking = await masking("journey");
if (names.includes("masking")) {
  const moving = await masking("masking", 20);
  if (Object.values(moving).includes(false)) throw new Error("something readable while the screen moved");
}
writeFileSync(path.join(OUT, "observed.json"), JSON.stringify(observed, null, 2));
console.log(`run ${RUN}, files in ${OUT}`);
const check = spawn(process.execPath, [path.join(args.shared, "check.mjs"), "--platform", "flutter", "--run", RUN, "--observed", path.join(OUT, "observed.json"),
  "--proxy-log", path.join(OUT, "requests.jsonl"), "--out", path.join(OUT, "result.json"), ...(args.check ? ["--only", args.check] : [])], { stdio: "inherit" });
check.on("exit", (code) => process.exit(code ?? 1));
