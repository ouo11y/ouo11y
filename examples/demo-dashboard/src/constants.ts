// Where Grafana serves the app: its pages, and the JSON fixtures copied into it (vite.config.ts).
export const PLUGIN_ID = 'ouo11y-tendlo-app';
export const BASE = `/a/${PLUGIN_ID}`;
export const FIXTURES = `/public/plugins/${PLUGIN_ID}/fixtures`;
// The nested datasource (static/datasource/plugin.json), provisioned with this uid.
export const DATASOURCE = { type: 'ouo11y-tendlo-datasource', uid: 'tendlo' };

/** A JSON fixture the page does not bundle (a replay, the telemetry Explore reads). */
export async function fixture<T>(path: string): Promise<T> {
  const r = await fetch(`${FIXTURES}/${path}`, { cache: 'no-cache' }); // revalidate: a new deploy brings new telemetry
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return (await r.json()) as T;
}
