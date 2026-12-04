import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError, RESOURCES, chunkFetcher, get, query, sessionPath } from './api';

afterEach(() => vi.unstubAllGlobals());

describe('api', () => {
  it('leaves empty parameters out of a query', () => {
    expect(query({ from: 1, to: 2, project: '', service: undefined })).toBe('?from=1&to=2');
    expect(query({})).toBe('');
  });

  it('encodes every segment of a session path', () => {
    expect(sessionPath('shop', 'a1')).toBe('sessions/shop/a1');
    expect(sessionPath('my shop', 'a/b?c#d')).toBe('sessions/my%20shop/a%2Fb%3Fc%23d');
  });

  it('calls the backend under the app resources and shows its short message', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: 'loki could not be read' }), { status: 502 }));
    vi.stubGlobal('fetch', fetch);
    await expect(get('/sessions')).rejects.toEqual(new ApiError(502, 'loki could not be read'));
    expect(fetch).toHaveBeenCalledWith(`${RESOURCES}/sessions`, expect.objectContaining({ credentials: 'same-origin' }));
  });

  it('fetches a chunk as bytes for the kit player', async () => {
    const fetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
    vi.stubGlobal('fetch', fetch);
    const buf = await chunkFetcher('shop', 's1', 'r1')('st', 4);
    expect(new Uint8Array(buf)).toEqual(new Uint8Array([1, 2, 3]));
    expect(fetch).toHaveBeenCalledWith(`${RESOURCES}/sessions/shop/s1/replays/r1/streams/st/chunks/4`, expect.anything());
    // Read once for the page's life.
    await chunkFetcher('shop', 's1', 'r1')('st', 4);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
