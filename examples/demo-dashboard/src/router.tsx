import { useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import { locationService } from '@grafana/runtime';
import { BASE, DATASOURCE } from './constants';

// The app's pages live under /a/ouo11y-tendlo-app/ in Grafana. Pages name each other by their
// path under it ("sessions/replay/<id>"); href() makes that a Grafana URL, and an absolute path
// (Explore) passes through.

export interface Route {
  path: string; // under BASE, without the leading slash, e.g. "sessions/replay/a1b2"
  parts: string[];
  query: URLSearchParams;
}

// Grafana's own history (its react-router is not this plugin's to rely on).
const subscribe = (on: () => void) => locationService.getHistory().listen(on);
const current = () => locationService.getHistory().location;

export function useRoute(): Route {
  const loc = useSyncExternalStore(subscribe, current);
  const rel = loc.pathname.startsWith(BASE) ? loc.pathname.slice(BASE.length) : loc.pathname;
  const path = decodeURI(rel).replace(/^\/+|\/+$/g, '') || 'overview';
  return { path, parts: path.split('/'), query: new URLSearchParams(loc.search) };
}

export const href = (to: string) => (to.startsWith('/') ? to : `${BASE}/${to}`);

export function go(to: string) {
  locationService.push(href(to));
}

// The data source a link names, as the datasource's query type (src/datasource/module.ts).
const KIND = { loki: 'logs', tempo: 'traces', mimir: 'metrics', sentry: 'events' } as const;

/**
 * Opens a query in Grafana's Explore, on the Tendlo datasource, which answers it from the fixtures.
 * `range` (Grafana's from/to: "now-6h" or epoch ms) defaults to the last hour, a day for metrics
 * and Sentry, whose pages speak of the last 24 hours.
 */
export function exploreHref(ds: keyof typeof KIND, query: string, extra: Record<string, string> = {}, range?: { from: string; to: string }) {
  const queries = [{ refId: 'A', datasource: DATASOURCE, queryType: KIND[ds], expr: query, ...extra }];
  range ??= { from: ds === 'mimir' || ds === 'sentry' ? 'now-24h' : 'now-1h', to: 'now' };
  const panes = { a: { datasource: DATASOURCE.uid, queries, range } };
  return `/explore?schemaVersion=1&orgId=1&panes=${encodeURIComponent(JSON.stringify(panes))}`;
}

export function A({ to, children, className, title }: { to: string; children: ReactNode; className?: string; title?: string }) {
  const onClick = (e: MouseEvent) => e.stopPropagation();
  return (
    <a href={href(to)} className={className} title={title} onClick={onClick}>
      {children}
    </a>
  );
}

/**
 * A page's routes. Each page lives in its own folder, src/pages/<page>/, whose routes.tsx exports
 * `routes`; the app picks every folder up on its own, so adding a page touches no shared file.
 * `pattern` is a path with `:name` parts, e.g. "flows" or "flows/:id". A page whose exact path
 * has no route shows the gear placeholder, and so does any link under it that no pattern matches.
 */
export interface RouteDef {
  pattern: string;
  /** The last breadcrumb, for a detail page (the page's own title comes from PAGES). */
  crumb?: (params: Record<string, string>, route: Route) => string;
  render: (params: Record<string, string>, route: Route) => ReactNode;
}

export function matchRoute(defs: RouteDef[], parts: string[]): { def: RouteDef; params: Record<string, string> } | null {
  for (const def of defs) {
    const ps = def.pattern.split('/');
    if (ps.length !== parts.length) continue;
    const params: Record<string, string> = {};
    if (ps.every((p, i) => (p.startsWith(':') ? ((params[p.slice(1)] = decodeURIComponent(parts[i]!)), true) : p === parts[i]))) return { def, params };
  }
  return null;
}
