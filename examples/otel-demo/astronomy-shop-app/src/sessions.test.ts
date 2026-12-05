import { describe, expect, it } from 'vitest';

import type { Session } from './api';
import { abandoned, filterSessions, ordered, sessionTiles } from './sessions';

const s = (id: string, service: string, errors = 0, replay = false, end = 0): Session => ({
  project: 'demo',
  id,
  service,
  start: 0,
  end,
  event_count: 10,
  error_count: errors,
  has_replay: replay,
});

const all = [s('a', 'frontend-web', 1, true, 19 * 60_000), s('b', 'frontend-web'), s('c', 'react-native-app', 0, true)];
const paths = { a: ['/', '/cart'], b: ['/', '/product/x', '/cart', '/cart/checkout/o-1'] };

describe('sessions', () => {
  it('knows an order and an abandoned cart from the pages', () => {
    expect(ordered(paths.b)).toBe(true);
    expect(abandoned(paths.a)).toBe(true);
    expect(abandoned(paths.b)).toBe(false);
  });

  it('filters by app and by what happened', () => {
    expect(filterSessions(all, paths, 'react-native-app', '').map((x) => x.id)).toEqual(['c']);
    expect(filterSessions(all, paths, '', 'errors').map((x) => x.id)).toEqual(['a']);
    expect(filterSessions(all, paths, '', 'ordered').map((x) => x.id)).toEqual(['b']);
    expect(filterSessions(all, paths, '', 'abandoned').map((x) => x.id)).toEqual(['a']);
    expect(filterSessions(all, paths, 'frontend-web', 'replay').map((x) => x.id)).toEqual(['a']);
  });

  it('counts the tiles', () => {
    expect(sessionTiles(all, paths, 20 * 60_000)).toEqual({ total: 3, web: 2, app: 1, live: 1, errored: 1, ordered: 1, replay: 2 });
  });
});
