import { describe, expect, it } from 'vitest';

import { DEFAULT_STEPS, formatSteps, parseSteps, stepsProblem } from './funnel';

describe('funnel steps', () => {
  it('round-trips the compact form, keeping a comma inside a value', () => {
    const v = 'page:/,page:/product/*,event:add,to_cart';
    expect(parseSteps(v)).toEqual([
      { kind: 'page', value: '/' },
      { kind: 'page', value: '/product/*' },
      { kind: 'event', value: 'add,to_cart' },
    ]);
    expect(formatSteps(parseSteps(v))).toBe(v);
  });

  it('starts from the shop checkout path', () => {
    expect(parseSteps(null)).toBe(DEFAULT_STEPS);
    expect(parseSteps('nonsense')).toBe(DEFAULT_STEPS);
  });

  it('says why steps cannot run', () => {
    expect(stepsProblem(DEFAULT_STEPS)).toBeUndefined();
    expect(stepsProblem([{ kind: 'page', value: '/' }])).toMatch(/2 to 10/);
    expect(stepsProblem([{ kind: 'page', value: '/' }, { kind: 'event', value: ' ' }])).toBe('Step 2 has no value.');
    expect(stepsProblem([{ kind: 'page', value: '/' }, { kind: 'page', value: 'cart' }])).toMatch(/starts with \//);
  });
});
