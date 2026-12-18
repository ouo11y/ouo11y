// node scripts/shapes.mjs <capture>                prints one line per request
// node scripts/shapes.mjs <capture> <capture>      compares the request shapes of two runs of one scenario
//
// A shape is what a decoder cares about: method, path, query keys, content headers, encoding, the
// body's top-level keys, and per event name the property names. Values, counts and order are not part
// of it: timers decide how events are batched. Neither are the $sdk_debug_* and $debug_* properties,
// which report the recorder's state at that moment and come and go with the machine's speed.
import { count, load, rrwebKinds } from "./decode.mjs";

const [a, b] = process.argv.slice(2);
if (!a) {
  console.error("usage: shapes.mjs <capture> [<capture>]");
  process.exit(2);
}
const queryKeys = (r) => [...new URLSearchParams(r.request.raw_query).keys()].sort().join("&");
const header = (r, name) => r.request.header[name]?.join(",") ?? "-";
const endpoint = (r) => `${r.request.method} ${r.request.path}${queryKeys(r) ? `?${queryKeys(r)}` : ""}`;

if (!b) {
  const all = load(a);
  const start = Date.parse(all[0]?.request.time);
  for (const r of all) {
    const at = ((Date.parse(r.request.time) - start) / 1000).toFixed(1).padStart(6);
    const snaps = r.events.filter((e) => e.event === "$snapshot");
    const what = snaps.length ? `${snaps.length} $snapshot [${count(snaps.flatMap((s) => rrwebKinds(s.properties.$snapshot_data)))}]` : count(r.events.map((e) => e.event));
    console.log(`${r.name} ${at}s ${r.request.method} ${r.request.path}${r.request.raw_query ? `?${r.request.raw_query}` : ""} ${r.request.body_len}B ${r.encoding} ct=${header(r, "Content-Type")} ce=${header(r, "Content-Encoding")} -> ${r.response.status} ${what}`);
  }
  process.exit(0);
}

function shapes(dir) {
  const endpoints = new Set();
  const events = new Map();
  for (const r of load(dir)) {
    const keys = r.json && !Array.isArray(r.json) ? Object.keys(r.json).sort().join(",") : Array.isArray(r.json) ? "[]" : "";
    endpoints.add(`${endpoint(r)} ${r.encoding} ct=${header(r, "Content-Type")} ce=${header(r, "Content-Encoding")} {${keys}}`);
    for (const e of r.events) {
      const set = events.get(e.event) ?? events.set(e.event, new Set()).get(e.event);
      for (const k of Object.keys(e)) set.add(k);
      for (const k of Object.keys(e.properties ?? {})) if (!/^\$(sdk_)?debug_/.test(k)) set.add(`properties.${k}`);
      for (const k of rrwebKinds(e.properties?.$snapshot_data)) set.add(`rrweb ${k}`);
    }
  }
  return { endpoints, events };
}

let differences = 0;
const diff = (what, x, y) => {
  for (const v of x) if (!y.has(v)) differences++, console.log(`only in A  ${what}${v}`);
  for (const v of y) if (!x.has(v)) differences++, console.log(`only in B  ${what}${v}`);
};
const [sa, sb] = [shapes(a), shapes(b)];
diff("request ", sa.endpoints, sb.endpoints);
diff("event ", new Set(sa.events.keys()), new Set(sb.events.keys()));
for (const [name, set] of sa.events) if (sb.events.has(name)) diff(`${name} `, set, sb.events.get(name));
console.log(`${sa.endpoints.size} request shapes, ${sa.events.size} event names, ${differences} differences`);
process.exit(differences ? 1 : 0);
