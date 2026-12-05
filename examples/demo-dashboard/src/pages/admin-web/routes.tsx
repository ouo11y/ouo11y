import type { RouteDef } from '../../router';
import { errorById } from '../../synthetic/apps';
import { AppError } from '../helper-app/AppError';
import { title } from '../helper-app/parts';
import { AdminRoute } from './AdminRoute';
import { AdminWeb } from './AdminWeb';
import { AdminRelease, AdminReleases } from './Releases';

export const routes: RouteDef[] = [
  { pattern: 'admin-web', render: () => <AdminWeb /> },
  { pattern: 'admin-web/route', crumb: () => 'Route', render: (_p, r) => <AdminRoute path={r.query.get('path') ?? ''} /> },
  { pattern: 'admin-web/releases', crumb: () => 'Releases', render: () => <AdminReleases /> },
  { pattern: 'admin-web/releases/:build', crumb: (p) => `main.${p.build}.js`, render: (p) => <AdminRelease build={p.build!} /> },
  {
    pattern: 'admin-web/errors/:group',
    crumb: (p) => {
      const g = errorById('admin-web', p.group!);
      return g ? title(g) : p.group!;
    },
    render: (p) => <AppError app="admin-web" id={p.group!} />,
  },
];
