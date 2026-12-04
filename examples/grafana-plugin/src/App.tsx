// The app's one root page: it picks the page from the path under /a/ouo11y-demo-app.
import type { AppRootProps } from '@grafana/data';
import { createContext, useContext } from 'react';

import { useLoc } from './hooks';
import { FunnelsPage } from './pages/Funnels';
import { HealthPage } from './pages/Health';
import { SessionPage } from './pages/Session';
import { SessionsPage } from './pages/Sessions';
import { VitalsPage } from './pages/Vitals';

/** The app's jsonData the frontend reads; the backend reads the store URLs (pkg/app). */
export interface AppSettings {
  tempoDatasourceUid?: string;
  [key: string]: unknown;
}

const Settings = createContext<AppSettings>({});
export const useSettings = () => useContext(Settings);

export function App({ meta }: AppRootProps<AppSettings>) {
  const loc = useLoc();
  const [page, project, session] = loc.parts;
  let body;
  switch (page) {
    case 'funnels':
      body = <FunnelsPage params={loc.params} />;
      break;
    case 'health':
      body = <HealthPage params={loc.params} />;
      break;
    case 'vitals':
      body = <VitalsPage params={loc.params} />;
      break;
    default:
      body =
        project && session ? (
          <SessionPage project={project} id={session} params={loc.params} />
        ) : (
          <SessionsPage params={loc.params} />
        );
  }
  return <Settings.Provider value={meta.jsonData ?? {}}>{body}</Settings.Provider>;
}
