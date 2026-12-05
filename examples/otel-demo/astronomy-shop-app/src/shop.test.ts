import { describe, expect, it } from 'vitest';

import { type ShopNumbers, alerts, budget, chain, compact, flows, money, percent, platforms, plural, policy, slos, verdict } from './shop';

// The env beta-demo after the load test with paymentFailure on, rounded.
const n: ShopNumbers = {
  from: 0,
  to: 86_400_000,
  flags: [{ key: 'paymentFailure', variant: '50%' }],
  live_sessions: { 'frontend-web': 3 },
  health: {
    'frontend-web': { total: 1096, healthy: 1054, errored: 42, crashed: 0 },
    'react-native-app': { total: 2, healthy: 1, errored: 0, crashed: 1 },
  },
  product_views: 19835,
  cart_adds: 4201,
  checkouts: 1552,
  checkouts_failed: 254,
  orders: 1296,
  orders_settled: 1290,
  revenue: { CAD: 702135, USD: 3270214 },
  payments: 1296,
  payments_declined: 254,
  emails: 1296,
  shipped: 1296,
  calls: { checkout: 1552, payment: 1552, cart: 17853, 'frontend-proxy': 132992, flagd: 98604 },
  span_errors: { checkout: 254, payment: 254, cart: 57, flagd: 101, 'frontend-proxy': 203 },
  error_logs: { payment: 7 },
  slowest: [{ service: 'frontend', name: 'POST /api/checkout', p95_ms: 154 }],
  web_vitals: { lcp: 600, inp: 64, cls: 0.16 },
  user_errors: [],
  sli: {
    checkout: { good: 1298, total: 1552 },
    payment: { good: 1298, total: 1552 },
    cart: { good: 4206, total: 4206 },
    lcp: { good: 1015, total: 1033 },
    web_sessions: { good: 1054, total: 1096 },
  },
};

describe('formatting', () => {
  it('writes money by currency, largest first', () => {
    expect(money(n.revenue)).toBe('USD 3.27 M · CAD 702 k');
    expect(money({})).toBe('no revenue');
    expect(compact(940)).toBe('940');
  });

  it('shows two decimals only near 100 %', () => {
    expect(percent(0.9957)).toBe('99.57 %');
    expect(percent(0.836)).toBe('83.6 %');
    expect(percent(1)).toBe('100.0 %');
  });
});

describe('the order chain', () => {
  const c = chain(n);
  const step = (k: string) => c.find((s) => s.key === k)!;

  it('goes shopper → cart → checkout → payment → confirmation → shipping', () => {
    expect(c.map((s) => s.key)).toEqual(['visits', 'cart', 'checkout', 'payment', 'email', 'shipping']);
  });

  it('breaks at checkout and payment when a sixth of the checkouts fail', () => {
    expect(step('checkout').value).toBe('83.6 %');
    expect(step('checkout').lines).toContain('254 ended in an error');
    expect(step('checkout').tone).toBe('broken');
    expect(step('payment').value).toBe('USD 3.27 M');
    expect(step('payment').lines[0]).toBe('1,296 charges · CAD 702 k');
    expect(step('payment').plain).toBe(true);
    expect(step('payment').tone).toBe('broken');
  });

  it('says every order was confirmed and shipped', () => {
    expect(step('email').tone).toBe('healthy');
    expect(step('email').lines).toContain('every order got one');
    expect(step('shipping').tone).toBe('healthy');
  });

  it('flags a settled order without its email at once', () => {
    expect(chain({ ...n, emails: 1289 }).find((s) => s.key === 'email')!.tone).toBe('broken');
  });

  it('does not flag orders of the last minute whose email is still on its way', () => {
    // 1,296 orders, 1,290 of them settled, 1,290 emails: the 6 newest are not missing yet.
    expect(chain({ ...n, emails: 1290 }).find((s) => s.key === 'email')!.tone).toBe('healthy');
    expect(alerts({ ...n, emails: 1290 }).find((a) => a.key === 'no_email')!.firing).toBe(false);
  });

  it('counts shoppers from the health totals, like the Health page', () => {
    expect(step('visits').value).toBe('1,098');
    expect(step('visits').lines[0]).toBe('sessions: web 1,096 · app 2');
  });
});

describe('SLOs', () => {
  const sl = slos(n);

  it('puts the SLO closest to the line first and those without events last', () => {
    expect(sl[0].key).toMatch(/checkout|payment/);
    expect(sl[sl.length - 1].verdict).toBe('Too few events');
    expect(sl.find((s) => s.key === 'product_page')?.verdict).toBe('Too few events');
  });

  it('spends the budget: 83.6 % against 99 % is far over', () => {
    const c = sl.find((s) => s.key === 'checkout')!;
    expect(c.now).toBeCloseTo(0.836, 3);
    expect(c.budgetLeft!).toBeLessThan(-10);
    expect(c.verdict).toBe('Feature freeze');
    const lcp = sl.find((s) => s.key === 'lcp')!;
    expect(lcp.verdict).toBe('Ship features');
  });

  it('has a verdict for each budget', () => {
    expect(verdict(-0.1)).toBe('Feature freeze');
    expect(verdict(0.1)).toBe('Reliability first');
    expect(verdict(0.5)).toBe('Ship features');
    expect(verdict(undefined)).toBe('Too few events');
  });

  it('says what to do this week', () => {
    expect(policy(sl)).toBe('Payment is charged, Checkout succeeds, Web sessions without an error are over budget: freeze features there.');
    expect(policy(slos({ ...n, sli: {} }))).toBe('Every SLO has budget left: ship features.');
  });
});

describe('budget and words', () => {
  it('writes a budget spent many times over as a multiple', () => {
    expect(budget(0.15)).toBe('15 %');
    expect(budget(-0.4)).toBe('-40 %');
    expect(budget(-249)).toBe('spent 250×');
  });

  it('judges no SLO on a handful of events', () => {
    const app = slos({ ...n, sli: { app_crash_free: { good: 1, total: 2 } } }).find((s) => s.key === 'app_crash_free')!;
    expect(app.verdict).toBe('Too few events');
    expect(app.now).toBe(0.5);
  });

  it('counts in words', () => {
    expect(plural(1, 'session')).toBe('1 session');
    expect(plural(1296, 'record')).toBe('1,296 records');
  });
});

describe('business alerts and flows', () => {
  it('lists the firing alerts first, biggest first', () => {
    const al = alerts(n);
    expect(al.filter((a) => a.firing).map((a) => a.key)).toEqual(['payments_declined', 'checkouts_failed', 'cart_failed', 'web_errors', 'app_crashes']);
    expect(al.find((a) => a.key === 'no_email')!.firing).toBe(false);
  });

  it('marks checkout & payment and cart broken, confirmation healthy', () => {
    const f = Object.fromEntries(flows(n).map((x) => [x.id, x]));
    expect(f.F3.tone).toBe('broken');
    expect(f.F2.tone).toBe('broken');
    expect(f.F4.tone).toBe('healthy');
    expect(f.F3.now).toBe('83.6 % paid');
    expect(f.F3.callsPerDay).toBe(1552 * 2 + 0);
  });
});

describe('platforms', () => {
  it('counts only the shop services\' errors, not flagd\'s or the proxy\'s', () => {
    const p = platforms(n);
    expect(p.backend.errors).toBe(254 + 254 + 57);
    expect(p.backend.perMinute).toBeCloseTo(132992 / 1440, 5);
    expect(p.web.healthy).toBeCloseTo(1054 / 1096, 5);
    expect(p.app.crashFree).toBe(0.5);
  });
});
