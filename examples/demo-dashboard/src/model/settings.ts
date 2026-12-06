// Settings: stores, feeds and secrets, from fixtures/settings.json (scripts/generate/settings.ts).
import fx from '../../fixtures/settings.json';
import { shiftTimes } from '../shift';

export type Health = 'ok' | 'not-set-up' | 'stale' | 'failing';
export type PageRef = { path: string; title: string };

export interface Store {
  name: string;
  usedFor: string;
  pages: PageRef[];
  host: string;
  version: string;
  ms?: number;
  state: Health;
  detail?: string;
  problem?: string;
  fix?: string;
}

export interface Feed {
  name: string;
  store: 'Loki' | 'Mimir' | 'Tempo';
  query: string;
  lastSeen: number;
  expect: string;
  state: Health;
  problem?: string;
  fix?: string;
  pages: PageRef[];
}

export interface Secret {
  name: string;
  env: string;
  unlocks: string;
  set: boolean;
  fix?: string;
}

interface Fixture {
  generatedAt: number;
  stores: Store[];
  feeds: Feed[];
  secrets: Secret[];
  envFile: string;
  provisioning: string;
  versions: { plugin: string; grafana: string };
}
const data = shiftTimes(fx as unknown as Fixture);

export const STORES = data.stores;
export const FEEDS = data.feeds;
export const SECRETS = data.secrets;
export const ENV_FILE = data.envFile;
export const PROVISIONING = data.provisioning;
export const VERSIONS = data.versions;
