// The People pages' data, from fixtures/people.json (scripts/generate/people.ts): helpers, clients,
// staff and anonymous phones of the fictional Tendlo. The ids are fixed when the fixture is
// written: every helper, client and anonymous phone any page links to has a record.
import fx from '../../fixtures/people.json';
import { shiftTimes } from '../shift';
import { SESSIONS, type Sess } from './sessions';

export interface Count {
  value: string;
  n: number;
}

export type Close = { text: string; tone: 'good' | 'warn' | 'bad' | 'quiet' };

export interface HelperClient {
  client: string;
  since: number;
  close: Close;
  lastSigned: number;
  thisSigned: number;
  thisPlanned: number;
  lastVisit: number;
}

interface HelperRow {
  id: string;
  name: string;
  phone: string;
  address: string;
  sessions: string[]; // session ids, newest first
  firstSeen: number;
  lastSeen: number;
  requests: number;
  /** Requests per calendar day: `at` is the day's noon. */
  days: { at: number; n: number }[];
  byHour: number[];
  ips: Count[];
  userAgents: Count[];
  versions: Count[];
  errors4xx: number;
  errors5xx: number;
  appErrors: number;
  errors: { title: string; culprit: string; platform: string; events: number; lastSeen: number; fatal: boolean }[];
  clients: HelperClient[];
  invoice: { status: 'confirmed' | 'exported' | 'open'; amount: number; hours: number };
  onboarding: { done: boolean; at: number };
}
export type Helper = Omit<HelperRow, 'sessions'> & { sessions: Sess[] };

export interface Client {
  id: string;
  known: boolean;
  name: string;
  phone: string;
  address: string;
  care: string;
  since: number;
  status: string;
  channel: { email: boolean; post: boolean };
  /** `month`: a time inside that month. */
  budget: { month: number; hours: number; setAt: number }[];
  orders: { id: string; created: number; loops: number; invited: number; state: Close; helper?: string; auto: boolean }[];
  helpers: (HelperClient & { helper: string })[];
  invoices: { id: string; date: number; status: string; paid: boolean; amount: number; delivery: Close }[];
  touches: { at: number; staff: string; method: string; path: string; status: number; trace: string }[];
}

interface StaffRow {
  id: string;
  name: string;
  email: string;
  team: string;
  sessions: string[];
  lastSeen: number;
  firstSeen: number;
  requests: number;
  errors4xx: number;
  errors5xx: number;
  days: { at: number; n: number }[];
  byHour: number[];
  routes: Count[];
  failed: { at: number; status: number; path: string; trace: string }[];
  runs: { id: string; at: number; what: string; status: 'done' | 'failed' | 'running'; result: string }[];
  errors: { title: string; culprit: string; events: number; lastSeen: number }[];
  ips: Count[];
  userAgents: Count[];
}
export type Staff = Omit<StaffRow, 'sessions'> & { sessions: Sess[] };

export interface Anonymous {
  replay: string;
  session?: Sess;
  start: number;
  end: number;
  os: string;
  device: string;
  release: string;
  failedLogins: number;
  logins: number;
  crashed: boolean;
  steps: { at: number; side: 'app' | 'request'; what: string; bad: boolean; trace?: string }[];
}
type AnonymousRow = Omit<Anonymous, 'session'>;

interface Fixture {
  generatedAt: number;
  summary: { helpers: number; admins: number; logins: number; loginsFailed: number; anonymousSessions: number; anonymousRequests: number };
  helpers: HelperRow[];
  clients: Omit<Client, 'helpers'>[];
  staff: StaffRow[];
  anonymous: AnonymousRow[];
  someClients: string[];
}
const data = shiftTimes(fx as unknown as Fixture);
const byId = new Map(SESSIONS.map((s) => [s.id, s]));
const sessionsOf = (ids: string[]) => ids.map((id) => byId.get(id)).filter((s): s is Sess => !!s);

export const summary = data.summary;
export const HELPERS: Helper[] = data.helpers.map((h) => ({ ...h, sessions: sessionsOf(h.sessions) }));
export const STAFF: Staff[] = data.staff.map((s) => ({ ...s, sessions: sessionsOf(s.sessions) }));
/** A client's helpers are the helpers' own client rows, joined here rather than stored twice. */
export const CLIENTS: Client[] = data.clients.map((c) => ({ ...c, helpers: HELPERS.flatMap((h) => h.clients.filter((x) => x.client === c.id).map((x) => ({ ...x, helper: h.id }))) }));
export const ANONYMOUS: Anonymous[] = data.anonymous.map((a) => ({ ...a, session: byId.get(a.replay) }));
/** Clients a few helpers visit, for the People page footer. */
export const SOME_CLIENTS = data.someClients;

const helpers = new Map(HELPERS.map((h) => [h.id, h]));
const clients = new Map(CLIENTS.map((c) => [c.id, c]));
const staff = new Map(STAFF.map((s) => [s.id, s]));
const anonymous = new Map(ANONYMOUS.map((a) => [a.replay, a]));
export const helperById = (id: string) => helpers.get(id);
export const clientById = (id: string) => clients.get(id);
export const staffById = (id: string) => staff.get(id);
export const anonymousById = (replay: string) => anonymous.get(replay);

export const eur = (v: number) => `€${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
