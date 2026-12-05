import { useCallback, useState, type ReactNode } from 'react';
import { PluginPage } from '@grafana/runtime';
import { Stack } from '@grafana/ui';
import { COMPANY } from './synthetic/core';
import { pageOf } from './pages';
import { matchRoute, useRoute, type Route, type RouteDef } from './router';
import { Building, ClearanceProvider, HeadCtx, type Head } from './ui';

// The app's root page: Grafana draws the navigation, the breadcrumb and the page header around
// it; this picks the page for the URL. Every page folder's routes.tsx (see RouteDef) adds its
// routes: a new page is a new folder, nothing else.
const ROUTES: RouteDef[] = Object.values(import.meta.glob<{ routes: RouteDef[] }>('./pages/*/routes.tsx', { eager: true })).flatMap((m) => m.routes);

function render(r: Route): { el: ReactNode; crumb?: string } {
  const page = pageOf(r.path);
  if (!page) return { el: <Building title="Not found" what="This link does not lead anywhere in the demo." />, crumb: 'Not found' };
  const hit = matchRoute(ROUTES, r.parts);
  if (hit) return { el: hit.def.render(hit.params, r), crumb: r.parts.length > 1 ? hit.def.crumb?.(hit.params, r) : undefined };
  // Not built yet: the page, or a detail page under it.
  const last = r.parts.length > 1 ? decodeURIComponent(r.parts[r.parts.length - 1]!) : '';
  return { el: <Building title={last ? `${page.title} · ${last}` : page.title} />, crumb: last || undefined };
}

export default function Root() {
  const route = useRoute();
  const { el, crumb } = render(route);
  const [head, setHead] = useState<Head>({ title: '', time: false });
  const [sub, setSub] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const set = useCallback((h: Head) => setHead((o) => (o.title === h.title && o.time === h.time ? o : h)), []);
  // A detail page adds itself to the breadcrumb under its section, named by its header.
  const detail = route.parts.length > 1;

  return (
    <ClearanceProvider>
      <HeadCtx.Provider value={{ set, sub, actions }}>
        <PluginPage
          pageNav={detail ? { text: head.title || crumb || route.parts[route.parts.length - 1]! } : undefined}
          subTitle={<span ref={setSub} />}
          actions={<Stack gap={1} alignItems="center"><span ref={setActions} style={{ display: 'contents' }} /></Stack>}
        >
          <div className="tendlo">
            <div className="demo-note">
              <b>Demo</b> {COMPANY} is a fictional company. Every number, person, session and replay in this app is synthetic, read from JSON fixtures.
            </div>
            {el}
          </div>
        </PluginPage>
      </HeadCtx.Provider>
    </ClearanceProvider>
  );
}
