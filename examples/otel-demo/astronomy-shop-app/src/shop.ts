// What the shop's numbers mean: the order chain, the flows, the SLOs and their error budget,
// the business alerts and the platforms. The backend reads the numbers (GET /shop,
// pkg/plugin/shop.go); everything a page says about them is decided here, so it is tested.

/** GET /shop. Counts are over the page's range; `sli` is over the SLO window. */
export interface ShopNumbers {
  from: number;
  to: number;
  flags: Array<{ key: string; variant: string }>;
  live_sessions: Record<string, number>;
  health: Record<string, { total: number; healthy: number; errored: number; crashed: number }>;
  product_views: number;
  cart_adds: number;
  checkouts: number;
  checkouts_failed: number;
  orders: number;
  /** Orders placed until a minute before `to`: their email and tracking id had time to land. */
  orders_settled: number;
  revenue: Record<string, number>;
  payments: number;
  payments_declined: number;
  emails: number;
  shipped: number;
  calls: Record<string, number>;
  span_errors: Record<string, number>;
  error_logs: Record<string, number>;
  slowest: Array<{ service: string; name: string; p95_ms: number }>;
  web_vitals: Record<string, number>;
  user_errors: Array<{ service: string; type: string; message: string; view: string; path: string; status: string; count: number }>;
  sli: Record<string, { good: number; total: number }>;
  errors?: Record<string, string>;
}

export const WEB = 'frontend-web';
export const APP = 'react-native-app';
/** Days of the error budget's window (pkg/plugin SLOWindow). */
export const SLO_DAYS = 7;

export type Tone = 'healthy' | 'watch' | 'broken';

// --- formatting ---

/** 1,234 */
export const int = (v: number) => Math.round(v).toLocaleString('en-US');

/** 3.27 M, 702 k, 940 */
export function compact(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e6) {
    return `${(v / 1e6).toFixed(2)} M`;
  }
  if (a >= 1e4) {
    return `${Math.round(v / 1e3)} k`;
  }
  return int(v);
}

/** 99.5 %, 97.25 %: two decimals only near the top, where SLOs live. */
export function percent(ratio: number): string {
  const p = ratio * 100;
  return p >= 99 && p < 100 ? `${p.toFixed(2)} %` : `${p.toFixed(1)} %`;
}

/** USD 3.27 M · CAD 702 k, largest first. */
export function money(revenue: Record<string, number>): string {
  const parts = Object.entries(revenue)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([c, v]) => `${c} ${compact(v)}`);
  return parts.length ? parts.join(' · ') : 'no revenue';
}

const largest = (m: Record<string, number>) => Object.entries(m).sort((a, b) => b[1] - a[1]);
/** The largest currency alone, and the others. */
export const top = (m: Record<string, number>) => Object.fromEntries(largest(m).slice(0, 1));
export const rest = (m: Record<string, number>) => Object.fromEntries(largest(m).slice(1));

const sum = (m: Record<string, number>, keys?: string[]) =>
  (keys ?? Object.keys(m)).reduce((acc, k) => acc + (m[k] ?? 0), 0);

// --- business alerts: outcomes that should exist but do not ---

export interface BusinessAlert {
  key: string;
  name: string;
  flow: FlowId | 'web' | 'mobile';
  count: number;
  /** What the count is. */
  unit: string;
  firing: boolean;
}

export function alerts(n: ShopNumbers): BusinessAlert[] {
  const a = (key: string, name: string, flow: BusinessAlert['flow'], count: number, unit: string): BusinessAlert => ({
    key,
    name,
    flow,
    count: Math.max(0, Math.round(count)),
    unit,
    firing: Math.round(count) > 0,
  });
  const web = n.health[WEB];
  const app = n.health[APP];
  const list = [
    a('payments_declined', 'Payments declined', 'F3', n.payments_declined, 'charges refused'),
    a('checkouts_failed', 'Checkouts that ended in an error', 'F3', n.checkouts_failed, 'PlaceOrder errors'),
    a('no_email', 'Paid orders with no confirmation email', 'F4', n.orders_settled - n.emails, 'orders'),
    a('no_tracking', 'Paid orders with no tracking id', 'F4', n.orders_settled - n.shipped, 'orders'),
    a('cart_failed', 'Add to cart failed', 'F2', n.span_errors['cart'] ?? 0, 'cart calls in error'),
    a('catalog_failed', 'Product catalog failed', 'F1', n.span_errors['product-catalog'] ?? 0, 'catalog calls in error'),
    a('recs_failed', 'Recommendations or ads failed', 'F5', sum(n.span_errors, ['recommendation', 'ad']), 'calls in error'),
    a('currency_failed', 'Currency conversion failed', 'F6', n.span_errors['currency'] ?? 0, 'calls in error'),
    a('web_errors', 'Web sessions where the shopper saw an error', 'web', web?.errored ?? 0, 'sessions'),
    a('app_crashes', 'App sessions that crashed', 'mobile', app?.crashed ?? 0, 'sessions'),
  ];
  return list.sort((x, y) => Number(y.firing) - Number(x.firing) || y.count - x.count);
}

// --- SLOs and the error budget ---

export type Verdict = 'Feature freeze' | 'Reliability first' | 'Ship features' | 'Too few events';

/** Fewer events than this in the window judge nothing: two app sessions, one crashed, is not 50 %. */
export const MIN_EVENTS = 50;

export interface Slo {
  key: string;
  name: string;
  flow: string;
  target: number;
  now?: number;
  /** 1 = the whole budget left, 0 = spent, below 0 = overspent. */
  budgetLeft?: number;
  verdict: Verdict;
  events: number;
}

const SLOS: Array<Pick<Slo, 'key' | 'name' | 'flow' | 'target'>> = [
  { key: 'checkout', name: 'Checkout succeeds', flow: 'F3', target: 0.99 },
  { key: 'payment', name: 'Payment is charged', flow: 'F3', target: 0.995 },
  { key: 'cart', name: 'Add to cart succeeds', flow: 'F2', target: 0.999 },
  { key: 'product_page', name: 'Product page answers within 1.024 s', flow: 'F1', target: 0.99 },
  { key: 'lcp', name: 'Good LCP (< 2.5 s)', flow: 'F1', target: 0.9 },
  { key: 'web_sessions', name: 'Web sessions without an error', flow: 'web', target: 0.99 },
  { key: 'app_crash_free', name: 'App sessions crash-free', flow: 'mobile', target: 0.998 },
];

export function verdict(budgetLeft: number | undefined): Verdict {
  if (budgetLeft === undefined) {
    return 'Too few events';
  }
  if (budgetLeft < 0) {
    return 'Feature freeze';
  }
  return budgetLeft < 0.25 ? 'Reliability first' : 'Ship features';
}

/** The SLOs, closest to the line first; those without events last. */
export function slos(n: ShopNumbers): Slo[] {
  return SLOS.map((d): Slo => {
    const s = n.sli[d.key];
    if (!s || s.total < MIN_EVENTS) {
      return { ...d, now: s && s.total > 0 ? s.good / s.total : undefined, verdict: 'Too few events', events: s?.total ?? 0 };
    }
    const now = Math.min(1, s.good / s.total);
    const budgetLeft = 1 - (1 - now) / (1 - d.target);
    return { ...d, now, budgetLeft, verdict: verdict(budgetLeft), events: s.total };
  }).sort((a, b) => (a.budgetLeft ?? Infinity) - (b.budgetLeft ?? Infinity));
}

/** 15 %, -40 %, or "spent 32×" once the failures are more than twice the allowed. */
export function budget(left: number): string {
  return left >= -1 ? `${Math.round(left * 100)} %` : `spent ${Math.round(1 - left)}×`;
}

/** "1 session", "2 sessions". */
export const plural = (n: number, one: string, many = `${one}s`) => `${int(n)} ${Math.round(n) === 1 ? one : many}`;

/** "Checkout succeeds is frozen; Product page answers within 1.024 s comes first." */
export function policy(list: Slo[]): string {
  const frozen = list.filter((s) => s.verdict === 'Feature freeze').map((s) => s.name);
  const first = list.filter((s) => s.verdict === 'Reliability first').map((s) => s.name);
  if (!frozen.length && !first.length) {
    return 'Every SLO has budget left: ship features.';
  }
  const parts = [];
  if (frozen.length) {
    parts.push(`${frozen.join(', ')} ${frozen.length > 1 ? 'are' : 'is'} over budget: freeze features there`);
  }
  if (first.length) {
    parts.push(`${first.join(', ')} ${first.length > 1 ? 'come' : 'comes'} first`);
  }
  return `${parts.join('; ')}.`;
}

// --- the order chain ---

export interface ChainStep {
  key: string;
  title: string;
  value: string;
  lines: string[];
  tone: Tone;
  /** The value is a good thing (revenue): not coloured by the tone. */
  plain?: boolean;
  /** The page that explains the step. */
  page: string;
}

const toneOf = (bad: number, of: number, brokenAt = 0.01): Tone =>
  bad <= 0 ? 'healthy' : of > 0 && bad / of >= brokenAt ? 'broken' : 'watch';

export function chain(n: ShopNumbers): ChainStep[] {
  // Sessions started in the range: the same totals as the Health page.
  const web = n.health[WEB]?.total ?? 0;
  const app = n.health[APP]?.total ?? 0;
  const noEmail = Math.max(0, n.orders_settled - n.emails);
  const noTracking = Math.max(0, n.orders_settled - n.shipped);
  const cartErrors = n.span_errors['cart'] ?? 0;
  const paid = n.checkouts - n.checkouts_failed;
  return [
    {
      key: 'visits',
      title: 'Shoppers',
      value: int(web + app),
      lines: [`sessions: web ${int(web)} · app ${int(app)}`, `${int(n.product_views)} product pages opened`],
      tone: 'healthy',
      page: 'sessions',
    },
    {
      key: 'cart',
      title: 'Cart',
      value: int(n.cart_adds),
      lines: ['items added to carts', cartErrors > 0 ? `${int(cartErrors)} add-to-cart calls failed` : 'no add-to-cart failed'],
      tone: toneOf(cartErrors, n.cart_adds + cartErrors),
      page: 'flows',
    },
    {
      key: 'checkout',
      title: 'Checkout',
      value: n.checkouts > 0 ? percent(paid / n.checkouts) : 'no checkout',
      lines: [`${int(paid)} of ${int(n.checkouts)} checkouts paid`, n.checkouts_failed > 0 ? `${int(n.checkouts_failed)} ended in an error` : 'none failed'],
      tone: toneOf(n.checkouts_failed, n.checkouts),
      page: 'funnels',
    },
    {
      key: 'payment',
      title: 'Payment',
      value: money(top(n.revenue)),
      lines: [
        [`${int(n.payments)} charges`, money(rest(n.revenue))].filter((l) => l !== 'no revenue').join(' · '),
        n.payments_declined > 0 ? `${int(n.payments_declined)} declined` : 'none declined',
      ],
      tone: toneOf(n.payments_declined, n.payments + n.payments_declined),
      plain: true,
      page: 'flows',
    },
    {
      key: 'email',
      title: 'Confirmation',
      value: int(n.emails),
      lines: [`emails for ${int(n.orders)} orders`, noEmail > 0 ? `${int(noEmail)} orders got no email` : 'every order got one'],
      tone: toneOf(noEmail, n.orders_settled, 0),
      page: 'flows',
    },
    {
      key: 'shipping',
      title: 'Shipping',
      value: int(n.shipped),
      lines: ['orders shipped with a tracking id', noTracking > 0 ? `${int(noTracking)} orders not shipped` : 'every order shipped'],
      tone: toneOf(noTracking, n.orders_settled, 0),
      page: 'flows',
    },
  ];
}

// --- flows ---

export type FlowId = 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6';

export interface Flow {
  id: FlowId;
  name: string;
  question: string;
  path: string;
  now: string;
  nowSub: string;
  tone: Tone;
  alerts: BusinessAlert[];
  slos: Slo[];
  callsPerDay: number;
  errorRate?: number;
}

export function flows(n: ShopNumbers): Flow[] {
  const days = Math.max(1 / 1440, (n.to - n.from) / 86_400_000);
  const al = alerts(n);
  const sl = slos(n);
  const lcp = n.web_vitals['lcp'];
  const paid = n.checkouts - n.checkouts_failed;
  const def: Array<Omit<Flow, 'tone' | 'alerts' | 'slos' | 'callsPerDay' | 'errorRate'> & { services: string[] }> = [
    {
      id: 'F1',
      name: 'Browse products',
      question: 'Do shoppers find products, and do product pages load fast?',
      path: 'home → product list → product page',
      now: lcp !== undefined ? `LCP p75 ${Math.round(lcp)} ms` : 'no LCP',
      nowSub: `${int(n.product_views)} product pages opened`,
      services: ['product-catalog', 'image-provider'],
    },
    {
      id: 'F2',
      name: 'Cart',
      question: 'Do shoppers get what they want into their cart?',
      path: 'add to cart → cart page',
      now: `${int(n.cart_adds)} items added`,
      nowSub: `${int(n.span_errors['cart'] ?? 0)} cart calls in error`,
      services: ['cart'],
    },
    {
      id: 'F3',
      name: 'Checkout & payment',
      question: 'Does every checkout become a paid order?',
      path: 'checkout → quote → payment → order',
      now: n.checkouts > 0 ? `${percent(paid / n.checkouts)} paid` : 'no checkout',
      nowSub: `${int(paid)} of ${int(n.checkouts)} checkouts · ${money(n.revenue)}`,
      services: ['checkout', 'payment', 'quote'],
    },
    {
      id: 'F4',
      name: 'Confirmation & shipping',
      question: 'Does every paid order get its email and a tracking id?',
      path: 'order → email → shipping',
      now: n.orders_settled > 0 ? `${percent(Math.min(n.emails, n.orders_settled) / n.orders_settled)} confirmed` : 'no order',
      nowSub: `${int(n.emails)} emails · ${int(n.shipped)} tracking ids for ${int(n.orders)} orders`,
      services: ['email', 'shipping'],
    },
    {
      id: 'F5',
      name: 'Recommendations & ads',
      question: 'Do product pages show recommendations and ads?',
      path: 'product page → recommendations, ads',
      now: `${int(sum(n.span_errors, ['recommendation', 'ad']))} calls in error`,
      nowSub: 'not on the order path: a failure costs sales, not orders',
      services: ['recommendation', 'ad'],
    },
    {
      id: 'F6',
      name: 'Currency',
      question: 'Are prices converted for every shopper?',
      path: 'currency list → conversion',
      now: `${int(n.calls['currency'] ?? 0)} conversions`,
      nowSub: `${int(n.span_errors['currency'] ?? 0)} in error`,
      services: ['currency'],
    },
  ];
  return def.map(({ services, ...f }) => {
    const calls = sum(n.calls, services);
    const errs = sum(n.span_errors, services);
    const fa = al.filter((a) => a.flow === f.id);
    const fs = sl.filter((s) => s.flow === f.id);
    const tone: Tone = fa.some((a) => a.firing && a.flow !== 'F5')
      ? 'broken'
      : fa.some((a) => a.firing) || fs.some((s) => s.verdict === 'Reliability first' || s.verdict === 'Feature freeze')
        ? 'watch'
        : 'healthy';
    return { ...f, tone, alerts: fa, slos: fs, callsPerDay: calls / days, errorRate: calls > 0 ? errs / calls : undefined };
  });
}

// --- platforms ---

export interface Platforms {
  web: { sessions: number; healthy?: number; errored: number; lcp?: number; inp?: number; cls?: number; live: number };
  app: { sessions: number; crashFree?: number; crashed: number; live: number };
  backend: { calls: number; perMinute: number; errors: number; slowest?: { name: string; p95_ms: number } };
}

export function platforms(n: ShopNumbers): Platforms {
  const minutes = Math.max(1, (n.to - n.from) / 60_000);
  const w = n.health[WEB];
  const a = n.health[APP];
  const front = n.calls['frontend-proxy'] ?? 0;
  // Errors the shop's services answered: not the platform's own (flagd's evaluation errors are
  // flags that are off by design, rum-api and muninn are ouo's).
  const errors = Object.entries(n.span_errors)
    .filter(([s]) => !['flagd', 'rum-api', 'muninn', 'frontend-proxy'].includes(s))
    .reduce((acc, [, v]) => acc + v, 0);
  return {
    web: {
      sessions: w?.total ?? 0,
      healthy: w && w.total > 0 ? w.healthy / w.total : undefined,
      errored: w?.errored ?? 0,
      lcp: n.web_vitals['lcp'],
      inp: n.web_vitals['inp'],
      cls: n.web_vitals['cls'],
      live: n.live_sessions[WEB] ?? 0,
    },
    app: {
      sessions: a?.total ?? 0,
      crashFree: a && a.total > 0 ? (a.total - a.crashed) / a.total : undefined,
      crashed: a?.crashed ?? 0,
      live: n.live_sessions[APP] ?? 0,
    },
    backend: { calls: front, perMinute: front / minutes, errors, slowest: n.slowest[0] },
  };
}

/** The banner: the demo's feature flags that are on explain most of what is red. */
export function flagLine(flags: ShopNumbers['flags']): string {
  return flags.map((f) => `${f.key} (${f.variant})`).join(', ');
}
