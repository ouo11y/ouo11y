// Production Redis (tendlo-redis) for the Redis pages: BullMQ queues, rate limits, sessions and the
// legacy bull:* keys of the old queue library.
import { DAY, HOUR, NOW, rng } from './core';
import { GB, KB, MB } from '../backend/format';

export const REDIS = {
  version: '7.4.2',
  host: 'app-1',
  since: NOW - 26 * DAY,
  used: 512 * MB,
  max: 2 * GB,
  keys: 142_806,
  ttl: 9_412,
  hit: 41.2,
  ops: 128,
  clients: 214,
  blocked: 72,
  evicted: 0,
  frag: 1.08,
  rss: 553 * MB,
  uptimeDays: 26,
  rdbChanges: 61,
  fork: 8.4,
};

export interface Prefix {
  prefix: string;
  what: string;
  keys: number;
  bytes: number;
  ttl: string;
  dead?: boolean;
}

export const PREFIXES: Prefix[] = [
  { prefix: 'bullmq:*', what: 'BullMQ queues: jobs, events, completed and failed sets', keys: 88_412, bytes: 291 * MB, ttl: 'removeOnComplete 1 000; failed kept forever' },
  { prefix: 'bull:*', what: 'the old Bull v3 queues, written until the move to BullMQ', keys: 41_906, bytes: 164 * MB, ttl: 'none', dead: true },
  { prefix: 'sess:*', what: 'admin web sessions', keys: 6_210, bytes: 18 * MB, ttl: '12 h' },
  { prefix: 'rl:*', what: 'rate limits: login, SMS codes, signature uploads', keys: 3_104, bytes: 1.9 * MB, ttl: '1–15 min' },
  { prefix: 'lock:*', what: 'job locks (one per running cron)', keys: 12, bytes: 9 * KB, ttl: '30 s – 10 min' },
  { prefix: 'cache:config:*', what: 'app config and feature flags', keys: 98, bytes: 410 * KB, ttl: '5 min' },
  { prefix: '(other)', what: 'keys without a known prefix', keys: 3_064, bytes: 4.2 * MB, ttl: 'mixed' },
];

export type CmdGroup = 'BullMQ' | 'Queue polling' | 'Rate limits & locks' | 'Connections & monitoring' | 'Sessions';

export interface Cmd {
  cmd: string;
  calls: number;
  cpu: number; // share of Redis time, %
  p99: number; // µs
  who: string;
  group: CmdGroup;
}

const CMD_ROWS: [string, number, number, number, string, CmdGroup][] = [
  ['evalsha', 1_402_118, 74.1, 271, 'BullMQ Lua scripts', 'BullMQ'],
  ['hmget', 982_406, 3.1, 12, 'BullMQ job hashes', 'BullMQ'],
  ['del', 961_220, 1.0, 5, 'BullMQ removeOnComplete', 'BullMQ'],
  ['zrange', 958_311, 1.2, 7, 'BullMQ (inside its Lua scripts)', 'BullMQ'],
  ['bzpopmin', 951_804, 4.8, 22, 'BullMQ worker markers (blocking)', 'BullMQ'],
  ['zrangebyscore', 950_117, 2.2, 10, 'BullMQ delayed jobs', 'BullMQ'],
  ['zpopmin', 949_920, 0.7, 3, 'BullMQ worker markers', 'BullMQ'],
  ['rpoplpush', 948_662, 0.8, 4, 'BullMQ moveToActive', 'BullMQ'],
  ['llen', 702_440, 0.4, 3, 'queue depth polling (Bull Board)', 'Queue polling'],
  ['zcard', 438_105, 0.3, 4, 'queue depth polling (Bull Board)', 'Queue polling'],
  ['lindex', 431_908, 0.3, 4, 'queue depth polling (Bull Board)', 'Queue polling'],
  ['ping', 288_002, 0.3, 4, 'health checks', 'Connections & monitoring'],
  ['incr', 201_377, 0.6, 9, 'rate limits', 'Rate limits & locks'],
  ['expire', 201_204, 0.4, 6, 'rate limits', 'Rate limits & locks'],
  ['get', 188_430, 0.9, 11, 'sessions, config cache', 'Sessions'],
  ['set', 121_874, 0.6, 24, 'locks, sessions', 'Rate limits & locks'],
  ['xtrim', 118_331, 0.5, 18, 'BullMQ job events stream', 'BullMQ'],
  ['xadd', 117_906, 0.9, 21, 'BullMQ job events stream', 'BullMQ'],
  ['exists', 98_222, 0.5, 21, 'locks', 'Rate limits & locks'],
  ['hset', 61_009, 0.5, 14, 'BullMQ job hashes', 'BullMQ'],
  ['client', 21_402, 0.2, 9, 'client setname (every new connection)', 'Connections & monitoring'],
  ['info', 17_280, 1.9, 140, 'the OTel redis receiver, Bull Board', 'Connections & monitoring'],
  ['pexpire', 14_330, 0.1, 5, 'sessions', 'Sessions'],
  ['hgetall', 9_904, 0.6, 31, 'Bull Board job view', 'BullMQ'],
  ['scan', 1_440, 1.2, 880, 'Bull Board, the nightly key census', 'Connections & monitoring'],
  ['config', 288, 0.0, 12, 'the OTel redis receiver', 'Connections & monitoring'],
];

export const COMMANDS: Cmd[] = CMD_ROWS.map(([cmd, calls, cpu, p99, who, group]) => ({ cmd, calls, cpu, p99, who, group }));
export const cmdTotal = COMMANDS.reduce((a, c) => a + c.calls, 0);

export const MEM24 = (() => {
  const r = rng(812);
  let v = REDIS.used + 38 * MB;
  return Array.from({ length: 24 * 4 }, (_, i) => {
    v -= (38 * MB) / 96 + (r.next() - 0.5) * 3 * MB;
    return { t: NOW - (95 - i) * (HOUR / 4), mem: Math.max(REDIS.used * 0.96, v), keys: REDIS.keys + Math.round((96 - i) * 40 + (r.next() - 0.5) * 900) };
  });
})();

export const BULL = {
  lastWrite: NOW - 54 * DAY,
  checked: NOW - 6 * DAY,
  queues: [
    { name: 'bull:visit-reminders', keys: 18_402, bytes: 71 * MB, oldest: NOW - 410 * DAY, newest: NOW - 54 * DAY, state: 'completed 17 990 · failed 412' },
    { name: 'bull:invoice-mails', keys: 11_206, bytes: 49 * MB, oldest: NOW - 388 * DAY, newest: NOW - 55 * DAY, state: 'completed 11 101 · failed 105' },
    { name: 'bull:helper-invitations', keys: 8_871, bytes: 31 * MB, oldest: NOW - 301 * DAY, newest: NOW - 54 * DAY, state: 'delayed 214 · completed 8 657' },
    { name: 'bull:push-notifications', keys: 3_427, bytes: 13 * MB, oldest: NOW - 120 * DAY, newest: NOW - 56 * DAY, state: 'failed 3 427' },
  ],
};
