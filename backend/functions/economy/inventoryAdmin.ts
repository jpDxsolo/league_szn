import { APIGatewayProxyHandler, APIGatewayProxyResult } from 'aws-lambda';
import { requireRole } from '../../lib/auth';
import { isPurchasableItem, PURCHASABLE_ITEMS, type PurchasableItem } from '../../lib/economy/effects';
import { isNeedsWrestler } from '../../lib/needsWrestler';
import { getRepositories } from '../../lib/repositories';
import {
  INVENTORY_ITEM_STATUSES,
  INVENTORY_MAX_PAGE_SIZE,
  isInventoryItemStatus,
  pageInventoryItems,
  type InventoryListAllQuery,
  type InventoryPage,
} from '../../lib/repositories/inventory';
import type { InventoryItem, InventoryItemStatus, Player } from '../../lib/repositories/types';
import { badRequest, forbidden, notFound, serverError, success } from '../../lib/response';
import { loadActiveEffects, type ActiveEffects } from '../shop/getMyInventory';
import { isCalendarDate, nextDay } from './finances';

/** One row of the staff inventory list: the stored item plus who owns it. */
export interface AdminInventoryRow extends InventoryItem {
  /** Name at read time; deleted players keep theirs. */
  playerName: string;
  /** The player's wrestler at read time. */
  currentWrestler: string;
  /** NICK-05d: left out when unset, and only sent with a real wrestler. */
  nickname?: string;
}

type Owner = { name: string; currentWrestler: string; nickname?: string };

function toOwner(player: Player): Owner {
  const nickname = isNeedsWrestler(player.currentWrestler) ? undefined : player.nickname?.trim();
  return { name: player.name, currentWrestler: player.currentWrestler, ...(nickname && { nickname }) };
}

export interface AdminInventoryResult {
  items: AdminInventoryRow[];
  /** Pass back as `cursor` for older purchases. Absent on the last page. */
  nextCursor?: string;
  /** Only when `playerId` is set: what is running for that player right now. */
  activeEffects?: ActiveEffects;
}

export interface PurchaseSummaryRow {
  item: PurchasableItem;
  bought: number;
  unused: number;
  applied: number;
  refunded: number;
  /** Money kept: the price of every bought item that was not refunded. */
  spent: number;
}

export interface PurchaseSummaryResult {
  /** One row per shop item, in catalogue order, zeros included. */
  items: PurchaseSummaryRow[];
  totalSpent: number;
}

type DateRange = { from?: string; to?: string };

/** `from`/`to` as inclusive YYYY-MM-DD dates, turned into the repository's bounds. */
function readDateRange(query: Record<string, string | undefined>): { range: DateRange } | { error: APIGatewayProxyResult } {
  const from = query.from || undefined;
  const to = query.to || undefined;
  if (from !== undefined && !isCalendarDate(from)) return { error: badRequest('from must be a date (YYYY-MM-DD)') };
  if (to !== undefined && !isCalendarDate(to)) return { error: badRequest('to must be a date (YYYY-MM-DD)') };
  if (from && to && from > to) return { error: badRequest('from must not be after to') };
  return { range: { ...(from && { from }), ...(to && { to: nextDay(to) }) } };
}

async function economyOff(): Promise<boolean> {
  const features = await getRepositories().user.siteConfig.getFeatures();
  return features.economy !== true;
}

const isInvalidCursor = (err: unknown): boolean =>
  err instanceof Error && err.message === 'Invalid pagination cursor';

/**
 * GET /admin/inventory?playerId=&status=&item=&from=&to=&cursor=&limit=
 * (Admin + Moderator, FINP-01). Bought items across the league, newest
 * purchase first, each with its owner's name and wrestler. `from` and `to` are
 * inclusive UTC dates on `purchasedAt`. With `playerId`, also returns that
 * player's `activeEffects`.
 */
export const listInventoryHandler: APIGatewayProxyHandler = async (event) => {
  const denied = requireRole(event, 'Admin', 'Moderator');
  if (denied) return denied;

  try {
    if (await economyOff()) return forbidden('The league economy is turned off');

    const query = event.queryStringParameters ?? {};

    const status = query.status || undefined;
    if (status !== undefined && !isInventoryItemStatus(status)) {
      return badRequest(`status must be one of: ${INVENTORY_ITEM_STATUSES.join(', ')}`);
    }
    const item = query.item || undefined;
    if (item !== undefined && !isPurchasableItem(item)) {
      return badRequest(`item must be one of: ${PURCHASABLE_ITEMS.join(', ')}`);
    }
    let limit: number | undefined;
    if (query.limit !== undefined) {
      limit = Number(query.limit);
      if (!Number.isSafeInteger(limit) || limit <= 0) return badRequest('limit must be a positive whole number');
    }
    const dates = readDateRange(query);
    if ('error' in dates) return dates.error;
    const cursor = query.cursor || undefined;
    const playerId = query.playerId || undefined;

    const listQuery: InventoryListAllQuery = {
      ...(status && { status: status as InventoryItemStatus }),
      ...(item && { item: item as PurchasableItem }),
      ...dates.range,
      ...(cursor && { cursor }),
      ...(limit !== undefined && { limit }),
    };

    const { roster: { players }, inventory } = getRepositories();

    let page: InventoryPage;
    let activeEffects: ActiveEffects | undefined;
    const names = new Map<string, Owner>();
    try {
      if (playerId) {
        const player = await players.findByIdWithDeleted(playerId);
        if (!player) return notFound('Player not found');
        names.set(player.playerId, toOwner(player));
        const [owned, effects] = await Promise.all([inventory.listForPlayer(playerId), loadActiveEffects(player)]);
        page = pageInventoryItems(owned, listQuery);
        activeEffects = effects;
      } else {
        page = await inventory.listAll(listQuery);
        if (page.items.length > 0) {
          for (const player of await players.listWithDeleted()) {
            names.set(player.playerId, toOwner(player));
          }
        }
      }
    } catch (err) {
      if (cursor !== undefined && isInvalidCursor(err)) return badRequest('Invalid pagination cursor');
      throw err;
    }

    const result: AdminInventoryResult = {
      items: page.items.map((row) => {
        const owner = names.get(row.playerId);
        return {
          ...row,
          playerName: owner?.name ?? 'Unknown player',
          currentWrestler: owner?.currentWrestler ?? '',
          ...(owner?.nickname && { nickname: owner.nickname }),
        };
      }),
      ...(page.nextCursor && { nextCursor: page.nextCursor }),
      ...(activeEffects && { activeEffects }),
    };
    return success(result);
  } catch (err) {
    console.error('Error listing inventory:', err);
    return serverError('Failed to load the inventory');
  }
};

/**
 * GET /admin/economy/purchases/summary?from=&to= (Admin + Moderator,
 * FINP-01). Per shop item: how many were bought in the range and where they
 * are now, and the money kept. Reads every page of the range, not just one.
 */
export const getPurchaseSummaryHandler: APIGatewayProxyHandler = async (event) => {
  const denied = requireRole(event, 'Admin', 'Moderator');
  if (denied) return denied;

  try {
    if (await economyOff()) return forbidden('The league economy is turned off');

    const dates = readDateRange(event.queryStringParameters ?? {});
    if ('error' in dates) return dates.error;

    const rows = new Map<PurchasableItem, PurchaseSummaryRow>(PURCHASABLE_ITEMS.map((item) => [
      item,
      { item, bought: 0, unused: 0, applied: 0, refunded: 0, spent: 0 },
    ]));

    const { inventory } = getRepositories();
    let cursor: string | undefined;
    do {
      const page = await inventory.listAll({ ...dates.range, ...(cursor && { cursor }), limit: INVENTORY_MAX_PAGE_SIZE });
      for (const bought of page.items) {
        const row = rows.get(bought.item);
        if (!row) continue;
        row.bought += 1;
        row[bought.status] += 1;
        if (bought.status !== 'refunded') row.spent += bought.price;
      }
      cursor = page.nextCursor;
    } while (cursor);

    const items = [...rows.values()];
    const result: PurchaseSummaryResult = { items, totalSpent: items.reduce((sum, row) => sum + row.spent, 0) };
    return success(result);
  } catch (err) {
    console.error('Error summarising purchases:', err);
    return serverError('Failed to load the purchase summary');
  }
};
