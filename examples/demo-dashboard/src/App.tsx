import { useState, type ReactNode } from 'react';
import { COMPANY } from './synthetic/core';
import { PAGES, pageOf } from './pages';
import { A, href, matchRoute, useRoute, type Route, type RouteDef } from './router';
import { Building, ClearanceProvider } from './ui';
import { Explore } from './pages/Explore';

// Every page folder's routes.tsx (see RouteDef): a new page is a new folder, nothing else.
const ROUTES: RouteDef[] = Object.values(import.meta.glob<{ routes: RouteDef[] }>('./pages/*/routes.tsx', { eager: true })).flatMap((m) => m.routes);
const BUILT = new Set(ROUTES.map((r) => r.pattern).filter((p) => !p.includes('/')));

// Grafana's own sections around the app: shown so the demo reads like the real thing, each opens the
// gear placeholder except Explore, where every telemetry link of the app lands.
const GRAFANA: { path: string; title: string; ico: string }[] = [
  { path: 'grafana/bookmarks', title: 'Bookmarks', ico: '☆' },
  { path: 'grafana/starred', title: 'Starred', ico: '★' },
  { path: 'grafana/dashboards', title: 'Dashboards', ico: '▦' },
  { path: 'explore', title: 'Explore', ico: '◎' },
  { path: 'grafana/drilldown', title: 'Drilldown', ico: '⌕' },
  { path: 'grafana/alerting', title: 'Alerting', ico: '🔔︎' },
  { path: 'grafana/connections', title: 'Connections', ico: '⛓︎' },
];

function render(r: Route): { el: ReactNode; crumbs: { to?: string; label: string }[] } {
  const [top, ...rest] = r.parts;
  const app = { to: 'overview', label: COMPANY };
  if (top === 'explore') return { el: <Explore route={r} />, crumbs: [{ label: 'Explore' }] };
  if (top === 'grafana') {
    const g = GRAFANA.find((x) => x.path === r.path);
    const t = g?.title ?? 'Grafana';
    return { el: <Building title={t} what={`Grafana's ${t} is not part of the demo: everything ${COMPANY} needs is in the app on the left.`} />, crumbs: [{ label: t }] };
  }
  const page = pageOf(r.path);
  const crumbs: { to?: string; label: string }[] = [{ label: 'More apps' }, app];
  if (!page) return { el: <Building title="Not found" what="This link does not lead anywhere in the demo." />, crumbs };
  if (page.path !== 'overview') crumbs.push({ to: page.path, label: page.title });

  if (page.path === 'overview') crumbs.splice(1, 1, { label: COMPANY });
  const hit = matchRoute(ROUTES, r.parts);
  if (hit) {
    const c = hit.def.crumb?.(hit.params);
    if (c) crumbs.push({ label: c });
    return { el: hit.def.render(hit.params, r), crumbs };
  }
  // Not built yet: the page, or a detail page under it.
  const sub = rest.length ? ` · ${decodeURIComponent(rest[rest.length - 1]!)}` : '';
  if (sub) crumbs.push({ label: decodeURIComponent(rest[rest.length - 1]!) });
  return { el: <Building title={page.title + sub} />, crumbs };
}

export function App() {
  const route = useRoute();
  const [navOpen, setNavOpen] = useState(true);
  const { el, crumbs } = render(route);
  const active = route.parts[0];
  const inApp = !!pageOf(route.path);
  const sections: string[] = [];

  return (
    <ClearanceProvider>
      <div className={`shell ${navOpen ? '' : 'nav-closed'}`}>
        <aside className="side">
          <div className="side-head">
            <span className="logo" /> Grafana
            <button className="x" onClick={() => setNavOpen(false)} title="Close menu">✕</button>
          </div>
          <ul className="nav">
            {GRAFANA.map((g) => (
              <li key={g.path}>
                <a href={href(g.path)} className={route.path === g.path || (g.path === 'explore' && active === 'explore') ? 'active' : ''}>
                  <span className="ico">{g.ico}</span>
                  {g.title}
                  {g.path !== 'explore' && <span className="chev">⌄</span>}
                </a>
              </li>
            ))}
            <li>
              <a href={href('overview')}>
                <span className="ico">⊞</span>More apps<span className="chev">⌃</span>
              </a>
            </li>
            {PAGES.map((p) => {
              const first = p.section && !sections.includes(p.section);
              if (first) sections.push(p.section);
              return (
                <li key={p.path}>
                  {p.path === 'overview' ? (
                    <a href={href('overview')} className={`l1 ${active === 'overview' ? 'active' : ''}`}>
                      {COMPANY}
                      <span className="chev">⌃</span>
                    </a>
                  ) : (
                    <a href={href(p.path)} className={`l2 ${inApp && active === p.path ? 'active' : ''}`} title={BUILT.has(p.path) ? p.title : `${p.title}: being built for the demo`}>
                      {p.title}
                    </a>
                  )}
                </li>
              );
            })}
            <li>
              <a href={href('grafana/administration')} className={route.path === 'grafana/administration' ? 'active' : ''}>
                <span className="ico">⚙︎</span>Administration<span className="chev">⌄</span>
              </a>
            </li>
          </ul>
          <div className="side-foot">Synthetic data · {COMPANY} is fictional</div>
        </aside>
        <header className="top">
          {!navOpen && (
            <button className="iconbtn" onClick={() => setNavOpen(true)} title="Open menu">☰</button>
          )}
          <nav className="crumbs">
            {crumbs.map((c, i) => (
              <span key={i} style={{ display: 'contents' }}>
                {i > 0 && <span className="sep">›</span>}
                {c.to && i < crumbs.length - 1 ? <A to={c.to}>{c.label}</A> : <span className={i === crumbs.length - 1 && i > 1 ? 'cur' : ''}>{c.label}</span>}
              </span>
            ))}
          </nav>
          <span className="spacer" />
          <span className="search">⌕ Search... <kbd>⌘+k</kbd></span>
          <a className="cta" href="https://github.com/ouo11y/ouo11y" target="_blank" rel="noreferrer">Run it yourself</a>
          <span className="avatar" title="Demo guest">DG</span>
        </header>
        <main className="main">
          <div className="demo-note">
            <b>Demo</b> {COMPANY} is a fictional company. Every number, person, session and replay on these pages is synthetic, built on the ouo11y stack.
          </div>
          {el}
        </main>
      </div>
    </ClearanceProvider>
  );
}
