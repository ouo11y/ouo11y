// Session health per group (all sessions, a service, or a service's release) over the
// slices of the range, from the backend's HealthAnswer.
import type { HealthAnswer, HealthBucket } from './api';

export type GroupBy = 'all' | 'service' | 'release';

export interface Counts {
  total: number;
  healthy: number;
  errored: number;
  crashed: number;
}

export interface GroupRow {
  key: string;
  whole: Counts;
  slices: Counts[];
}

const zero = (): Counts => ({ total: 0, healthy: 0, errored: 0, crashed: 0 });

function add(c: Counts, b: HealthBucket) {
  c.total += b.total;
  c.healthy += b.healthy;
  c.errored += b.errored;
  c.crashed += b.crashed;
}

export function groupKey(b: HealthBucket, by: GroupBy): string {
  if (by === 'all') {
    return 'All sessions';
  }
  const svc = b.service_name || '(no service)';
  return by === 'service' ? svc : `${svc} ${b.service_version || '(no version)'}`;
}

/** One row per group, largest first, with its counts over the whole range and per slice. */
export function groupRows(h: HealthAnswer, by: GroupBy): GroupRow[] {
  const rows = new Map<string, GroupRow>();
  const row = (key: string) => {
    let r = rows.get(key);
    if (!r) {
      r = { key, whole: zero(), slices: h.series.map(zero) };
      rows.set(key, r);
    }
    return r;
  };
  for (const b of h.buckets ?? []) {
    add(row(groupKey(b, by)).whole, b);
  }
  h.series.forEach((p, i) => {
    for (const b of p.buckets ?? []) {
      add(row(groupKey(b, by)).slices[i], b);
    }
  });
  return [...rows.values()].sort((a, b) => b.whole.total - a.whole.total || a.key.localeCompare(b.key));
}

/** A share in percent, 0 for an empty slice. */
export const share = (n: number, c: Counts) => (c.total > 0 ? (n / c.total) * 100 : 0);
