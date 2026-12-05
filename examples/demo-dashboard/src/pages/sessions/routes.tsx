import type { RouteDef } from '../../router';
import { Session } from './Session';
import { Sessions } from './Sessions';

export const routes: RouteDef[] = [
  { pattern: 'sessions', render: () => <Sessions /> },
  { pattern: 'sessions/replay/:id', crumb: (p) => `Session ${p.id!.slice(0, 8)}`, render: (p) => <Session id={p.id!} /> },
];
