// Decodes captured requests (datadogtap folders). As a CLI: node scripts/decode.mjs <capture folder> prints one line per event.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { gunzipSync, inflateSync, inflateRawSync } from "node:zlib";
import { basename, join } from "node:path";

const json = (f) => JSON.parse(readFileSync(f, "utf8"));

/** The intake path and query a request asks for: those in ddforward when there is one. */
export function target(req) {
  const fwd = req.raw_query.split("&").find((p) => p.startsWith("ddforward="));
  const [path, query = ""] = fwd ? decodeURIComponent(fwd.slice("ddforward=".length)).split(/\?(.*)/s) : [req.path, req.raw_query];
  return { path, query: new URLSearchParams(query) };
}

/** Inflates by the first bytes: gzip, zlib (also a zlib stream without its end, as sent on page exit), or as it is. */
export function inflate(b) {
  if (b[0] === 0x1f && b[1] === 0x8b) return gunzipSync(b);
  if ((b[0] & 0x0f) === 8 && ((b[0] << 8) | b[1]) % 31 === 0) {
    try {
      return inflateSync(b);
    } catch {
      return inflateRawSync(b.subarray(2), { finishFlush: 2 });
    }
  }
  return b;
}

/** The parts of a multipart body: name, filename, content. */
export function parts(body, contentType) {
  const boundary = Buffer.from("--" + /boundary="?([^";]+)/.exec(contentType)[1]);
  const out = [];
  for (let at = body.indexOf(boundary); at >= 0; ) {
    const next = body.indexOf(boundary, at + boundary.length);
    if (next < 0) break;
    const part = body.subarray(at + boundary.length + 2, next - 2);
    const split = part.indexOf("\r\n\r\n");
    const head = part.subarray(0, split).toString();
    out.push({ name: /name="([^"]+)"/.exec(head)?.[1], filename: /filename="([^"]+)"/.exec(head)?.[1], head, content: part.subarray(split + 4) });
    at = next;
  }
  return out;
}

/** One request folder, decoded: events for JSON tracks, segments and metadata for replay. */
export function decode(dir) {
  const req = json(join(dir, "request.json"));
  const resp = existsSync(join(dir, "response.json")) ? json(join(dir, "response.json")) : {};
  const body = readFileSync(join(dir, "body.bin"));
  const { path, query } = target(req);
  const r = { n: basename(dir), req, resp, path, query, track: path.split("/").pop(), events: [], segments: [] };
  if (!["rum", "logs", "spans", "replay"].includes(r.track)) return r; // trace statistics are msgpack
  const type = req.header["Content-Type"]?.[0] ?? "";
  if (type.startsWith("multipart/")) {
    for (const p of parts(inflate(body), type)) {
      if (p.name === "event") r.events.push(...[JSON.parse(inflate(p.content))].flat());
      else if (p.name === "segment") r.segments.push(JSON.parse(inflate(p.content)));
      else r.segments.push({ part: p.name, filename: p.filename, bytes: p.content.length });
    }
    return r;
  }
  const text = inflate(body).toString().trim();
  if (text.startsWith("[")) r.events = JSON.parse(text);
  else r.events = text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return r;
}

export const decodeAll = (dir) => readdirSync(dir).filter((d) => /^\d+$/.test(d)).sort().map((d) => decode(join(dir, d)));

if (process.argv[1] === import.meta.filename) {
  for (const r of decodeAll(process.argv[2])) {
    const q = ["_dd.api", "_dd.retry_count", "dd-evp-encoding", "ddtags"].filter((k) => r.query.has(k)).map((k) => `${k}=${r.query.get(k)}`).join(" ");
    console.log(`#${r.n} ${r.req.method} ${r.track} ${r.req.body_len}B -> ${r.resp.status} ${q}`);
    for (const e of r.events) {
      const id = (e.session?.id ?? e.session_id ?? "").slice(0, 8) + "/" + (e.view?.id ?? "").slice(0, 8);
      const what = { view: () => `${e.view.name ?? e.view.url} v${e._dd.document_version} active=${e.view.is_active} sactive=${e.session.is_active}`, view_update: () => `v${e._dd.document_version} ${JSON.stringify(e.view).slice(0, 120)}`,
        action: () => `${e.action.type} ${e.action.target?.name} ${e._dd?.action?.name_source ?? ""} ${e.action.frustration?.type ?? ""}`, error: () => `${e.error.source} ${e.error.type}: ${e.error.message} crash=${e.error.is_crash} ${e.error.category ?? ""}`,
        resource: () => `${e.resource.type} ${e.resource.method ?? ""} ${e.resource.url} ${e.resource.status_code} trace=${e._dd.trace_id}`, long_task: () => `${e.long_task.entry_type} ${e.long_task.duration}`, vital: () => `${e.vital.type} ${e.vital.name}`,
        telemetry: () => `${e.telemetry?.type} ${e.telemetry?.message ?? ""}`.slice(0, 100) }[e.type]?.() ?? JSON.stringify(e).slice(0, 200);
      console.log(`   ${e.type ?? "-"} ${id} ${what}`);
    }
    for (const s of r.segments) console.log(`   segment ${s.part ? JSON.stringify(s) : `view ${s.view.id.slice(0, 8)} index=${s.index_in_view} records=${s.records.length} full=${s.has_full_snapshot} ${s.creation_reason}`}`);
  }
}
