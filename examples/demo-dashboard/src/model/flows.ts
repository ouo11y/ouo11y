// Tendlo's nine business flows in money-chain order, from fixtures/flows.json
// (scripts/generate/flows.ts), with each flow's state from its features and alerts.
import fx from '../../fixtures/flows.json';
import { ALERTS, type Alert } from './alerts';
import { NOW } from './core';
import { FEATURES, apiOf, routesOf, verdictOf, type Api, type Feature, type Health } from './features';

export interface Kpi {
  label: string;
  value: string;
  sub: string;
  /** A tile backed by a business alert: links to it and shows its state. */
  alert?: number;
}

export interface FunnelStep {
  label: string;
  /** The route that makes the step, or a column that records it. */
  route?: string;
  column?: string;
  n: number;
}

export interface FlowDef {
  id: string; // F1
  n: string; // 2.1
  title: string;
  name: string;
  question: string;
  about: string;
  path: string;
  now: { v: string; unit: string; sub: string };
  kpis: Kpi[];
  trend?: { title: string; values: number[] };
  funnel?: { steps: FunnelStep[]; note?: string };
  /** Business numbers per month for the "6 months" column (oldest first); none for weekly-only flows. */
  sixMonths?: number[];
}

export const FLOWS: FlowDef[] = (fx as unknown as { flows: FlowDef[] }).flows;

export const flowOf = (id: string) => FLOWS.find((f) => f.id.toLowerCase() === id.toLowerCase());
export const featuresOf = (flow: string) => FEATURES.filter((f) => f.flow === flow);
export const alertsOfFlow = (flow: string) => ALERTS.filter((a) => a.flow === flow);

export interface FlowState {
  health: Health | 'none';
  features: Feature[];
  broken: number;
  watch: number;
  firing: Alert[];
  alerts: Alert[];
  api: Api;
}

/** A flow is broken when a feature in it is broken or one of its alerts fires. */
export function flowState(id: string): FlowState {
  const features = featuresOf(id);
  const v = features.map(verdictOf);
  const alerts = alertsOfFlow(id);
  const firing = alerts.filter((a) => a.state === 'firing');
  const broken = v.filter((x) => x.health === 'broken').length;
  const watch = v.filter((x) => x.health === 'watch').length;
  const health = broken || firing.length ? 'broken' : watch ? 'watch' : alerts.length ? 'healthy' : 'none';
  return { health, features, broken, watch, firing, alerts, api: apiOf(routesOf(features.map((f) => f.id))) };
}

/** The last six full months, oldest first: "Jun 2026". */
export const SIX_MONTHS = Array.from({ length: 6 }, (_, i) => {
  const d = new Date(NOW);
  return new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' }).format(new Date(d.getFullYear(), d.getMonth() - 6 + i, 15));
});
