import type { StreamEntry } from '../manifest';
import { playableRuns } from './assemble';

// An `rrweb/2` stream read piece by piece: every playable run, a few chunks at a time, handed to
// the player in order as they arrive. The player starts on the first full snapshot instead of
// waiting for the last chunk (a 12-chunk session used to wait for all 12 before the first frame).
// On the way, the recorded forms are defused and the page's relative asset URLs are pointed at
// the recorded site.

/** One rrweb event: `type` 2 is a full snapshot, 3 incremental, 4 meta, 5 custom. */
export interface RrwebEvent {
  type: number;
  timestamp: number;
  data?: unknown;
}

/** How far the read has come. */
export interface LoadProgress {
  done: number;
  total: number;
  bytes: number;
}

/** The chunks read at once. Over HTTP/2 the browser's 6-per-host limit is gone. */
const PARALLEL = 8;

/** A recording's events as they arrive, in order. The player listens for more. */
export class RrwebFeed {
  events: RrwebEvent[] = [];
  /** Every chunk is in (or failed). */
  done = false;
  private fns = new Set<(added: RrwebEvent[]) => void>();

  /** A feed that already holds every event of a recording. */
  static of(events: RrwebEvent[]): RrwebFeed {
    const f = new RrwebFeed();
    f.events = [...events].sort((a, b) => a.timestamp - b.timestamp);
    f.done = true;
    return f;
  }

  /** Calls fn with each later batch (and once more, empty, when the feed is done); returns the unsubscribe. */
  on(fn: (added: RrwebEvent[]) => void): () => void {
    this.fns.add(fn);
    return () => {
      this.fns.delete(fn);
    };
  }

  push(batch: RrwebEvent[]) {
    this.events.push(...batch);
    this.fns.forEach((f) => f(batch));
  }

  finish() {
    this.done = true;
    this.fns.forEach((f) => f([]));
  }

  /** Playable: a full snapshot (type 2) and something besides it. */
  get ready(): boolean {
    return this.events.length >= 2 && this.events.some((e) => e.type === 2);
  }
}

// One run's bytes become lines; a line can cross a chunk's end, so the rest is carried over.
class LineReader {
  private carry = '';
  private dec = new TextDecoder();
  read(body: ArrayBuffer, last: boolean): RrwebEvent[] {
    const text = this.carry + this.dec.decode(new Uint8Array(body), { stream: !last });
    const lines = text.split('\n');
    this.carry = last ? '' : (lines.pop() ?? '');
    const out: RrwebEvent[] = [];
    for (const line of lines) {
      if (!line.trim()) {
        continue;
      }
      try {
        out.push(JSON.parse(line) as RrwebEvent);
      } catch {
        // a torn line: skipped, as parseNdjson does
      }
    }
    return out;
  }
}

export interface LoadRrwebOptions {
  /** Called after each chunk. */
  onProgress?: (p: LoadProgress) => void;
  /** Receives the events; a new one when not given. */
  feed?: RrwebFeed;
  /** False once the caller no longer wants the events (an unmounted player): the read stops. */
  isLive?: () => boolean;
}

/**
 * Reads an `rrweb/2` stream's playable runs into a feed, in order, a few chunks at a time, and
 * resolves with every event once the last chunk is in. `fetchChunk` returns a chunk's bytes,
 * decompressed. A chunk that cannot be fetched rejects the promise; what was fed stays fed.
 */
export async function loadRrweb(
  stream: StreamEntry,
  fetchChunk: (streamId: string, sequence: number) => Promise<ArrayBuffer>,
  { onProgress, feed = new RrwebFeed(), isLive = () => true }: LoadRrwebOptions = {},
): Promise<RrwebEvent[]> {
  const runs = playableRuns(stream);
  // Each chunk with its run and whether it ends the run, in play order.
  const jobs = runs.flatMap((run, r) => run.map((c, i) => ({ seq: c.sequence, run: r, last: i === run.length - 1 })));
  const bodies = new Map<number, ArrayBuffer>();
  const progress: LoadProgress = { done: 0, total: jobs.length, bytes: 0 };
  onProgress?.({ ...progress });
  const readers = runs.map(() => new LineReader());
  const late: RrwebEvent[] = [];
  let origin = ''; // the recorded page's own address, from rrweb's meta events
  let emitted = 0;
  let newest = -Infinity;

  // Hands the chunks that are in, in order, to the feed.
  const emit = () => {
    const batch: RrwebEvent[] = [];
    while (emitted < jobs.length && bodies.has(jobs[emitted].seq)) {
      const j = jobs[emitted++];
      const events = readers[j.run].read(bodies.get(j.seq)!, j.last);
      bodies.delete(j.seq);
      events.sort((a, b) => a.timestamp - b.timestamp);
      for (const e of events) {
        if (e.type === 4) {
          const href = (e.data as { href?: string } | undefined)?.href;
          try {
            origin = href ? new URL(href).origin : origin;
          } catch {
            // keep the previous origin
          }
        }
        defuseInputs(e);
        if (origin) {
          absolutize(e, origin);
        }
        // Chunks overlap by a few events at most: one that goes back in time waits for the end.
        if (e.timestamp >= newest) {
          newest = e.timestamp;
          batch.push(e);
        } else {
          late.push(e);
        }
      }
    }
    if (batch.length && isLive()) {
      feed.push(batch);
    }
  };

  let next = 0;
  const worker = async () => {
    while (next < jobs.length && isLive()) {
      const j = jobs[next++];
      const body = await fetchChunk(stream.stream_id, j.seq);
      bodies.set(j.seq, body);
      progress.done++;
      progress.bytes += body.byteLength;
      onProgress?.({ ...progress });
      emit();
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(PARALLEL, jobs.length) }, worker));
    if (late.length && isLive()) {
      feed.push(late.sort((a, b) => a.timestamp - b.timestamp));
    }
  } finally {
    feed.finish();
  }
  return [...feed.events].sort((a, b) => a.timestamp - b.timestamp);
}

// The rrweb-snapshot serialized node and the event shapes this file touches.
interface SNode {
  tagName?: string;
  attributes?: Record<string, unknown>;
  childNodes?: SNode[];
}
type Touched =
  | {
      node?: SNode; // full snapshot
      source?: number;
      adds?: Array<{ node?: SNode }>; // incremental mutation
      attributes?: Array<{ attributes?: Record<string, unknown> }>;
    }
  | undefined;

/**
 * The replay rebuilds the recorded page's forms inside the viewer's own page, so the browser's
 * password manager and autofill treat them as real fields and pop up over the host page. Values
 * are masked at recording time; here every recorded field also becomes a read-only plain text
 * field that password managers and autofill leave alone.
 */
function defuseNode(n: SNode | undefined) {
  if (!n) {
    return;
  }
  const tag = (n.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'form') {
    const a = (n.attributes ??= {});
    if (tag === 'input' && /^(password|email|tel|search|number|url)$/i.test(String(a.type || ''))) {
      a.type = 'text';
    }
    // Chrome ignores autocomplete=off for addresses and guesses from ids, names and types,
    // but it never fills a read-only field.
    if (tag !== 'form') {
      a.readonly = '';
      a.tabindex = '-1';
    }
    for (const k of ['id', 'name', 'for']) {
      if (typeof a[k] === 'string' && a[k]) {
        a[k] = `rr-${a[k] as string}`;
      }
    }
    delete a.inputmode;
    a.autocomplete = 'off';
    a['data-1p-ignore'] = 'true';
    a['data-lpignore'] = 'true';
    a['data-bwignore'] = 'true';
    a['data-form-type'] = 'other';
  }
  n.childNodes?.forEach(defuseNode);
}

/** Defuses the recorded form fields of one event, in place. */
export function defuseInputs(e: RrwebEvent) {
  const d = e.data as Touched;
  if (!d) {
    return;
  }
  if (e.type === 2) {
    defuseNode(d.node);
  } else if (e.type === 3 && d.source === 0) {
    d.adds?.forEach((x) => defuseNode(x.node));
    // An attribute change back to type=password (a "show password" toggle).
    d.attributes?.forEach((x) => {
      if (x.attributes && /^(password|email|tel)$/i.test(String(x.attributes.type || ''))) {
        x.attributes.type = 'text';
      }
    });
  }
}

const URL_ATTRS = ['src', 'href', 'poster', 'data-src'];

const abs = (v: string, origin: string) => (v.startsWith('/') && !v.startsWith('//') ? origin + v : v);

function absAttrs(a: Record<string, unknown> | undefined, origin: string) {
  if (!a) {
    return;
  }
  for (const k of URL_ATTRS) {
    if (typeof a[k] === 'string') {
      a[k] = abs(a[k] as string, origin);
    }
  }
  for (const k of ['srcset', 'imagesrcset']) {
    if (typeof a[k] !== 'string') {
      continue;
    }
    a[k] = (a[k] as string)
      .split(',')
      .map((part) => {
        const [u, ...rest] = part.trim().split(/\s+/);
        return [abs(u, origin), ...rest].join(' ');
      })
      .join(', ');
  }
  if (typeof a.style === 'string') {
    a.style = (a.style as string).replace(/url\((['"]?)(\/[^/'")][^'")]*)\1\)/g, (_m, q: string, u: string) => `url(${q}${origin}${u}${q})`);
  }
}

function absNode(n: SNode | undefined, origin: string) {
  if (!n) {
    return;
  }
  absAttrs(n.attributes, origin);
  n.childNodes?.forEach((c) => absNode(c, origin));
}

/**
 * Points the recorded page's root-relative asset URLs (`/logo.png`, srcset, inline `url(/…)`) at
 * the recorded site, in place: replayed in the host page they would resolve against the host.
 */
export function absolutize(e: RrwebEvent, origin: string) {
  const d = e.data as Touched;
  if (!d) {
    return;
  }
  if (e.type === 2) {
    absNode(d.node, origin);
  } else if (e.type === 3 && d.source === 0) {
    d.adds?.forEach((x) => absNode(x.node, origin));
    d.attributes?.forEach((x) => absAttrs(x.attributes, origin));
  }
}
