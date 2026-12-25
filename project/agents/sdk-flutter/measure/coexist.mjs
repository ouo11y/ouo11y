// ouo next to sentry_flutter and firebase_crashlytics in one release build, on an Android emulator:
// every SDK must see every Dart error and the native crash, whichever starts first.
//
//   node coexist.mjs --build --work <empty dir> [--ndk <installed version>]
//   node coexist.mjs --device emulator-5554 --work <that dir>
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";

const here = path.dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({ options: { build: { type: "boolean" }, work: { type: "string" }, ndk: { type: "string" }, device: { type: "string" }, port: { type: "string", default: "18528" } } });
const ID = "dev.coexist.coexist";
const dir = path.join(args.work, "app");
if (args.build) {
  mkdirSync(path.join(dir, "lib"), { recursive: true });
  const flutter = (...a) => execFileSync("flutter", a, { cwd: dir, stdio: "inherit" });
  if (!existsSync(path.join(dir, "android"))) flutter("create", "--no-pub", "--platforms", "android", "--org", "dev.coexist", "--project-name", "coexist", ".");
  writeFileSync(path.join(dir, "pubspec.yaml"), `name: coexist\npublish_to: none\nversion: 1.0.0+1\nenvironment:\n  sdk: ^3.12.0\ndependencies:\n  flutter:\n    sdk: flutter\n  sentry_flutter: ^10.10.0\n  firebase_core: ^5.3.0\n  firebase_crashlytics: ^6.2.0\n  ouo11y_flutter:\n    path: ${path.resolve(here, "../../../../sdk/flutter")}\nflutter:\n  uses-material-design: true\n`);
  cpSync(path.join(here, "coexist/main.dart"), path.join(dir, "lib/main.dart"));
  const android = path.join(dir, "android/app/src/main");
  const activity = readFileSync(path.join(here, "../../../../tests/e2e/mobile-conformance/flutter/template/MainActivity.kt"), "utf8");
  writeFileSync(path.join(android, "kotlin/dev/coexist/coexist/MainActivity.kt"), activity.replace("package dev.ouo.golden", "package dev.coexist.coexist"));
  const manifest = path.join(android, "AndroidManifest.xml");
  const xml = readFileSync(manifest, "utf8");
  if (!xml.includes("INTERNET")) writeFileSync(manifest, xml.replace("<application", '<uses-permission android:name="android.permission.INTERNET"/>\n    <application android:usesCleartextTraffic="true"'));
  // Crashlytics refuses to start without the id its Gradle plugin would have written.
  mkdirSync(path.join(android, "res/values"), { recursive: true });
  writeFileSync(path.join(android, "res/values/crashlytics.xml"), '<resources><string name="com.google.firebase.crashlytics.mapping_file_id" translatable="false">00000000000000000000000000000000</string></resources>\n');
  const gradle = path.join(dir, "android/app/build.gradle.kts");
  let g = readFileSync(gradle, "utf8").replace("flutter.minSdkVersion", "24");
  if (args.ndk) g = g.replace("flutter.ndkVersion", `"${args.ndk}"`);
  writeFileSync(gradle, g);
  flutter("build", "apk", "--release", "--target-platform", "android-arm64");
  process.exit(0);
}

const ADB = process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, "platform-tools/adb") : "adb";
const adb = (...a) => execFileSync(ADB, ["-s", args.device, ...a], { encoding: "utf8", timeout: 60_000 });
const sh = (c) => adb("shell", c);
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
let got = { ouo: "", sentry: "" };
const server = http.createServer((req, res) => {
  const parts = [];
  req.on("data", (d) => parts.push(d));
  req.on("end", () => {
    let body = Buffer.concat(parts);
    if (body[0] === 0x1f && body[1] === 0x8b) body = gunzipSync(body);
    got[req.url.includes("/envelope") ? "sentry" : "ouo"] += body.toString("latin1");
    res.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
}).listen(Number(args.port), "127.0.0.1");

const files = `/sdcard/Android/data/${ID}/files`;
const start = (order, play) => {
  const cfg = path.join(args.work, "launch.json");
  writeFileSync(cfg, JSON.stringify({ order, play, ouo: `http://10.0.2.2:${args.port}`, sentry: `http://abc@10.0.2.2:${args.port}/1` }));
  sh(`mkdir -p ${files}`);
  adb("push", cfg, `${files}/launch.json`);
  sh(`chmod -R 777 ${path.dirname(files)}`);
  sh(`am start -W -n ${ID}/.MainActivity`);
};
let failed = 0;
const check = (what, ok) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };
adb("root");
adb("wait-for-device");
adb("install", "-r", path.join(dir, "build/app/outputs/flutter-apk/app-release.apk"));
for (const order of ["ouo-first", "ouo-last"]) {
  got = { ouo: "", sentry: "" };
  sh(`pm clear ${ID}`);
  start(order, true);
  await sleep(13);
  const seen = JSON.parse(sh(`cat ${files}/seen.json`));
  const crashFile = sh(`find /data/data/${ID}/files -path '*crashlytics*' -type f`);
  start(order, false);
  await sleep(9);
  console.log(`${order}: handlers saw ${JSON.stringify(seen)}`);
  for (const e of ["coexist framework", "coexist async", "golden native crash"]) {
    check(`${order}: ouo has "${e}"`, got.ouo.includes(e));
    check(`${order}: Sentry has "${e}"`, got.sentry.includes(e));
  }
  check(`${order}: Crashlytics saw both Dart errors`, seen.crashlytics >= 2);
  check(`${order}: Crashlytics kept a native report`, /crashlytics/.test(crashFile));
  check(`${order}: the app's own handler saw the framework error`, seen.host >= 1);
  check(`${order}: the app's request answered 200`, seen["http-200"] === 1);
}
server.close();
server.closeAllConnections();
process.exit(failed ? 1 : 0);
