import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { COMPANY } from './synthetic/core';

/* Clearance: who may see rows. The demo starts at c5; lower levels hide what they would hide. */

export const LEVELS = [
  { id: 1, name: 'Aggregates', hint: 'counts, rates, percentiles' },
  { id: 2, name: 'Telemetry', hint: 'rows with pseudonymous ids, replays' },
  { id: 3, name: 'Identity', hint: 'who a helper or client is' },
  { id: 4, name: 'Money', hint: 'amounts per row' },
  { id: 5, name: 'Personal data', hint: 'names, addresses, audit-logged' },
] as const;

const ClearanceCtx = createContext<{ level: number; set: (n: number) => void }>({ level: 5, set: () => {} });
export const useClearance = () => useContext(ClearanceCtx).level;

export function ClearanceProvider({ children }: { children: ReactNode }) {
  const [level, set] = useState(5);
  return <ClearanceCtx.Provider value={{ level, set }}>{children}</ClearanceCtx.Provider>;
}

function ClearanceButton() {
  const { level, set } = useContext(ClearanceCtx);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const off = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', off);
    return () => document.removeEventListener('mousedown', off);
  }, []);
  const cur = LEVELS[level - 1]!;
  return (
    <div className="clear" ref={ref}>
      <button onClick={() => setOpen(!open)} title="What you may see on this page">
        🔒︎ Clearance c{cur.id} {cur.name}
      </button>
      {open && (
        <div className="menu">
          {LEVELS.map((l) => (
            <button key={l.id} onClick={() => { set(l.id); setOpen(false); }}>
              <span className={l.id === level ? 'on' : ''}>c{l.id} {l.name}</span>
              <span className="hint">{l.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function TimePicker() {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center' }}>
      <button className="iconbtn" title="Earlier (static demo)">«</button>
      <span className="tp" title="Static demo data: the window is fixed">◷ Last 24 hours <b>CET</b> ⌄</span>
      <button className="iconbtn" title="Later (static demo)">»</button>
      <button className="iconbtn" title="Zoom out (static demo)">⊖</button>
    </span>
  );
}

export function PageHeader({ title, sub, logo, time = true, right }: { title: ReactNode; sub?: ReactNode; logo?: boolean; time?: boolean; right?: ReactNode }) {
  return (
    <div className="ph">
      <div style={{ minWidth: 0 }}>
        <h1>
          {logo && <span className="applogo">{COMPANY[0]}</span>}
          {title}
        </h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      <div className="right">
        {right}
        {time && <TimePicker />}
        <ClearanceButton />
      </div>
    </div>
  );
}

export function Section({ title, sub, end, children }: { title: ReactNode; sub?: ReactNode; end?: ReactNode; children: ReactNode }) {
  return (
    <>
      <div className="sec">
        <h2>{title}</h2>
        {sub && <span className="sub">{sub}</span>}
        {end && <span className="end">{end}</span>}
      </div>
      {children}
    </>
  );
}

export function Panel({ title, sub, end, children, className = '' }: { title?: ReactNode; sub?: ReactNode; end?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={`panel ${className}`}>
      {(title || end) && (
        <div className="panel-h">
          {title && <h3>{title}</h3>}
          {sub && <span className="sub">{sub}</span>}
          {end && <span className="end">{end}</span>}
        </div>
      )}
      {children}
    </div>
  );
}

export type Tone = 'red' | 'orange' | 'green' | 'blue' | 'grey';
export const Dot = ({ tone = 'green' }: { tone?: Tone }) => <i className={`dt ${tone}`} />;
export const Badge = ({ tone = 'grey', children }: { tone?: Tone; children: ReactNode }) => <span className={`badge ${tone}`}>{children}</span>;

/** Pages through rows, `size` at a time, like the app's own pager. */
export function usePager<T>(rows: T[], size: number) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const p = Math.min(page, pages - 1);
  const shown = rows.slice(p * size, p * size + size);
  const pager = (
    <div className="pager">
      <span>
        {rows.length === 0 ? 0 : p * size + 1}–{Math.min(rows.length, p * size + size)} of {rows.length}
      </span>
      <button disabled={p === 0} onClick={() => setPage(p - 1)}>‹</button>
      <button disabled={p >= pages - 1} onClick={() => setPage(p + 1)}>›</button>
    </div>
  );
  return { shown, pager, reset: () => setPage(0) };
}

export function Gear({ className = 'gear' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M19.4 13a7.6 7.6 0 0 0 0-2l2.1-1.6a.5.5 0 0 0 .1-.6l-2-3.5a.5.5 0 0 0-.6-.2l-2.5 1a7.4 7.4 0 0 0-1.7-1l-.4-2.6a.5.5 0 0 0-.5-.5h-4a.5.5 0 0 0-.5.4l-.4 2.7a7.4 7.4 0 0 0-1.7 1l-2.5-1a.5.5 0 0 0-.6.2l-2 3.5a.5.5 0 0 0 .1.6L4.6 11a7.6 7.6 0 0 0 0 2l-2.1 1.6a.5.5 0 0 0-.1.6l2 3.5a.5.5 0 0 0 .6.2l2.5-1a7.4 7.4 0 0 0 1.7 1l.4 2.6a.5.5 0 0 0 .5.5h4a.5.5 0 0 0 .5-.4l.4-2.7a7.4 7.4 0 0 0 1.7-1l2.5 1a.5.5 0 0 0 .6-.2l2-3.5a.5.5 0 0 0-.1-.6L19.4 13ZM12 15.5A3.5 3.5 0 1 1 12 8.5a3.5 3.5 0 0 1 0 7Z" />
    </svg>
  );
}

/** A page of the app that the demo has not built yet. */
export function Building({ title, what }: { title: string; what?: string }) {
  return (
    <div className="page">
      <PageHeader title={title} time={false} />
      <div className="building">
        <div>
          <Gear />
          <br />
          <Gear className="gear small" />
          <h2>{title} is being built for the demo</h2>
          <p>{what ?? 'This page exists in the real app. Its demo version, with synthetic data, is on its way.'}</p>
          <p>
            <a href="#/overview">Back to the overview</a> · <a href="#/sessions">Watch a session</a>
          </p>
        </div>
      </div>
    </div>
  );
}
