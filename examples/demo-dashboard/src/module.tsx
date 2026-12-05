import { lazy } from 'react';
import { AppPlugin } from '@grafana/data';
import './styles.css';

const Root = lazy(() => import('./Root'));

export const plugin = new AppPlugin<{}>().setRootPage(Root);
