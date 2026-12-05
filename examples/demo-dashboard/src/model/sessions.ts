// The sessions of the newest hour, from fixtures/sessions.json (scripts/generate/sessions.ts).
import fx from '../../fixtures/sessions.json';
import { shiftTimes } from '../shift';

export type AppKind = 'helper' | 'admin';
export type ReplayName = 'helper-sign' | 'admin-confirm-all';

export interface Req {
  at: number; // epoch ms
  method: string;
  path: string;
  status: number;
  ms: number;
  trace: string;
}

export interface Sess {
  id: string; // 32 hex, like a replay id
  app: AppKind;
  os: 'iOS' | 'Android' | 'Web';
  release: string;
  person: { kind: 'helper' | 'staff' | 'anonymous'; id: string };
  start: number;
  lengthMs: number;
  live: boolean;
  reqs: Req[];
  replay?: ReplayName;
  crashed?: boolean;
  client: string;
}

interface Fixture {
  generatedAt: number;
  sessions: Sess[];
  tiles: (typeof fx)["tiles"];
}
const data = shiftTimes(fx as unknown as Fixture);

export const SESSIONS: Sess[] = data.sessions;
export const sessionById = (id: string) => SESSIONS.find((s) => s.id === id || s.id.startsWith(id));

export const errs = (s: Sess) => ({
  c4: s.reqs.filter((q) => q.status >= 400 && q.status < 500).length,
  c5: s.reqs.filter((q) => q.status >= 500).length,
});

export const tiles = { live: SESSIONS.filter((s) => s.live).length, ...data.tiles };
