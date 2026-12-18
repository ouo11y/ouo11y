// Serves the demo shop (web/pages), posthog-js from node_modules and a tiny /api.
// /sale is a client-side route: it serves index.html, as a single-page app's host does.
import { createServer } from "node:http";
import { createReadStream, existsSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pages = fileURLToPath(new URL("pages", import.meta.url));
const posthog = fileURLToPath(new URL("../node_modules/posthog-js/dist", import.meta.url));
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname.startsWith("/api/")) {
    const status = Number(url.searchParams.get("status") ?? 200);
    res.writeHead(status, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok: status < 400 }));
  }
  const name = url.pathname === "/" || url.pathname === "/sale" ? "/index.html" : url.pathname;
  const file = name.startsWith("/posthog-js/") ? join(posthog, name.slice("/posthog-js/".length)) : join(pages, name);
  if (!existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
  createReadStream(file).pipe(res);
}).listen(Number(process.env.PAGE_PORT ?? 4510));
