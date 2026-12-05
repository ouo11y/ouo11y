import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';

// Hash routes (#/sessions/replay/…?from=…), so the built site works from any path of the website
// and needs no server rewrite rules.

export interface Route {
  path: string; // without the leading slash, e.g. "sessions/replay/a1b2"
  parts: string[];
  query: URLSearchParams;
}

function read(): Route {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [p, q = ''] = raw.split('?');
  const path = decodeURI(p ?? '').replace(/\/+$/, '') || 'overview';
  return { path, parts: path.split('/'), query: new URLSearchParams(q) };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => {
      setRoute(read());
      document.querySelector('.main')?.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export const href = (to: string) => '#/' + to.replace(/^\//, '');

export function go(to: string) {
  window.location.hash = href(to);
}

/** Opens a query in the demo's Explore page: every telemetry link of the app lands there. */
export function exploreHref(ds: 'loki' | 'tempo' | 'mimir' | 'sentry', query: string, extra: Record<string, string> = {}) {
  const q = new URLSearchParams({ ds, q: query, ...extra });
  return `explore?${q.toString()}`;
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
 * `routes`; App picks every folder up on its own, so adding a page touches no shared file.
 * `pattern` is a path with `:name` parts, e.g. "flows" or "flows/:id". A page whose exact path
 * has no route shows the gear placeholder, and so does any link under it that no pattern matches.
 */
export interface RouteDef {
  pattern: string;
  /** The last breadcrumb, for a detail page (the page's own title comes from PAGES). */
  crumb?: (params: Record<string, string>) => string;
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
