// Access & clearance and Settings › Clearance groups, from fixtures/access.json
// (scripts/generate/access.ts): levels, the backend's routes, holders and the clearance audit log.
import fx from '../../fixtures/access.json';
import { shiftTimes } from '../shift';

export interface RouteRule {
  route: string;
  section: string;
  path?: string; // the page it serves
  what: string;
  level: number;
  identity?: string; // removed below c3
}

export interface Holder {
  name: string;
  level: number; // 0: no clearance group
  grafana: string;
  sentry: boolean;
  enabled: boolean;
}

export interface AuditRow {
  at: number;
  who: string;
  you: boolean;
  level: number;
  viewerLevel: number;
  object: string;
  to: string; // the page it opened
  path: string;
}

interface Fixture {
  generatedAt: number;
  realmFile: string;
  levels: { level: number; unlocks: string; group: string; howTo: string }[];
  routes: RouteRule[];
  holders: Holder[];
  audit: AuditRow[];
}
const data = shiftTimes(fx as unknown as Fixture);

export const REALM_FILE = data.realmFile;
export const LEVEL_TEXT = data.levels;
export const ROUTES = data.routes;
export const HOLDERS = data.holders;
export const AUDIT = data.audit;
export const holdersAt = (level: number) => HOLDERS.filter((h) => h.level === level).length;
