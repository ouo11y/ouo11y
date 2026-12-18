// Reads a capture folder (posthogtap's layout) and decodes the bodies.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

/** The capture's requests in order: {request, response, encoding, json, events}. */
export function load(dir) {
  return readdirSync(dir).filter((n) => /^\d{6}$/.test(n)).sort().map((n) => {
    const read = (f) => JSON.parse(readFileSync(join(dir, n, f), "utf8"));
    const request = read("request.json");
    const response = existsSync(join(dir, n, "response.json")) ? read("response.json") : { status: 0, body: "" };
    let body = readFileSync(join(dir, n, "body.bin"));
    let encoding = "plain";
    if (body[0] === 0x1f && body[1] === 0x8b) {
      body = gunzipSync(body);
      encoding = "gzip";
    }
    let text = body.toString("utf8");
    if (text.startsWith("data=")) {
      text = Buffer.from(new URLSearchParams(text).get("data"), "base64").toString("utf8");
      encoding += "+base64-form";
    }
    if (encoding === "plain" && new URLSearchParams(request.raw_query).get("compression") === "base64") {
      text = Buffer.from(text, "base64").toString("utf8");
      encoding = "base64";
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { name: n, request, response, encoding, json, events: events(request.path, json) };
  });
}

function events(path, json) {
  if (json === undefined || json === null || path.startsWith("/flags") || path.startsWith("/i/v1/logs")) return [];
  if (Array.isArray(json)) return json;
  if (Array.isArray(json.batch)) return json.batch;
  return json.event ? [json] : [];
}

/** The events of a $snapshot as "type" or "type/source" (3) or "type:tag" (5, 6). */
export function rrwebKinds(list) {
  return (list ?? []).map((e) => {
    if (e.type === 3) return `3/${e.data?.source}${e.cv ? " cv" : ""}`;
    if (e.type === 5) return `5:${e.data?.tag}`;
    if (e.type === 6) return `6:${e.data?.plugin}`;
    return `${e.type}${e.cv ? " cv" : ""}`;
  });
}

export const count = (list) => {
  const m = new Map();
  for (const v of list) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m].map(([k, n]) => (n > 1 ? `${k} x${n}` : k)).join(", ");
};
