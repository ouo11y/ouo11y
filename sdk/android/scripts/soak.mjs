// Uses the minified sample for a while with replay on, the collector failing part of the time, and
// asserts that nothing grows: memory, threads, open files, the SDK's folder. Fails on a crash or an ANR.
//
//   node scripts/soak.mjs --serial emulator-5590 [--minutes 20] [--out soak.json]
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import { loadavg, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({ options: { serial: { type: "string" }, minutes: { type: "string", default: "20" }, out: { type: "string" } } });
if (!args.serial) throw new Error("--serial is needed");
const APP = "dev.ouo.sample";
const PORT = 18330;
const ADB = process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, "platform-tools/adb") : "adb";
const adb = (...a) => execFileSync(ADB, ["-s", args.serial, ...a], { encoding: "utf8", timeout: 60_000, maxBuffer: 256 << 20, stdio: ["ignore", "pipe", "pipe"] });
const sh = (c) => adb("shell", c);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Good, down, slow and refusing in turn, a minute each.
const began = Date.now();
const count = { requests: 0, bytes: 0, refused: 0 };
const server = http.createServer((req, res) => {
  const phase = Math.floor((Date.now() - began) / 60_000) % 4;
  if (phase === 1) return req.socket.destroy();
  req.on("data", (d) => { count.bytes += d.length; });
  req.on("end", () => {
    count.requests++;
    if (phase === 3) count.refused++;
    setTimeout(() => { res.writeHead(phase === 3 ? 503 : 200, phase === 3 ? { "retry-after": "5" } : {}); res.end(); }, phase === 2 ? 4000 : 0);
  });
}).listen(PORT, "127.0.0.1");

adb("root");
adb("wait-for-device");
adb("install", "-r", path.join(path.dirname(fileURLToPath(import.meta.url)), "../sample/build/outputs/apk/with/release/sample-with-release.apk"));
sh(`pm clear ${APP}; mkdir -p /sdcard/Android/data/${APP}/files`);
const file = path.join(mkdtempSync(path.join(tmpdir(), "ouo-soak-")), "launch.properties");
writeFileSync(file, `endpoint=http://10.0.2.2:${PORT}\nscenario=none\n`);
adb("push", file, `/sdcard/Android/data/${APP}/files/launch.properties`);
sh("logcat -c");
sh(`am start -W -n ${APP}/.HomeActivity`);
const running = () => sh(`pidof ${APP} || true`).trim();
const pid = running();

const samples = [];
const sample = () => {
  const mem = sh(`dumpsys meminfo ${APP}`);
  samples.push({
    minute: +((Date.now() - began) / 60_000).toFixed(1),
    host_load: +loadavg()[0].toFixed(1),
    pss_kb: +/TOTAL PSS:\s+(\d+)/.exec(mem)[1],
    java_kb: +/Java Heap:\s+(\d+)/.exec(mem)[1],
    views: +/Views:\s+(\d+)/.exec(mem)[1],
    activities: +/Activities:\s+(\d+)/.exec(mem)[1],
    threads: +sh(`ls /proc/${pid}/task | wc -l`),
    fds: +sh(`ls /proc/${pid}/fd | wc -l`),
    disk_kb: +sh(`du -sk /data/data/${APP}/no_backup/ouo | cut -f1`),
  });
  console.log(JSON.stringify(samples.at(-1)));
};
const end = began + +args.minutes * 60_000;
let round = 0;
// A process that died is started again by the next round: what it holds says nothing about the first.
while (Date.now() < end && running() === pid) {
  // Screens, scrolls, taps, rotation, and now and then the background.
  sh(`am start -n ${APP}/.ScrollActivity; for i in 1 2 3 4 5 6; do input swipe 540 1800 540 500 200; done; input tap 500 900; input keyevent BACK`);
  sh(`am start -n ${APP}/.HomeActivity; for i in 1 2 3 4 5; do input tap 540 700; done`);
  sh(`settings put system accelerometer_rotation 0; settings put system user_rotation ${round % 2}`);
  if (round % 5 === 4) { sh("input keyevent HOME"); await sleep(3000); }
  if (round % 4 === 0 && running() === pid) sample();
  round++;
}
sh("settings put system user_rotation 0");
const same = running() === pid;
if (same) sample();
const minutes = +((Date.now() - began) / 60_000).toFixed(1);
server.close();
server.closeAllConnections();
const errors = sh("logcat -d -b crash,main,system | grep -E 'FATAL EXCEPTION|ANR in dev.ouo' || true").split("\n").filter((l) => /FATAL EXCEPTION|ANR in dev\.ouo/.test(l));
const third = Math.max(1, Math.floor(samples.length / 3));
const mean = (v, k) => v.reduce((s, x) => s + x[k], 0) / v.length;
const middle = samples.slice(third, 2 * third);
const last = samples.slice(-third);
const growth = Object.fromEntries(["pss_kb", "java_kb", "views", "threads", "fds"].map((k) => [k, +(mean(last, k) / mean(middle, k)).toFixed(2)]));
const ok = same && !errors.length && growth.pss_kb < 1.15 && growth.threads < 1.15 && growth.fds < 1.15 && Math.max(...samples.map((s) => s.disk_kb)) < 80 * 1024;
console.log(JSON.stringify({ ok, same_process: same, errors, last_third_over_middle: growth, rounds: round, ...count }, null, 2));
if (args.out) writeFileSync(args.out, JSON.stringify({ ok, minutes, rounds: round, same_process: same, errors, growth, collector: count, samples }, null, 2));
process.exit(ok ? 0 : 1);
