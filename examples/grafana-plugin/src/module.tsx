import { AppPlugin } from '@grafana/data';

import { App, type AppSettings } from './App';

export const plugin = new AppPlugin<AppSettings>().setRootPage(App);
