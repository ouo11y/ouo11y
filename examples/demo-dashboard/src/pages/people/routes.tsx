import type { RouteDef } from '../../router';
import { Anonymous } from './Anonymous';
import { Client } from './Client';
import { Helper } from './Helper';
import { People } from './People';
import { Staff } from './Staff';

export const routes: RouteDef[] = [
  { pattern: 'people', render: () => <People /> },
  { pattern: 'people/helper/:id', crumb: (p) => `helper ${p.id}`, render: (p) => <Helper key={p.id} id={p.id!} /> },
  { pattern: 'people/client/:id', crumb: (p) => `client ${p.id}`, render: (p) => <Client key={p.id} id={p.id!} /> },
  { pattern: 'people/staff/:id', crumb: (p) => `staff ${p.id}`, render: (p) => <Staff key={p.id} id={p.id!} /> },
  { pattern: 'people/anonymous/:replay', crumb: (p) => `anonymous ${p.replay!.slice(0, 8)}`, render: (p) => <Anonymous key={p.replay} replay={p.replay!} /> },
];
