// Production Redis (tendlo-redis) for the Redis pages, from fixtures/redis.json
// (scripts/generate/redis.ts).
import fx from '../../fixtures/redis.json';
import { shiftTimes } from '../shift';

export interface Prefix {
  prefix: string;
  what: string;
  keys: number;
  bytes: number;
  ttl: string;
  dead?: boolean;
}
export type CmdGroup = 'BullMQ' | 'Queue polling' | 'Rate limits & locks' | 'Connections & monitoring' | 'Sessions';
export interface Cmd {
  cmd: string;
  calls: number;
  cpu: number; // share of Redis time, %
  p99: number; // µs
  who: string;
  group: CmdGroup;
}

const d = shiftTimes(fx as unknown as {
  generatedAt: number;
  REDIS: { version: string; host: string; since: number; used: number; max: number; keys: number; ttl: number; hit: number; ops: number; clients: number; blocked: number; evicted: number; frag: number; rss: number; uptimeDays: number; rdbChanges: number; fork: number };
  PREFIXES: Prefix[];
  COMMANDS: Cmd[];
  MEM24: { t: number; mem: number; keys: number }[];
  BULL: { lastWrite: number; checked: number; queues: { name: string; keys: number; bytes: number; oldest: number; newest: number; state: string }[] };
});

export const { REDIS, PREFIXES, COMMANDS, MEM24, BULL } = d;
export const cmdTotal = COMMANDS.reduce((a, c) => a + c.calls, 0);
