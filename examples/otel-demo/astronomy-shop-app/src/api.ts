// The backend's answers (pkg/plugin, the nested datasource), which are ouo-go's types as
// JSON, and the calls to it.
import { type Manifest, type ReplaySummary, chunkCache } from '@ouo11y/kit';

export const PLUGIN_ID = 'astronomy-shop-app';
/** The nested datasource's uid (provisioning/datasources.yaml). */
export const DATASOURCE_UID = 'astronomy-shop';
/** Relative: Grafana's page has <base href="<sub path>/">, so this works under /grafana/ too. */
export const RESOURCES = `api/datasources/uid/${DATASOURCE_UID}/resources`;

export interface Session {
  project: string;
  id: string;
  service: string;
  start: number;
  end: number;
  event_count: number;
  error_count: number;
  has_replay: boolean;
  user?: string;
}

export interface SessionList {
  sessions: Session[];
  truncated: boolean;
}

export interface SessionEvent {
  time: number;
  name: string;
  severity?: string;
  view_id?: string;
  trace_id?: string;
  span_id?: string;
  attributes?: Record<string, string>;
  body?: string;
}

export interface Trace {
  trace_id: string;
  root_name: string;
  root_service: string;
  start: string;
  duration_ms: number;
  span_count: number;
  has_error: boolean;
  root_url_path?: string;
}

export interface MobileVital {
  ts: string;
  name: string;
  screen?: string;
  values: Record<string, number | string>;
  rating?: string;
}

export interface SessionVitals {
  summary: {
    app_start?: { type: string; duration_ms: number; rating?: string };
    screens?: number;
    ttid_ms?: { p50: number; max: number };
    frames?: { total: number; slow: number; frozen: number; slow_ratio: number };
    stalls?: { count: number; total_ms: number; longest_ms: number };
  };
  vitals: MobileVital[];
}

export interface SessionDetail {
  session: Session;
  events: SessionEvent[];
  truncated: boolean;
  vitals: SessionVitals | null;
  vitals_error?: string;
  traces: Trace[];
  traces_error?: string;
  replays: ReplaySummary[];
  replays_error?: string;
}

export interface FunnelStepResult {
  step: { kind: 'page' | 'event'; match?: string; value: string };
  label: string;
  sessions: number;
  users: number;
  conversion_from_first: number;
  conversion_from_previous: number;
  dropped_off: number;
  median_ms: number | null;
}

export interface FunnelReport {
  steps: FunnelStepResult[];
  sessions: number;
  users: number;
  truncated: boolean;
}

export interface DroppedSession {
  session_id: string;
  user_id?: string;
  entered_at: string;
  last_step_at: string;
  last_path?: string;
}

export interface FunnelDropped {
  step: number;
  sessions: DroppedSession[];
  total: number;
  next_offset: number | null;
}

export interface StepSuggestions {
  pages: Array<{ value: string; count: number }>;
  events: Array<{ value: string; count: number }>;
}

export interface HealthBucket {
  platform: string;
  service_name: string;
  service_version: string;
  total: number;
  healthy: number;
  errored: number;
  crashed: number;
  healthy_pct: number;
  errored_pct: number;
  crashed_pct: number;
}

export interface HealthPoint {
  from: string;
  to: string;
  totals: HealthBucket;
  buckets: HealthBucket[] | null;
}

export interface HealthAnswer {
  buckets: HealthBucket[] | null;
  totals: HealthBucket;
  truncated: boolean;
  series: HealthPoint[];
}

export interface Dist {
  count: number;
  p50: number;
  p75: number;
  p90: number;
  max: number;
}

export interface WebVital {
  name: string;
  service?: string;
  dist: Dist;
  good: number;
  needs_improvement: number;
  poor: number;
}

export interface VitalsAnswer {
  web: WebVital[];
  web_by_service: WebVital[];
  mobile: {
    app_start: Array<{ name: string; dist: Dist }>;
    ttid_ms: Dist;
    screens: Array<{ name: string; dist: Dist }>;
    frames: { total: number; slow: number; frozen: number; slow_ratio: number; frozen_ratio: number };
    stalls: { count: number; total_ms: number; longest_ms: number };
  };
  truncated: boolean;
}

export interface Me {
  role: string;
  identity: boolean;
}

/** An answer the backend refused, with its short message. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

/** The query string of a call; empty values are left out. */
export function query(params: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      q.set(k, String(v));
    }
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

async function call(path: string, signal?: AbortSignal): Promise<Response> {
  const r = await fetch(RESOURCES + path, { credentials: 'same-origin', signal });
  if (!r.ok) {
    let msg = r.statusText;
    try {
      msg = ((await r.json()) as { error?: string }).error ?? msg;
    } catch {
      // not JSON: keep the status text
    }
    throw new ApiError(r.status, msg);
  }
  return r;
}

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  return (await call(path, signal)).json() as Promise<T>;
}

/** A session's path, every segment encoded: ids come from the URL, which a user can edit. */
export const sessionPath = (project: string, session: string) =>
  `sessions/${encodeURIComponent(project)}/${encodeURIComponent(session)}`;

const replayPath = (project: string, session: string, replay: string) =>
  `/${sessionPath(project, session)}/replays/${encodeURIComponent(replay)}`;

export const getManifest = (project: string, session: string, replay: string, signal?: AbortSignal) =>
  get<Manifest>(replayPath(project, session, replay), signal);

// Chunk bytes for the page's life: Grafana answers resource calls with no-store, so going
// back to a replay would read every chunk again (kit README, chunkCache).
const chunks = chunkCache();

/** kit's ChunkFetcher for one replay: a chunk's bytes, decompressed, kept in the page's cache. */
export const chunkFetcher = (project: string, session: string, replay: string) => (stream: string, seq: number) => {
  const path = `${replayPath(project, session, replay)}/streams/${encodeURIComponent(stream)}/chunks/${seq}`;
  return chunks(path, async () => (await call(path)).arrayBuffer());
};
