import type { ReactNode } from 'react';
import { Badge, Icon, type BadgeColor } from '@grafana/ui';
import { A } from '../../router';
import { LEVELS, useClearance } from '../../ui';

// The clearance pieces the People, Access, Settings and Sessions pages share: a level badge in its
// colour, and the lock chip that stands where a value needs more than the viewer holds. A lock chip
// opens Request escalation with the level and what was locked. Tiles and key/value rows are here
// too; their look is in look.tsx.

export const LEVEL_TONE: BadgeColor[] = ['green', 'blue', 'purple', 'orange', 'red'];
export const levelName = (n: number) => LEVELS[n - 1]?.name ?? '';

export function LevelBadge({ level, lock, suffix }: { level: number; lock?: boolean; suffix?: string }) {
  return <Badge color={LEVEL_TONE[level - 1] ?? 'darkgrey'} icon={lock ? 'lock' : undefined} text={`c${level} ${levelName(level)}${suffix ? ` · ${suffix}` : ''}`} />;
}

export const requestHref = (level: number, what?: string) => `access/request?${new URLSearchParams({ level: `c${level}`, ...(what ? { what } : {}) })}`;

/** "🔒 c3 Identity · Request access →" */
export function LockChip({ level, what }: { level: number; what?: string }) {
  return (
    <A to={requestHref(level, what)} className="lockchip" title={what ? `${what} needs c${level}` : undefined}>
      <LevelBadge level={level} lock suffix="Request access →" />
    </A>
  );
}

/** Shows `children` at `level` or higher, the lock chip below it. */
export function Gate({ level, what, children }: { level: number; what: string; children: ReactNode }) {
  const have = useClearance();
  return have >= level ? <>{children}</> : <LockChip level={level} what={what} />;
}

/** A level-gated block: the message, with a link to ask for the level. */
export function NeedsLevel({ level, children }: { level: number; children: ReactNode }) {
  return (
    <div className="needs">
      <b>Needs c{level} {levelName(level)}</b> {children} <A to={requestHref(level)}>Request access →</A>
    </div>
  );
}

/** Stat tiles: a label, a big value, small lines under it, a coloured top edge. */
export function Tiles({ children }: { children: ReactNode }) {
  return <div className="jt-tiles">{children}</div>;
}
export function Tile({ label, value, tone = 'grey', live, children }: { label: string; value: ReactNode; tone?: 'blue' | 'green' | 'orange' | 'red' | 'grey'; live?: boolean; children?: ReactNode }) {
  return (
    <div className={`jt-tile ${tone}`}>
      <div className="jt-l">
        {live && <span className="jt-live" />}
        {label}
      </div>
      <div className="jt-v">{value}</div>
      {children && <div className="jt-d">{children}</div>}
    </div>
  );
}

/** Label / value rows, as a plain striped table. */
export function KeyValues({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <table className="plain">
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}>
            <th style={{ width: '32%' }}>{k}</th>
            <td>{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A panel's "not wired" line, as the real app writes a gap. */
export function Pending({ what, children }: { what: string; children: ReactNode }) {
  return (
    <p className="pending">
      <Icon name="hourglass" />
      <span>
        <b>{what}</b>: not wired. {children}
      </span>
    </p>
  );
}

export const Toned = ({ tone, children }: { tone: 'good' | 'warn' | 'bad' | 'quiet'; children: ReactNode }) => (
  <span className={tone === 'good' ? 'green' : tone === 'warn' ? 'orange' : tone === 'bad' ? 'red' : 'muted'}>{children}</span>
);

/** A count that is a coloured badge when above zero, a grey 0 otherwise. */
export const Count0 = ({ n, tone }: { n: number; tone: 'orange' | 'red' }) => (n > 0 ? <Badge color={tone} text={n.toLocaleString('en-US')} /> : <span className="zero">0</span>);
