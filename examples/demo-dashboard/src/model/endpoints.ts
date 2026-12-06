// The backend's routes, from fixtures/endpoints.json, and one route's requests from
// fixtures/endpoints/<route>.json, fetched when its page opens (scripts/generate/endpoints.ts).
import { useEffect, useState } from 'react';
import fx from '../../fixtures/endpoints.json';
import { fixture } from '../constants';
import { shiftTimes } from '../shift';
import { keyOf, n4, reqs24, routeFile, type ApiRelease, type Detail, type Ep } from './endpoint-keys';

export * from './endpoint-keys';

const data = shiftTimes(fx as unknown as { generatedAt: number; endpoints: Ep[]; releases: ApiRelease[] });
export const ENDPOINTS: Ep[] = data.endpoints;
export const API_RELEASES: ApiRelease[] = data.releases;

/** "GET /v2/admin/visits?status=open" finds GET /v2/admin/visits: a link may carry a query. */
export const findEndpoint = (r: string) => {
  const [m, ...p] = r.trim().split(' ');
  const route = p.join(' ').split('?')[0];
  return ENDPOINTS.find((e) => e.method === m && e.route === route);
};

export const endpointTo = (e: { method: string; route: string }) => `endpoints/route?r=${encodeURIComponent(keyOf(e.method, e.route))}`;

/** One route's charts and requests, fetched on its page; undefined while loading. */
export function useDetail(e: Ep): Detail | undefined {
  const [d, setD] = useState<Detail>();
  useEffect(() => {
    let live = true;
    fixture<Detail & { generatedAt: number }>(`endpoints/${routeFile(e)}`).then((x) => live && setD(shiftTimes(x)));
    return () => {
      live = false;
    };
  }, [e]);
  return d;
}

export const totals = (() => {
  const requests = ENDPOINTS.reduce((a, e) => a + reqs24(e), 0);
  const c4 = ENDPOINTS.reduce((a, e) => a + n4(e), 0);
  const c5 = ENDPOINTS.reduce((a, e) => a + e.s5, 0);
  return { requests, rpm: requests / 1440, c4, c5 };
})();
