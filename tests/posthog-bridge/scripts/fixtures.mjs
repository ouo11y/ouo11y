// node scripts/fixtures.mjs [captures folder]
// Copies captures to the receiver's golden fixtures and checks that nothing personal goes with them.
//
// Bodies are kept byte for byte, with one exception: a symbolicated or binary-image path of an iOS
// Simulator app names the macOS user (/Users/<name>/Library/Developer/...). Those bodies are
// decompressed, the name replaced with "runner", compressed again, and their length and hash updated.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

const root = new URL("..", import.meta.url).pathname;
const from = process.argv[2] ?? join(root, "captures");
const to = join(root, "../../collector/receiver/ouoposthogreceiver/testdata/golden");
const user = userInfo().username;
const personal = [user, hostname().split(".")[0], Intl.DateTimeFormat().resolvedOptions().timeZone].filter((s) => s && !["UTC", "localhost", "runner"].includes(s));

const isGzip = (b) => b[0] === 0x1f && b[1] === 0x8b;
const isDir = (p) => existsSync(p) && readdirSync(p).some((n) => /^\d{6}$/.test(n));

let rewritten = 0;
const found = [];
for (const platform of readdirSync(from).filter((n) => /^(web|ios|android)-/.test(n)).sort()) {
  for (const scenario of readdirSync(join(from, platform)).filter((n) => isDir(join(from, platform, n))).sort()) {
    const target = join(to, platform, scenario);
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true });
    cpSync(join(from, platform, scenario), target, { recursive: true });
    for (const n of readdirSync(target)) {
      const dir = join(target, n);
      sanitise(dir);
      scan(dir);
    }
    console.log(`${platform}/${scenario}: ${readdirSync(target).length} requests`);
  }
}
console.log(`${rewritten} bodies rewritten`);
if (found.length) {
  console.error(`personal data left:\n${found.join("\n")}`);
  process.exit(1);
}

function sanitise(dir) {
  const bodyFile = join(dir, "body.bin");
  const raw = readFileSync(bodyFile);
  const gz = isGzip(raw);
  const text = (gz ? gunzipSync(raw) : raw).toString("utf8");
  // JSON from the iOS SDK escapes the slashes.
  const clean = text.replaceAll(`/Users/${user}/`, "/Users/runner/").replaceAll(`\\/Users\\/${user}\\/`, "\\/Users\\/runner\\/");
  if (clean === text) return;
  const body = gz ? gzipSync(clean) : Buffer.from(clean);
  writeFileSync(bodyFile, body);
  const requestFile = join(dir, "request.json");
  const request = JSON.parse(readFileSync(requestFile, "utf8"));
  request.body_len = body.length;
  request.body_sha256 = createHash("sha256").update(body).digest("hex");
  if (request.header["Content-Length"]) request.header["Content-Length"] = [String(body.length)];
  writeFileSync(requestFile, `${JSON.stringify(request, null, 2)}\n`);
  rewritten++;
}

/** Looks in every file, inside gzip bodies, base64 bodies and rrweb's compressed parts. */
function scan(dir) {
  for (const f of readdirSync(dir)) {
    const raw = readFileSync(join(dir, f));
    const texts = [(isGzip(raw) ? gunzipSync(raw) : raw).toString("latin1")];
    if (/^[A-Za-z0-9+/=\s]+$/.test(texts[0]) && texts[0].length > 40) texts.push(Buffer.from(texts[0], "base64").toString("latin1"));
    if (f === "body.bin") texts.push(...compressedParts(texts.at(-1)));
    for (const p of personal) if (texts.some((t) => t.includes(p))) found.push(`${join(dir, f)}: ${p}`);
  }
}

/** posthog-js gzips parts of a snapshot into a string of one character per byte (cv 2024-10). */
function compressedParts(latin1) {
  let json;
  try {
    json = JSON.parse(Buffer.from(latin1, "latin1").toString("utf8"));
  } catch {
    return [];
  }
  const out = [];
  const walk = (v) => {
    if (typeof v === "string" && v.startsWith("\x1f\x8b")) out.push(gunzipSync(Buffer.from(v, "latin1")).toString("latin1"));
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(json);
  return out;
}
