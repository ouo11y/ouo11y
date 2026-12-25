// What the SDK costs an app: the minified sample without it, with it, and with replay on, taken in
// turns on one emulator so a busy host hits all three alike.
//
//   ./gradlew :sample:assembleRelease
//   node scripts/overhead.mjs --serial emulator-5590 [--starts 15] [--scrolls 3] [--compile speed|store] [--out overhead.json]
//
// `speed`: compiled whole, as after an idle night. `store`: only what the baseline profile names, as
// right after an install from Play.
//
// An emulator shows the difference between two builds, not what a phone would measure.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { loadavg, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({ options: { serial: { type: "string" }, starts: { type: "string", default: "15" }, scrolls: { type: "string", default: "3" }, compile: { type: "string", default: "speed" }, out: { type: "string" } } });
if (!args.serial) throw new Error("--serial is needed");
const apks = path.join(path.dirname(fileURLToPath(import.meta.url)), "../sample/build/outputs/apk");
const ADB = process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, "platform-tools/adb") : "adb";
const adb = (...a) => execFileSync(ADB, ["-s", args.serial, ...a], { encoding: "utf8", timeout: 60_000, maxBuffer: 256 << 20, stdio: ["ignore", "pipe", "pipe"] });
const sh = (c) => adb("shell", c);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (v) => { const s = [...v].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Other jobs on the host slow one variant and not the next: every measurement waits for a calm minute, and the load is kept beside the result. */
const MAX_LOAD = 15;
const load = [];
async function calm() {
  for (let i = 0; loadavg()[0] >= MAX_LOAD; i++) {
    if (i === 60) throw new Error(`the load stayed over ${MAX_LOAD} for 10 minutes`);
    await sleep(10_000);
  }
  load.push(+loadavg()[0].toFixed(1));
}

const PORT = 18329;
let sent = { requests: 0, bytes: 0 };
const sink = http.createServer((req, res) => {
  req.on("data", (d) => { sent.bytes += d.length; });
  req.on("end", () => { sent.requests++; res.writeHead(200, { "content-type": "application/x-protobuf" }); res.end(); });
}).listen(PORT, "127.0.0.1");

const VARIANTS = [
  { name: "without", app: "dev.ouo.sample.without", apk: "without/release/sample-without-release.apk", replay: false },
  { name: "with", app: "dev.ouo.sample", apk: "with/release/sample-with-release.apk", replay: false },
  { name: "with replay", app: "dev.ouo.sample", apk: "with/release/sample-with-release.apk", replay: true },
];
const tmp = path.join(mkdtempSync(path.join(tmpdir(), "ouo-overhead-")), "launch.properties");
const results = Object.fromEntries(VARIANTS.map((v) => [v.name, { start_ms: [], sdk_start_us: [], frame_p50_ms: [], frame_p90_ms: [], frame_p99_ms: [], janky_pct: [], cpu_ms: [], pss_kb: [], bytes: [], requests: [] }]));

function configure(v) {
  const files = `/sdcard/Android/data/${v.app}/files`;
  writeFileSync(tmp, `endpoint=http://10.0.2.2:${PORT}\nscenario=none\nreplay=${v.replay}\n`);
  sh(`am force-stop ${v.app}; mkdir -p ${files}`);
  adb("push", tmp, `${files}/launch.properties`);
}

async function start(v, r) {
  configure(v);
  sh("logcat -c");
  await sleep(400);
  const total = /TotalTime: (\d+)/.exec(sh(`am start -W -n ${v.app}/dev.ouo.sample.HomeActivity`));
  if (total) r.start_ms.push(+total[1]);
  const took = /telemetry.start took (\d+) us/.exec(sh("logcat -d -s sample"));
  if (took) r.sdk_start_us.push(+took[1]);
  sh(`am force-stop ${v.app}`);
}

/** User and system time of the process, in ms (the kernel counts in 10 ms ticks). */
const cpu = (pid) => { const f = sh(`cat /proc/${pid}/stat`).split(") ")[1].split(" "); return (+f[11] + +f[12]) * 10; };

async function scroll(v, r) {
  configure(v);
  sh(`am start -W -n ${v.app}/dev.ouo.sample.ScrollActivity`);
  await sleep(2000);
  const pid = sh(`pidof ${v.app}`).trim();
  sh(`dumpsys gfxinfo ${v.app} reset`);
  sent = { requests: 0, bytes: 0 };
  const before = cpu(pid);
  sh("for i in 1 2 3 4 5 6 7 8 9 10; do input swipe 540 1800 540 500 250; done");
  await sleep(1000);
  r.cpu_ms.push(cpu(pid) - before);
  const g = sh(`dumpsys gfxinfo ${v.app}`);
  for (const p of [50, 90, 99]) r[`frame_p${p}_ms`].push(+new RegExp(`\\n${p}th percentile: (\\d+)ms`).exec(g)[1]);
  r.janky_pct.push(+/Janky frames: \d+ \(([\d.]+)%\)/.exec(g)[1]);
  r.pss_kb.push(+/TOTAL PSS:\s+(\d+)/.exec(sh(`dumpsys meminfo ${v.app}`))[1]);
  // What is queued leaves in the background.
  sh("input keyevent HOME");
  await sleep(2000);
  r.bytes.push(sent.bytes);
  r.requests.push(sent.requests);
  sh(`am force-stop ${v.app}`);
}

const sdk = +sh("getprop ro.build.version.sdk");
for (const v of VARIANTS.slice(0, 2)) {
  const apk = path.join(apks, v.apk);
  if (args.compile === "store") {
    // Play sends the profile next to the APK, under the same name: folder 1 is for API 28 to 30, 0 from 31.
    const profile = path.join(path.dirname(apk), "baselineProfiles", sdk >= 31 ? "0" : "1", path.basename(apk).replace(/apk$/, "dm"));
    const dir = path.dirname(tmp);
    const files = [apk, profile].filter(existsSync).map((f) => { const to = path.join(dir, path.basename(f)); copyFileSync(f, to); return to; });
    try { adb("uninstall", v.app); } catch { /* not installed */ }
    adb("install-multiple", "-r", ...files);
  } else {
    adb("install", "-r", apk);
    sh(`cmd package compile -m speed -f ${v.app}`);
  }
}
const order = (i) => VARIANTS.map((_, k) => VARIANTS[(k + i) % VARIANTS.length]);
for (let i = 0; i < +args.starts; i++) for (const v of order(i)) { await calm(); await start(v, results[v.name]); }
for (let i = 0; i < +args.scrolls; i++) for (const v of order(i)) { await calm(); await scroll(v, results[v.name]); }
sink.close();

const summary = Object.fromEntries(VARIANTS.map((v) => [v.name, { apk_bytes: statSync(path.join(apks, v.apk)).size, ...Object.fromEntries(Object.entries(results[v.name]).map(([k, x]) => [k, x.length ? median(x) : null])) }]));
console.table(summary);
console.log(`load of the host: ${Math.min(...load)} to ${Math.max(...load)}`);
if (args.out) writeFileSync(args.out, JSON.stringify({ taken: new Date().toISOString(), compile: args.compile, starts: +args.starts, scrolls: +args.scrolls, load: [Math.min(...load), Math.max(...load)], summary, results }, null, 2));
