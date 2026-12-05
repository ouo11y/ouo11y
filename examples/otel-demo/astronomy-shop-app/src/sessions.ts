// The Sessions page's filters and tiles, over the session list and each session's pages.
import type { Session } from './api';
import { APP, WEB } from './shop';

export type Only = '' | 'errors' | 'ordered' | 'abandoned' | 'replay';

/** A web session that reached the order confirmation page (/cart/checkout/<order id>). */
export const ordered = (path: string[]) => path.some((p) => p.startsWith('/cart/checkout/'));

/** A web session that opened its cart and never reached an order. */
export const abandoned = (path: string[]) => path.includes('/cart') && !ordered(path);

export function filterSessions(all: Session[], paths: Record<string, string[]>, service: string, only: Only): Session[] {
  return all.filter((x) => {
    if (service && x.service !== service) {
      return false;
    }
    const p = paths[x.id] ?? [];
    switch (only) {
      case 'errors':
        return x.error_count > 0;
      case 'ordered':
        return ordered(p);
      case 'abandoned':
        return abandoned(p);
      case 'replay':
        return x.has_replay;
      default:
        return true;
    }
  });
}

export function sessionTiles(all: Session[], paths: Record<string, string[]>, now: number) {
  return {
    total: all.length,
    web: all.filter((x) => x.service === WEB).length,
    app: all.filter((x) => x.service === APP).length,
    live: all.filter((x) => now - x.end < 15 * 60_000).length,
    errored: all.filter((x) => x.error_count > 0).length,
    ordered: all.filter((x) => ordered(paths[x.id] ?? [])).length,
    replay: all.filter((x) => x.has_replay).length,
  };
}
