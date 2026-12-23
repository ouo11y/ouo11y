// Serves the demo shop (web/pages), the Datadog SDK built from node_modules and a tiny /api.
// /sale is a client-side route: it serves index.html, as a single-page app's host does.
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const pages = fileURLToPath(new URL("pages", import.meta.url));
const out = fileURLToPath(new URL("../.build/web", import.meta.url));
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".map": "application/json" };
await build({ entryPoints: [join(pages, "app.js")], outdir: out, bundle: true, format: "esm", splitting: true, sourcemap: true, minify: true, chunkNames: "chunks/[name]-[hash]" });

createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname.startsWith("/api/")) {
    const status = Number(url.searchParams.get("status") ?? 200);
    res.writeHead(status, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok: status < 400 }));
  }
  const name = url.pathname === "/" || url.pathname === "/sale" ? "/index.html" : url.pathname;
  const file = [join(pages, name), join(out, name)].findLast((f) => existsSync(f));
  if (!file || name.includes("..")) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
  res.end(readFileSync(file));
}).listen(Number(process.env.PAGE_PORT ?? 4610));
