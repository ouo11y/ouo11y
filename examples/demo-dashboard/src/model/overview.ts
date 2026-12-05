// The Overview's data, from fixtures/overview.json (scripts/generate/overview.ts).
import fx from '../../fixtures/overview.json';
import type { Tone } from '../ui';
import { DAY, day, daysToClose, monthEnd } from './core';
import { shiftTimes } from '../shift';

export interface ChainCard {
  flow: string;
  title: string;
  value: string;
  tone: Tone;
  lines: string[];
}

export interface Slo {
  id: string;
  name: string;
  flow: string;
  target: number;
  now: number;
  budgetLeft: number;
}

export interface BizAlert {
  n: number;
  name: string;
  feature: string;
  flow: string;
  now: number;
  window: string;
  firing: boolean;
}

export interface Attention {
  what: string;
  to: string;
  where: string;
  since: string;
  tag: string;
}

export const policyOf = (left: number): { label: string; tone: Tone } =>
  left < 0 ? { label: 'Feature freeze', tone: 'red' } : left < 25 ? { label: 'Reliability first', tone: 'orange' } : { label: 'Ship features', tone: 'green' };

const data = shiftTimes(fx as unknown as Omit<typeof fx, "chain" | "slos" | "bizAlerts" | "attention"> & { chain: ChainCard[]; slos: Slo[]; bizAlerts: BizAlert[]; attention: Attention[] });

export const closeBanner = {
  days: daysToClose,
  text: `Next peak ${day(monthEnd)} – ${day(monthEnd + 2 * DAY)}. Last close (${data.lastClose}): 96.4 % confirmed, Confirm-All ran ${day(data.confirmAllAt)}.`,
};
export const { chain, slos, bizAlerts, platforms, attention } = data;
