import { handler as getGmDashboardHandler } from './getGmDashboard';
import { createRouter, STAFF, type RouteConfig } from '../../lib/router';

/** GMD-02: the GM Dashboard, for Admins and Moderators. */
export const routes: ReadonlyArray<RouteConfig> = [
  {
    resource: '/admin/gm-dashboard',
    method: 'GET',
    handler: getGmDashboardHandler,
    access: STAFF,
  },
];

export const handler = createRouter(routes);
