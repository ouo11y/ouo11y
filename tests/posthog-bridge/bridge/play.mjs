// node bridge/play.mjs <platform/scenario> [screenshot folder]
// Opens the scenario's replay from Muninn in the @ouo11y/kit player (Chromium), plays it, checks that the
// recorded page shows and time moves, and takes a screenshot. Run bridge/verify.mjs first: it lists the sessions.
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { build } from "esbuild";

const root = new URL("..", import.meta.url).pathname;
const [name, shots = join(root, ".build/play")] = process.argv.slice(2);
const MUNINN = process.env.OUO_MUNINN_URL;
const headers = { authorization: `Bearer ${process.env.OUO_MUNINN_READ_TOKEN ?? "mrt_dev_0000000000000000"}` };
const captures = process.env.CAPTURE_DIR ?? join(root, "captures");
const report = ["verify.json", "verify-part.json"].flatMap((f) => { try { return JSON.parse(readFileSync(join(captures, f), "utf8")); } catch { return []; } });
const session = report.findLast((r) => `${r.platform}/${r.scenario}` === name)?.sessions[0];
if (!MUNINN || !session) throw new Error(`no session of ${name}: set OUO_MUNINN_URL and run bridge/verify.mjs`);

const { outputFiles: [js] } = await build({ stdin: { contents: `
  import { createElement as h } from "react";
  import { createRoot } from "react-dom/client";
  import { ReplayPlayer } from "@ouo11y/kit";
  const manifest = await (await fetch("/manifest")).json();
  const path = (stream, seq) => manifest.streams.find((s) => s.stream_id === stream).chunks.find((c) => c.sequence === seq).path;
  createRoot(document.getElementById("app")).render(h("div", { style: { height: 720 } }, h(ReplayPlayer, {
    manifest, fetchChunk: (stream, seq) => fetch(path(stream, seq)).then((r) => r.arrayBuffer()), onTime: (ms) => { window.playerTime = ms; },
  })));`, resolveDir: root }, bundle: true, write: false, format: "esm", target: "es2022", define: { "process.env.NODE_ENV": '"production"' } });

const server = createServer(async (req, res) => {
  if (req.url === "/app.js") return res.writeHead(200, { "content-type": "text/javascript" }).end(js.text);
  if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }).end('<!doctype html><body style="margin:16px;font:14px sans-serif"><div id="app"></div><script type="module" src="/app.js"></script>');
  const path = req.url === "/manifest" ? `/api/v1/projects/demo/sessions/${session}/replays/${session}` : req.url;
  const r = await fetch(MUNINN + path, { headers });
  res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "" }).end(Buffer.from(await r.arrayBuffer()));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(`http://127.0.0.1:${server.address().port}/`);
mkdirSync(shots, { recursive: true });
const file = join(shots, `${name.replace("/", "-")}.png`);
let text = "", times = [];
try {
  await page.waitForSelector("iframe", { timeout: 15_000 });
  await page.keyboard.press("Space");
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(800);
    times.push(Math.round(await page.evaluate(() => window.playerTime ?? -1)));
  }
  text = await page.frameLocator("iframe").locator("body").innerText();
} catch (e) {
  errors.push(e.message);
}
await page.screenshot({ path: file });
const moved = new Set(times).size > 3;
const ok = moved && /tea/i.test(text) && !errors.length;
console.log(`${ok ? "PASS" : "FAIL"} ${name}: session ${session}, player time ${times[0]} -> ${times.at(-1)} ms, page shows ${JSON.stringify(text.replace(/\s+/g, " ").slice(0, 120))}${errors.length ? `, errors ${errors}` : ""}; ${file}`);
await browser.close();
server.close();
process.exit(ok ? 0 : 1);
