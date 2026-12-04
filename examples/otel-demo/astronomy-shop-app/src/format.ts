// Pure helpers the pages share: formatting, what an event says in one line, which events
// mark the replay scrubber, and links to Grafana Explore.
import type { MarkKind, ReplayMark } from '@ouo11y/kit';

import type { SessionEvent } from './api';

/** 950 ms, 4.2 s, 3 min 5 s, 1 h 2 min. */
export function duration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return '';
  }
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }
  const s = ms / 1000;
  if (s < 60) {
    return `${s.toFixed(1)} s`;
  }
  const m = Math.floor(s / 60);
  if (m < 60) {
    return `${m} min ${Math.round(s % 60)} s`;
  }
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Local date and time to the second, e.g. 2026-12-04 10:31:07. */
export function dateTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** +m:ss.t from the session's start (scripted sessions fit in a second). */
export function offset(ms: number): string {
  const tenths = Math.max(0, Math.floor(ms / 100));
  const s = Math.floor(tenths / 10);
  return `+${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${tenths % 10}`;
}

export const pct = (v: number) => `${v.toFixed(1)}%`;

/** The path of a full URL (the web SDK records url.full), or the value as is. */
export function pathOf(v: string | undefined): string {
  if (!v) {
    return '';
  }
  try {
    return new URL(v).pathname;
  } catch {
    return v;
  }
}

const NAVIGATION = new Set(['browser.navigation', 'navigation']);

export function isError(e: SessionEvent): boolean {
  const sev = (e.severity ?? '').toUpperCase();
  return e.name === 'exception' || e.name === 'http.request.failed' || sev.startsWith('ERROR') || sev.startsWith('FATAL');
}

/** The one line a timeline shows for an event after its name. */
export function summary(e: SessionEvent): string {
  const a = e.attributes ?? {};
  if (NAVIGATION.has(e.name)) {
    return pathOf(a.url_full) || a.url_path || a.app_screen_name || '';
  }
  if (e.name === 'exception') {
    return [a.exception_type, a.exception_message].filter(Boolean).join(': ');
  }
  if (e.name === 'browser.web_vital') {
    const v = Number(a.browser_web_vital_value);
    const name = (a.browser_web_vital_name ?? '').toUpperCase();
    const shown = name === 'CLS' ? v.toFixed(3) : duration(v);
    return `${name} ${shown}${a.browser_web_vital_rating ? ` (${a.browser_web_vital_rating})` : ''}`;
  }
  if (e.name === 'session.end') {
    return a.ouo_session_end_reason ?? a.session_end_reason ?? '';
  }
  if (e.name === 'ouo.screen.display') {
    return `${a.app_screen_name ?? ''} TTID ${duration(Number(a.ouo_screen_ttid_ms))}`;
  }
  if (e.name === 'ouo.app.start') {
    return `${a.ouo_app_start_type ?? ''} ${duration(Number(a.ouo_app_start_duration_ms))}`;
  }
  if (a.browser_css_selector) {
    // A click (browser.user_action.click) or a frustration signal on an element.
    const kind = a.ouo_user_action_frustration_type ? `${a.ouo_user_action_frustration_type} click on ` : '';
    return `${kind}${a.browser_css_selector.split(' > ').slice(-2).join(' > ')}`;
  }
  if (!/^(browser|ouo|session|app|device)\./.test(e.name)) {
    // A custom event: its own attributes.
    const own = Object.entries(a).filter(([k]) => !/^(browser|ouo|os|service|telemetry|deployment|user_agent|detected|observed|scope|flags|severity|session|enduser|user|client)_/.test(k));
    if (own.length > 0) {
      return own
        .slice(0, 4)
        .map(([k, v]) => `${k}=${v}`)
        .join(' ');
    }
  }
  return e.body && e.body.length < 160 ? e.body : '';
}

/** What an event marks on the replay scrubber, if anything. */
export function markKind(e: SessionEvent): MarkKind | undefined {
  if (isError(e)) {
    return 'error';
  }
  if (NAVIGATION.has(e.name)) {
    return 'page';
  }
  if (/click|tap|press/i.test(e.name)) {
    return 'tap';
  }
  return undefined;
}

export function marksOf(events: SessionEvent[]): ReplayMark[] {
  const out: ReplayMark[] = [];
  for (const e of events) {
    const kind = markKind(e);
    if (kind) {
      out.push({ time: e.time, kind });
    }
  }
  return out;
}

/** The event closest before (or at) a moment: the one the replay is showing. */
export function currentEvent(events: SessionEvent[], epochMs: number): number {
  let at = -1;
  for (let i = 0; i < events.length && events[i].time <= epochMs; i++) {
    at = i;
  }
  return at;
}

/** Grafana Explore on Tempo with one trace open, around the trace's time. */
export function traceExploreUrl(datasourceUid: string, traceId: string, fromMs: number, toMs: number): string {
  const panes = {
    t: {
      datasource: datasourceUid,
      queries: [{ refId: 'A', datasource: { type: 'tempo', uid: datasourceUid }, queryType: 'traceql', query: traceId }],
      range: { from: String(Math.floor(fromMs)), to: String(Math.ceil(toMs)) },
    },
  };
  return `/explore?schemaVersion=1&panes=${encodeURIComponent(JSON.stringify(panes))}`;
}
