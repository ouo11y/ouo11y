// Location, time range and data hooks. The app keeps its state in the URL (page, filters,
// time range, funnel steps), so every view can be linked and reloaded.
import { type RawTimeRange, type TimeRange, locationUtil, rangeUtil } from '@grafana/data';
import { locationService } from '@grafana/runtime';
import { useEffect, useMemo, useState } from 'react';

import { PLUGIN_ID } from './api';

export const APP_ROOT = `/a/${PLUGIN_ID}`;

export interface Loc {
  /** The path under the app root, e.g. ['sessions', 'shop', '<id>']. */
  parts: string[];
  params: URLSearchParams;
}

function read(): Loc {
  const l = locationService.getLocation();
  const rest = l.pathname.startsWith(APP_ROOT) ? l.pathname.slice(APP_ROOT.length) : '';
  return { parts: rest.split('/').filter(Boolean).map(decodeURIComponent), params: new URLSearchParams(l.search) };
}

export function useLoc(): Loc {
  const [loc, setLoc] = useState(read);
  useEffect(() => locationService.getHistory().listen(() => setLoc(read())), []);
  return loc;
}

/** Changes query parameters of the current page; empty values remove one. */
export function setParams(update: Record<string, string | undefined>, replace = false) {
  const clean: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(update)) {
    clean[k] = v === undefined || v === '' ? null : v;
  }
  locationService.partial(clean, replace);
}

/** The app URL of a page, keeping the time range of the current one. */
export function appUrl(path: string, params: Record<string, string | undefined> = {}): string {
  const cur = new URLSearchParams(locationService.getLocation().search);
  const q = new URLSearchParams();
  for (const k of ['from', 'to']) {
    const v = cur.get(k);
    if (v) {
      q.set(k, v);
    }
  }
  for (const [k, v] of Object.entries(params)) {
    if (v) {
      q.set(k, v);
    }
  }
  const s = q.toString();
  return `${APP_ROOT}/${path}${s ? `?${s}` : ''}`;
}

export const go = (url: string) => locationService.push(url);

/** An href for a Grafana path: with Grafana's sub path (`root_url`), which go() adds itself. */
export const href = (url: string) => locationUtil.assureBaseUrl(url);

const DEFAULT_RANGE: RawTimeRange = { from: 'now-24h', to: 'now' };

/** The page's time range from the URL (Grafana's from/to, relative or epoch ms). */
export function useTimeRange(params: URLSearchParams): [TimeRange, (r: TimeRange) => void] {
  const from = params.get('from') ?? DEFAULT_RANGE.from;
  const to = params.get('to') ?? DEFAULT_RANGE.to;
  // Relative ranges resolve to now when the URL changes: a refresh is a new URL (refresh=n).
  const refresh = params.get('refresh') ?? '';
  const range = useMemo(
    () => rangeUtil.convertRawToRange({ from: from as string, to: to as string }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [from, to, refresh]
  );
  const set = (r: TimeRange) => {
    const raw = (v: TimeRange['raw']['from']) => (typeof v === 'string' ? v : String(v.valueOf()));
    setParams({ from: raw(r.raw.from), to: raw(r.raw.to) });
  };
  return [range, set];
}

/** from and to in epoch ms, as the backend takes them. */
export const msRange = (r: TimeRange) => ({ from: r.from.valueOf(), to: r.to.valueOf() });

export interface Loaded<T> {
  data?: T;
  error?: string;
  loading: boolean;
}

/** Loads a backend answer; a new key loads again and drops the answer of the old one. */
export function useLoad<T>(key: string | undefined, load: (signal: AbortSignal) => Promise<T>): Loaded<T> {
  const [state, setState] = useState<Loaded<T> & { key?: string }>({ loading: !!key });
  useEffect(() => {
    if (!key) {
      setState({ loading: false });
      return;
    }
    const ac = new AbortController();
    setState((s) => ({ data: s.key === key ? s.data : undefined, loading: true, key }));
    load(ac.signal).then(
      (data) => setState({ data, loading: false, key }),
      (e: unknown) => {
        if (!ac.signal.aborted) {
          setState({ error: e instanceof Error ? e.message : String(e), loading: false, key });
        }
      }
    );
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state;
}
