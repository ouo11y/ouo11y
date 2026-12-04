import { describe, expect, it } from 'vitest';

import type { HealthAnswer, HealthBucket } from './api';
import { groupRows, share } from './health';

const b = (service: string, version: string, healthy: number, errored: number, crashed: number): HealthBucket => ({
  platform: '',
  service_name: service,
  service_version: version,
  total: healthy + errored + crashed,
  healthy,
  errored,
  crashed,
  healthy_pct: 0,
  errored_pct: 0,
  crashed_pct: 0,
});

const answer: HealthAnswer = {
  buckets: [b('web', '1.0', 3, 1, 0), b('web', '1.1', 1, 0, 0), b('app', '2.0', 1, 0, 1)],
  totals: b('', '', 5, 1, 1),
  truncated: false,
  series: [
    { from: '', to: '', totals: b('', '', 4, 0, 0), buckets: [b('web', '1.0', 3, 0, 0), b('app', '2.0', 1, 0, 0)] },
    { from: '', to: '', totals: b('', '', 0, 0, 0), buckets: null },
    { from: '', to: '', totals: b('', '', 1, 1, 1), buckets: [b('web', '1.0', 0, 1, 0), b('web', '1.1', 1, 0, 0), b('app', '2.0', 0, 0, 1)] },
  ],
};

describe('health rows', () => {
  it('groups by service, largest first, with a column per slice', () => {
    const rows = groupRows(answer, 'service');
    expect(rows.map((r) => r.key)).toEqual(['web', 'app']);
    expect(rows[0].whole).toEqual({ total: 5, healthy: 4, errored: 1, crashed: 0 });
    expect(rows[0].slices.map((c) => c.total)).toEqual([3, 0, 2]);
    expect(rows[1].slices[2]).toEqual({ total: 1, healthy: 0, errored: 0, crashed: 1 });
  });

  it('groups by release and in total', () => {
    expect(groupRows(answer, 'release').map((r) => r.key)).toEqual(['web 1.0', 'app 2.0', 'web 1.1']);
    const all = groupRows(answer, 'all');
    expect(all).toHaveLength(1);
    expect(all[0].whole.total).toBe(7);
    expect(all[0].slices.map((c) => c.total)).toEqual([4, 0, 3]);
  });

  it('shares an empty slice as 0', () => {
    expect(share(1, { total: 0, healthy: 0, errored: 0, crashed: 0 })).toBe(0);
    expect(share(1, { total: 4, healthy: 3, errored: 1, crashed: 0 })).toBe(25);
  });
});
