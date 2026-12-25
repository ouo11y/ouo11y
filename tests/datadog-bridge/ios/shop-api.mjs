// The tea shop's own backend, for the app's requests: /stock answers 200, /orders 500. Prints one JSON
// line per request with its headers, which shows the trace headers the SDK adds. Usage: shop-api.mjs <port>
import { createServer } from "node:http";

createServer((req, res) => {
  console.log(JSON.stringify({ time: new Date().toISOString(), method: req.method, url: req.url, headers: req.headers }));
  const ok = req.url.startsWith("/stock");
  res.writeHead(ok ? 200 : 500, { "Content-Type": "application/json" });
  res.end(JSON.stringify(ok ? { sku: "TEA-001", left: 3 } : { error: "orders are closed" }));
}).listen(Number(process.argv[2]), "127.0.0.1");
