import { handler as getNavBadgesHandler } from './getNavBadges';
import { handler as markNavBadgeSeenHandler } from './markNavBadgeSeen';
import { createRouter, type RouteConfig } from '../../lib/router';

/** BDG-04: every signed-in user reads and clears their own menu badges. */
export const routes: ReadonlyArray<RouteConfig> = [
  {
    resource: '/me/nav-badges',
    method: 'GET',
    handler: getNavBadgesHandler,
    access: 'self-service',
  },
  {
    resource: '/me/nav-badges/seen',
    method: 'POST',
    handler: markNavBadgeSeenHandler,
    access: 'self-service',
  },
];

export const handler = createRouter(routes);
