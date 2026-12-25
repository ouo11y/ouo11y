// What the SDK costs an Android app: the same app built without it and with it, in release, on an
// emulator. Three cases (off, on, on with replay), interleaved, so a busy machine hurts all three.
//
//   node bench.mjs --build --work <empty dir> [--ndk <installed version>]
//   node bench.mjs --device emulator-5554 --work <that dir> [--starts 12] [--rounds 4] [--out result.json]
//   node bench.mjs --device emulator-5554 --work <that dir> --soak 30       minutes, memory every 30 s
//
// Emulator numbers: compare the cases with each other; none of them is a phone's.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({ options: {
  build: { type: "boolean" }, work: { type: "string" }, ndk: { type: "string" }, device: { type: "string" }, out: { type: "string" },
  starts: { type: "string", default: "12" }, rounds: { type: "string", default: "4" }, port: { type: "string", default: "18428" }, soak: { type: "string" },
} });
const id = (v) => `dev.bench${v}.bench`;
const apk = (v) => path.join(args.work, v, "build/app/outputs/flutter-apk/app-release.apk");

if (args.build) {
  for (const v of ["off", "on"]) {
    const dir = path.join(args.work, v);
    mkdirSync(path.join(dir, "lib"), { recursive: true });
    const flutter = (...a) => execFileSync("flutter", a, { cwd: dir, stdio: "inherit" });
    if (!existsSync(path.join(dir, "android"))) flutter("create", "--no-pub", "--platforms", "android", "--org", `dev.bench${v}`, "--project-name", "bench", ".");
    writeFileSync(path.join(dir, "pubspec.yaml"), `name: bench\npublish_to: none\nversion: 1.0.0+1\nenvironment:\n  sdk: ^3.9.0\ndependencies:\n  flutter:\n    sdk: flutter\n${v === "on" ? `  ouo11y_flutter:\n    path: ${path.resolve(here, "../../../../sdk/flutter")}\n` : ""}flutter:\n  uses-material-design: true\n`);
    cpSync(path.join(here, "app/main.dart"), path.join(dir, "lib/main.dart"));
    cpSync(path.join(here, `app/sdk_${v}.dart`), path.join(dir, "lib/sdk.dart"));
    const manifest = path.join(dir, "android/app/src/main/AndroidManifest.xml");
    const xml = readFileSync(manifest, "utf8");
    if (!xml.includes("INTERNET")) writeFileSync(manifest, xml.replace("<application", '<uses-permission android:name="android.permission.INTERNET"/>\n    <application android:usesCleartextTraffic="true"'));
    if (args.ndk) {
      const gradle = path.join(dir, "android/app/build.gradle.kts");
      writeFileSync(gradle, readFileSync(gradle, "utf8").replace("flutter.ndkVersion", `"${args.ndk}"`));
    }
    flutter("build", "apk", "--release", "--target-platform", "android-arm64", "--obfuscate", "--split-debug-info=build/symbols");
  }
  process.exit(0);
}

const ADB = process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, "platform-tools/adb") : "adb";
const adb = (...a) => execFileSync(ADB, ["-s", args.device, ...a], { encoding: "utf8", timeout: 60_000 });
const sh = (c) => adb("shell", c);
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
const median = (a) => quantile([...a].sort((x, y) => x - y), 0.5);

let bytes = 0, requests = 0;
const server = http.createServer((req, res) => {
  requests++;
  req.on("data", (d) => (bytes += d.length));
  req.on("end", () => res.writeHead(200, { "content-type": "application/json" }).end("{}"));
}).listen(Number(args.port), "127.0.0.1");

const CASES = { off: { v: "off" }, on: { v: "on" }, replay: { v: "on", replay: true } };
const start = (c, scroll, soak = false) => {
  const files = `/sdcard/Android/data/${id(c.v)}/files`;
  const cfg = path.join(args.work, "launch.json");
  writeFileSync(cfg, JSON.stringify({ endpoint: `http://10.0.2.2:${args.port}`, replay: !!c.replay, scroll, soak }));
  sh(`am force-stop ${id(c.v)}; mkdir -p ${files}; rm -f ${files}/result.json`);
  adb("push", cfg, `${files}/launch.json`);
  sh(`chmod -R 777 ${path.dirname(files)}`);
  return Number(/TotalTime: (\d+)/.exec(sh(`am start -W -n ${id(c.v)}/.MainActivity`))?.[1]);
};

adb("root");
adb("wait-for-device");
for (const v of ["off", "on"]) adb("install", "-r", apk(v));
const pss = (v) => Number(/TOTAL PSS:\s+(\d+)/.exec(sh(`dumpsys meminfo ${id(v)}`))?.[1]) * 1024;
if (args.soak) {
  // Off first and as long: a list that scrolls grows by itself, and only the difference is the SDK's.
  const result = {};
  for (const k of ["off", "replay"]) {
    const { v } = CASES[k];
    start(CASES[k], false, true);
    const pid = sh(`pidof ${id(v)}`).trim();
    const mb = [], from = requests, sent = bytes;
    for (const end = Date.now() + Number(args.soak) * 60_000; Date.now() < end; ) {
      await sleep(30);
      mb.push(Math.round(pss(v) / 104857.6) / 10);
    }
    result[k] = { same_process: sh(`pidof ${id(v)} || true`).trim() === pid, pss_mb: mb, threads: Number(sh(`ls /proc/${pid}/task | wc -l`)), open_files: Number(sh(`ls /proc/${pid}/fd | wc -l`)), disk_kb: Number(sh(`du -sk /data/data/${id(v)}`).split("\t")[0]), requests: requests - from, sent_kb: Math.round((bytes - sent) / 1024) };
    sh(`am force-stop ${id(v)}`);
  }
  server.close();
  server.closeAllConnections();
  console.log(JSON.stringify(result));
  if (args.out) writeFileSync(args.out, JSON.stringify(result, null, 2));
  process.exit(0);
}
const out = Object.fromEntries(Object.keys(CASES).map((k) => [k, { start_ms: [], init_us: [], build: [], raster: [], rss: [], pss: [], bytes: [] }]));
for (let i = -1; i < Number(args.starts); i++) {
  for (const [k, c] of Object.entries(CASES)) {
    const ms = start(c, false);
    if (i >= 0) out[k].start_ms.push(ms); // the first of each warms the disk
    await sleep(0.8);
  }
}
for (let i = 0; i < Number(args.rounds); i++) {
  for (const [k, c] of Object.entries(CASES)) {
    bytes = 0;
    start(c, true);
    await sleep(14.5);
    const r = JSON.parse(sh(`cat /sdcard/Android/data/${id(c.v)}/files/result.json`));
    out[k].init_us.push(r.init_us);
    out[k].build.push(...r.build_us);
    out[k].raster.push(...r.raster_us);
    out[k].rss.push(r.rss);
    out[k].pss.push(pss(c.v));
    sh("input keyevent HOME");
    await sleep(1.5);
    out[k].bytes.push(bytes);
    sh(`am force-stop ${id(c.v)}`);
  }
}
server.close();
server.closeAllConnections();
const ms = (us) => Math.round(us / 10) / 100;
const mb = (b) => Math.round(b / 104857.6) / 10;
const result = { apk_mb: { off: mb(statSync(apk("off")).size), on: mb(statSync(apk("on")).size) } };
for (const [k, r] of Object.entries(out)) {
  for (const f of ["build", "raster"]) r[f].sort((a, b) => a - b);
  result[k] = {
    start_ms: { median: median(r.start_ms), all: r.start_ms }, init_ms: ms(median(r.init_us)), frames: r.build.length,
    build_ms: { p50: ms(quantile(r.build, 0.5)), p90: ms(quantile(r.build, 0.9)), p99: ms(quantile(r.build, 0.99)), p995: ms(quantile(r.build, 0.995)) },
    raster_ms: { p50: ms(quantile(r.raster, 0.5)), p90: ms(quantile(r.raster, 0.9)), p99: ms(quantile(r.raster, 0.99)) },
    over_16ms: r.build.filter((v) => v > 16667).length + r.raster.filter((v) => v > 16667).length,
    rss_mb: mb(median(r.rss)), pss_mb: mb(median(r.pss)), sent_kb: Math.round(median(r.bytes) / 1024),
  };
}
console.log(JSON.stringify(result, null, 2));
if (args.out) writeFileSync(args.out, JSON.stringify(result, null, 2));
