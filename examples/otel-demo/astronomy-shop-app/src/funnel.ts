// Funnel steps in the compact form ouo-go parses ("page:/", "page:/product/*",
// "event:add_to_cart"), joined with commas in the URL.

export interface Step {
  kind: 'page' | 'event';
  /** A path (a trailing * matches the prefix) or an event name. */
  value: string;
}

/** The Astronomy Shop's checkout path: home, a product, the cart, an order. */
export const DEFAULT_STEPS: Step[] = [
  { kind: 'page', value: '/' },
  { kind: 'page', value: '/product/*' },
  { kind: 'page', value: '/cart' },
  { kind: 'page', value: '/cart/checkout/*' },
];

export const MIN_STEPS = 2;
export const MAX_STEPS = 10;

export function formatSteps(steps: Step[]): string {
  return steps.map((s) => `${s.kind}:${s.value.trim()}`).join(',');
}

/** Splits on the commas that start a step, as ouo-go does, so a comma inside a value stays. */
export function parseSteps(v: string | null): Step[] {
  if (!v) {
    return DEFAULT_STEPS;
  }
  const out: Step[] = [];
  for (const part of v.split(',')) {
    const m = /^(page|event):(.*)$/.exec(part);
    if (m) {
      out.push({ kind: m[1] as Step['kind'], value: m[2] });
    } else if (out.length > 0) {
      out[out.length - 1].value += `,${part}`;
    }
  }
  return out.length > 0 ? out : DEFAULT_STEPS;
}

/** Why the steps cannot run yet, or undefined. */
export function stepsProblem(steps: Step[]): string | undefined {
  if (steps.length < MIN_STEPS || steps.length > MAX_STEPS) {
    return `A funnel has ${MIN_STEPS} to ${MAX_STEPS} steps.`;
  }
  const empty = steps.findIndex((s) => !s.value.trim());
  if (empty >= 0) {
    return `Step ${empty + 1} has no value.`;
  }
  const bad = steps.findIndex((s) => s.kind === 'page' && !s.value.trim().startsWith('/'));
  if (bad >= 0) {
    return `Step ${bad + 1}: a page path starts with /.`;
  }
  return undefined;
}
