import type { RouteDef } from '../../router';
import { errorById } from '../../synthetic/apps';
import { AppError } from './AppError';
import { HelperApp } from './HelperApp';
import { HelperRelease } from './Release';
import { title } from './parts';

const short = (s: string) => (s.length > 60 ? `${s.slice(0, 60)}…` : s);

export const routes: RouteDef[] = [
  { pattern: 'helper-app', render: () => <HelperApp /> },
  { pattern: 'helper-app/releases/:release', crumb: (p) => p.release!.replace(/^(ios|android)-/, ''), render: (p) => <HelperRelease id={p.release!} /> },
  {
    pattern: 'helper-app/errors/:group',
    crumb: (p) => {
      const g = errorById('helper-app', p.group!);
      return g ? short(title(g)) : p.group!;
    },
    render: (p) => <AppError app="helper-app" id={p.group!} />,
  },
];
