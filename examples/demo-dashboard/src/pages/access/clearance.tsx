import type { ReactNode } from 'react';
import { A } from '../../router';
import { LEVELS, useClearance } from '../../ui';
import './clearance.css';

// The clearance pieces the People, Access and Settings pages share: a level badge in its colour,
// and the lock chip that stands where a value needs more than the viewer holds. A lock chip opens
// Request escalation with the level and what was locked, as the real app does.

export const LEVEL_TONE = ['green', 'blue', 'purple', 'orange', 'red'] as const;
export const levelName = (n: number) => LEVELS[n - 1]?.name ?? '';

export function LevelBadge({ level, lock, suffix }: { level: number; lock?: boolean; suffix?: string }) {
  return (
    <span className={`badge ${LEVEL_TONE[level - 1]}`}>
      {lock ? '🔒︎ ' : ''}c{level} {levelName(level)}
      {suffix ? ` · ${suffix}` : ''}
    </span>
  );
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

/** Wide stat tiles, as the People, Access and Settings pages draw them. */
export function Tiles({ children }: { children: ReactNode }) {
  return <div className="tiles wide">{children}</div>;
}
export function Tile({ label, value, tone = 'grey', children }: { label: string; value: ReactNode; tone?: 'blue' | 'green' | 'orange' | 'red' | 'grey'; children?: ReactNode }) {
  return (
    <div className={`tile ${tone}`}>
      <div className="l">{label}</div>
      <div className="v">{value}</div>
      {children && <div className="d">{children}</div>}
    </div>
  );
}

/** Label / value rows. */
export function KeyValues({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: 'contents' }}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A panel's "not wired" line, as the real app writes a gap. */
export function Pending({ what, children }: { what: string; children: ReactNode }) {
  return (
    <div className="pending">
      ⧖ <b>{what}</b>: not wired. {children}
    </div>
  );
}

export const Toned = ({ tone, children }: { tone: 'good' | 'warn' | 'bad' | 'quiet'; children: ReactNode }) => (
  <span className={tone === 'good' ? 'green' : tone === 'warn' ? 'orange' : tone === 'bad' ? 'red' : 'muted'}>{children}</span>
);
