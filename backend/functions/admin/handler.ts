import { handler as getSiteConfigHandler } from './getSiteConfig';
import { handler as updateSiteConfigHandler } from './updateSiteConfig';
import { handler as clearAllHandler } from './clearAll';
import { handler as seedDataHandler } from './seedData';
import { handler as exportDataHandler } from './exportData';
import { handler as getHeatConfigHandler } from './getHeatConfig';
import { handler as updateHeatConfigHandler } from './updateHeatConfig';
import { handler as getEconomyConfigHandler } from './getEconomyConfig';
import { getBalancesHandler, getLedgerFeedHandler } from '../economy/finances';
import { getPurchaseSummaryHandler, listInventoryHandler } from '../economy/inventoryAdmin'; // FINP-01
import { handler as updateEconomyConfigHandler } from './updateEconomyConfig';
import { handler as getEconomyCatalogHandler } from './getEconomyCatalog';
import { handler as getInjuryConfigHandler } from './getInjuryConfig'; // INJ-01
import { handler as updateInjuryConfigHandler } from './updateInjuryConfig'; // INJ-01
import { handler as runInjuryRecoveryHandler } from './runInjuryRecovery'; // INJ-05
import { handler as shopPurchaseHandler } from '../shop/purchase'; // ECO-08
import { handler as getMyInventoryHandler } from '../shop/getMyInventory'; // SHOP-02
import { handler as applyInventoryItemHandler } from '../shop/applyInventoryItem'; // SHOP-03
// ECO-09
import {
  listGmInterference,
  listMyGmInterference,
  requestGmInterference,
  resolveGmInterference,
} from '../shop/gmInterference';
import { createRouter, type RouteConfig, ADMIN_ONLY, STAFF } from '../../lib/router';

/**
 * Single Lambda for admin: routes by HTTP method and resource.
 * Replaces getSiteConfig, updateSiteConfig, clearAll, seedData.
 * Timeout 29s for clearAll and seedData (set in serverless.yml).
 */
export const routes: ReadonlyArray<RouteConfig> = [
  {
    resource: '/site-config',
    method: 'GET',
    handler: getSiteConfigHandler,
    access: 'public',
  },
  {
    resource: '/admin/site-config',
    method: 'PUT',
    handler: updateSiteConfigHandler,
    access: ADMIN_ONLY,
  },
  {
    resource: '/admin/clear-all',
    method: 'DELETE',
    handler: clearAllHandler,
    access: ADMIN_ONLY,
  },
  {
    resource: '/admin/seed-data',
    method: 'POST',
    handler: seedDataHandler,
    access: ADMIN_ONLY,
  },
  {
    resource: '/admin/export-data',
    method: 'GET',
    handler: exportDataHandler,
    access: ADMIN_ONLY,
  },
  {
    resource: '/admin/heat-config',
    method: 'GET',
    handler: getHeatConfigHandler,
    access: ADMIN_ONLY,
  },
  {
    resource: '/admin/heat-config',
    method: 'PUT',
    handler: updateHeatConfigHandler,
    access: ADMIN_ONLY,
  },
  {
    resource: '/admin/economy-config',
    method: 'GET',
    handler: getEconomyConfigHandler,
    access: STAFF,
  },
  {
    resource: '/admin/economy-config',
    method: 'PUT',
    handler: updateEconomyConfigHandler,
    access: ADMIN_ONLY,
  },
  // Staff finances page: every balance and the league-wide money feed.
  {
    resource: '/admin/economy/balances',
    method: 'GET',
    handler: getBalancesHandler,
    access: STAFF,
  },
  {
    resource: '/admin/economy/ledger',
    method: 'GET',
    handler: getLedgerFeedHandler,
    access: STAFF,
  },
  // FINP-01: every player's inventory and what has sold (economy flag in the handlers).
  {
    resource: '/admin/inventory',
    method: 'GET',
    handler: listInventoryHandler,
    access: STAFF,
  },
  {
    resource: '/admin/economy/purchases/summary',
    method: 'GET',
    handler: getPurchaseSummaryHandler,
    access: STAFF,
  },
  {
    resource: '/economy/catalog',
    method: 'GET',
    handler: getEconomyCatalogHandler,
    access: 'public',
  },

  // INJ-01: stamina and injury tunables. Staff read, Admin saves.
  {
    resource: '/admin/injury-config',
    method: 'GET',
    handler: getInjuryConfigHandler,
    access: STAFF,
  },
  {
    resource: '/admin/injury-config',
    method: 'PUT',
    handler: updateInjuryConfigHandler,
    access: ADMIN_ONLY,
  },

  // INJ-05: run this week's recovery now (same once-per-week claim as the job).
  {
    resource: '/admin/injury-recovery',
    method: 'POST',
    handler: runInjuryRecoveryHandler,
    access: ADMIN_ONLY,
  },

  // ECO-08: the player buys for themselves; the handler checks the Wrestler role.
  {
    resource: '/shop/purchase',
    method: 'POST',
    handler: shopPurchaseHandler,
    access: 'self-service',
  },

  // SHOP-02: the player's own inventory; the handler checks the Wrestler role.
  {
    resource: '/inventory/me',
    method: 'GET',
    handler: getMyInventoryHandler,
    access: 'self-service',
  },
  // SHOP-03: use one of your own items; the handler checks the Wrestler role
  // and looks the item up under the caller's own player.
  {
    resource: '/inventory/{itemId}/apply',
    method: 'POST',
    handler: applyInventoryItemHandler,
    access: 'self-service',
  },

  // ECO-09: players request (handlers check the Wrestler role and use the
  // caller's own player); GMs see the queue and resolve.
  {
    resource: '/shop/gm-interference',
    method: 'POST',
    handler: requestGmInterference,
    access: 'self-service',
  },
  {
    resource: '/shop/gm-interference',
    method: 'GET',
    handler: listMyGmInterference,
    access: 'self-service',
  },
  {
    resource: '/gm-interference',
    method: 'GET',
    handler: listGmInterference,
    access: STAFF,
  },
  {
    resource: '/gm-interference/{requestId}/resolve',
    method: 'POST',
    handler: resolveGmInterference,
    access: STAFF,
  },
];

export const handler = createRouter(routes);
