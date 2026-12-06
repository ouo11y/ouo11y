import { day, n0 } from '../../synthetic/core';
import { BULL, PREFIXES, REDIS } from '../../synthetic/redis';
import { A } from '../../router';
import { Badge, PageHeader, Panel } from '../../ui';
import { Stats, SubTabs } from '../../backend/ui';
import { bytes, date, share } from '../../backend/format';
import { REDIS_TABS } from './Redis';

export function PrefixBull() {
  const p = PREFIXES.find((x) => x.prefix === 'bull:*')!;
  const oldest = Math.min(...BULL.queues.map((q) => q.oldest));
  const newest = Math.max(...BULL.queues.map((q) => q.newest));
  return (
    <div className="page bk dash">
      <PageHeader
        title="bull:*"
        sub={`Is this prefix dead, how much does it cost, and how do we remove it safely? Keys written by the Bull v3 library until ${date(BULL.lastWrite)}; tendlo-api runs only BullMQ under bullmq: now, and bull:* does not match bullmq:*.`}
      />
      <SubTabs tabs={REDIS_TABS} active="redis/prefixes/bull" />
      <div className="eyebrow">Key prefix · legacy Bull · Redis <Badge tone="red">dead</Badge></div>
      <div className="bk-stack">
        <Panel title="Keys, memory, queues, oldest and newest job, readers in code">
          <Stats
            stats={[
              { label: 'Keys', value: n0(p.keys), lines: [`${share(p.keys, REDIS.keys, 0)} of all keys, none with a TTL`] },
              { label: 'Memory', value: bytes(p.bytes), tone: 'orange', lines: [`${share(p.bytes, REDIS.used, 0)} of used memory`] },
              { label: 'Queues', value: BULL.queues.length, lines: ['bull:<queue>:*'] },
              { label: 'Oldest job', value: day(oldest), lines: [`newest ${day(newest)}`] },
              { label: 'Readers in code', value: 0, tone: 'green', lines: [`tendlo-api main, checked ${date(BULL.checked)}`] },
            ]}
          />
          <p className="foot">The nightly key census on the replica (SCAN + MEMORY USAGE). <A to="redis">All prefixes on the overview</A>.</p>
        </Panel>

        <Panel title="Queues under bull:">
          <table className="t">
            <thead><tr><th>Queue</th><th className="num">Keys</th><th className="num">Memory</th><th>Oldest job</th><th>Newest job</th><th>Jobs</th></tr></thead>
            <tbody>
              {BULL.queues.map((q) => (
                <tr key={q.name}>
                  <td className="mono strong">{q.name}</td>
                  <td className="num mono">{n0(q.keys)}</td>
                  <td className="num mono">{bytes(q.bytes)}</td>
                  <td className="mono">{date(q.oldest)}</td>
                  <td className="mono">{date(q.newest)}</td>
                  <td className="muted">{q.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>

        <Panel title="Evidence that nothing reads it" sub={`code: tendlo-api main, checked ${date(BULL.checked)}`}>
          <table className="t">
            <tbody>
              <tr><td className="wrap">BullMQ prefix is <code className="k">bullmq</code>; every queue, worker and flow producer use it</td><td className="mono muted wrap">src/queues/createQueue.ts (QUEUE_PREFIX = 'bullmq')</td></tr>
              <tr><td className="wrap">Bull v3 removed: no <code className="k">bull</code> dependency left (bullmq only)</td><td className="mono muted wrap">package.json, released {date(BULL.lastWrite)}</td></tr>
              <tr><td className="wrap">The only "bull:" strings left are a comment and a test fixture</td><td className="mono muted wrap">src/queues/mail.queue.ts, test/fixtures/queues.json</td></tr>
              <tr><td className="wrap">No client reads it: a day of CLIENT LIST and MONITOR samples shows no command on bull:*</td><td className="mono muted wrap">the census job, last night</td></tr>
            </tbody>
          </table>
        </Panel>

        <Panel title="Cleanup proposal" sub="not run · for an operator; the app runs none of it">
          <ol className="steps">
            <li>Confirm the delayed invitation jobs are redundant: each exists in <code className="k">bullmq:helper-invitations</code> or is finished.<pre>ZCARD bull:helper-invitations:delayed</pre></li>
            <li>Archive on the replica.<pre>redis-cli -h &lt;replica&gt; --rdb /backup/redis-pre-bull-cleanup.rdb</pre></li>
            <li>Dry run: the count must match the census.<pre>redis-cli --scan --pattern 'bull:*' --count 1000 | wc -l</pre></li>
            <li>Delete off-peak (Sunday 04:00 Berlin), batches of 500, non-blocking free.<pre>redis-cli --scan --pattern 'bull:*' --count 1000 | xargs -n 500 redis-cli UNLINK</pre></li>
            <li>Verify: DBSIZE, INFO memory, Bull Board green for 24 h.</li>
            <li>Stop regrowth under bullmq: <code className="k">removeOnFail: {'{ age: 30 * 24 * 3600 }'}</code> in the default job options.</li>
          </ol>
        </Panel>

        <Panel title="After cleanup" sub="what the census expects">
          <Stats
            stats={[
              { label: 'Keys', value: n0(REDIS.keys - p.keys), lines: [`−${n0(p.keys)}`] },
              { label: 'Memory', value: bytes(REDIS.used - p.bytes), tone: 'green', lines: [`−${bytes(p.bytes)}, ${share(REDIS.used - p.bytes, REDIS.max, 0)} of maxmemory`] },
              { label: 'RDB save', value: '−32 %', lines: ['smaller fork, shorter save'] },
            ]}
          />
        </Panel>
      </div>
    </div>
  );
}
