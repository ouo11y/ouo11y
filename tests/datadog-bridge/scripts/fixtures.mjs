// node scripts/fixtures.mjs [captures folder]
// Copies captures to the receiver's golden fixtures and checks that nothing personal goes with them.
//
// Bodies are kept byte for byte, with one exception: the binary-image paths of an iOS Simulator crash
// name the macOS user (/Users/<name>/Library/Developer/...). Those bodies are inflated, the name replaced
// with "runner", deflated again, and their length and hashes updated.
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { inflate, parts } from "./decode.mjs";

const root = new URL("..", import.meta.url).pathname;
const from = process.argv[2] ?? join(root, "captures");
const to = join(root, "../../collector/receiver/ouodatadogreceiver/testdata/golden");
const user = userInfo().username;
const personal = [user, hostname().split(".")[0], Intl.DateTimeFormat().resolvedOptions().timeZone].filter((s) => s && !["UTC", "localhost", "runner"].includes(s));
const sum = (algorithm, b) => createHash(algorithm).update(b).digest("hex");

let rewritten = 0;
const found = [];
for (const platform of readdirSync(from).filter((n) => /^(web|ios|android)-/.test(n)).sort()) {
  for (const scenario of readdirSync(join(from, platform)).sort()) {
    const source = join(from, platform, scenario);
    const requests = readdirSync(source).filter((n) => /^\d{6}$/.test(n));
    if (!requests.length) continue;
    const target = join(to, platform, scenario);
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true });
    for (const n of requests) {
      cpSync(join(source, n), join(target, n), { recursive: true });
      sanitise(join(target, n));
      scan(join(target, n));
    }
    console.log(`${platform}/${scenario}: ${requests.length} requests`);
  }
}
console.log(`${rewritten} bodies rewritten`);
if (found.length) {
  console.error(`personal data left:\n${found.join("\n")}`);
  process.exit(1);
}

function sanitise(dir) {
  const raw = readFileSync(join(dir, "body.bin"));
  const text = inflate(raw).toString("latin1");
  // JSON from the iOS SDK escapes the slashes.
  const clean = text.replaceAll(`/Users/${user}/`, "/Users/runner/").replaceAll(`\\/Users\\/${user}\\/`, "\\/Users\\/runner\\/");
  if (clean === text) return;
  const plain = Buffer.from(clean, "latin1");
  const body = inflate(raw) === raw ? plain : deflateSync(plain);
  writeFileSync(join(dir, "body.bin"), body);
  const file = join(dir, "request.json");
  const request = JSON.parse(readFileSync(file, "utf8"));
  request.body_len = body.length;
  request.body_sha256 = sum("sha256", body);
  for (const [k, v] of Object.entries({ "Content-Length": String(body.length), "Dd-Idempotency-Key": sum("sha1", plain) })) if (request.header[k]) request.header[k] = [v];
  writeFileSync(file, `${JSON.stringify(request, null, 2)}\n`);
  rewritten++;
}

/** Looks in every file, inside compressed bodies and in the compressed parts of a replay. */
function scan(dir) {
  const type = JSON.parse(readFileSync(join(dir, "request.json"), "utf8")).header["Content-Type"]?.[0] ?? "";
  for (const f of readdirSync(dir)) {
    const plain = inflate(readFileSync(join(dir, f)));
    const texts = [plain, ...(f === "body.bin" && type.startsWith("multipart/") ? parts(plain, type).map((p) => inflate(p.content)) : [])];
    for (const p of personal) if (texts.some((t) => t.toString("latin1").includes(p))) found.push(`${join(dir, f)}: ${p}`);
  }
}
