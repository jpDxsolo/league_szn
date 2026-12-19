import { APIGatewayProxyHandler } from 'aws-lambda';
import { v4 as uuidv4 } from 'uuid';
import { getAuthContext, requireRole } from '../../lib/auth';
import { parseBody } from '../../lib/parseBody';
import { getRepositories } from '../../lib/repositories';
import { ConcurrencyError, NotFoundError } from '../../lib/repositories/errors';
import { DuplicatePostingError, type LedgerEntry } from '../../lib/repositories/ledger';
import type { InventoryItem } from '../../lib/repositories/types';
import {
  badRequest,
  conflict,
  created,
  errorWithDetails,
  forbidden,
  notFound,
  serverError,
  success,
} from '../../lib/response';
import {
  checkFunds,
  checkItemForSale,
  isPurchasableItem,
  itemPurchaseKey,
  PURCHASABLE_ITEM_LABELS,
  type PurchasableItem,
  type PurchaseRefusal,
} from '../../lib/economy/effects';
import { INJURY_SHOP_ITEM_KEYS } from '../../lib/policies/economyDefaults';
import { createNotifications } from '../../lib/notifications';
import { listStaffUserIds } from '../../lib/staffUsers';

export const PURCHASE_REQUEST_ID_MAX_LENGTH = 100;

interface PurchaseBody {
  item?: unknown;
  /**
   * No longer read (SHOP-02): sim interference picks its match when the item
   * is used. Still accepted so older clients that send it keep working.
   */
  target?: unknown;
  /** Optional client-generated id; resending the same id never charges twice. */
  requestId?: unknown;
}

export interface PurchaseResult {
  balance: number;
  /** The `unused` inventory item this purchase added (SHOP-02). */
  item: InventoryItem;
  /** How many items the player now has waiting to be used. */
  unusedCount: number;
  entry: LedgerEntry;
  /** True when this requestId was already bought; nothing new was charged. */
  alreadyApplied: boolean;
}

const refuse = (refusal: PurchaseRefusal) => errorWithDetails(409, refusal.message, { code: refusal.code });

/**
 * POST /shop/purchase (the player themselves). Charges the item's price as a
 * `purchase` ledger entry and adds an `unused` inventory item in the same
 * transaction (SHOP-02). Nothing is applied at purchase: the player uses the
 * item later from their inventory (SHOP-03), which is also where sim
 * interference picks its match. Refusals here cover only money and stock: a
 * player in debt or short of money, or an item not for sale (409). GM
 * interference has its own route (ECO-09).
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  const denied = requireRole(event, 'Wrestler');
  if (denied) return denied;

  try {
    const { data: body, error: parseError } = parseBody<PurchaseBody>(event);
    if (parseError) return parseError;

    const { item, requestId } = body;
    if (item === 'gmInterference') {
      return badRequest('GM interference is requested at POST /shop/gm-interference');
    }
    if (!isPurchasableItem(item)) return badRequest('item must be one of the shop items');
    if (requestId !== undefined && (
      typeof requestId !== 'string' || requestId.trim() === '' || requestId.length > PURCHASE_REQUEST_ID_MAX_LENGTH
    )) {
      return badRequest(`requestId must be 1-${PURCHASE_REQUEST_ID_MAX_LENGTH} characters`);
    }

    const {
      user: { siteConfig },
      roster: { players },
      ledger,
      runInTransaction,
    } = getRepositories();

    const features = await siteConfig.getFeatures();
    if (!features.economy) return forbidden('The league economy is turned off');

    const { sub } = getAuthContext(event);
    const player = await players.findByUserId(sub);
    if (!player) return notFound('No player profile found for this user');
    const playerId = player.playerId;

    const idempotencyKey = itemPurchaseKey(item, playerId, typeof requestId === 'string' ? requestId : uuidv4());

    // A resent requestId returns what it bought, even if the price changed since.
    if (requestId !== undefined) {
      const existing = await ledger.getByIdempotencyKey(idempotencyKey);
      if (existing) return replayed(existing);
    }

    const { shop, currencySymbol } = await siteConfig.getEconomySettings();
    // Attacks are off the catalog while injuries are off (ATK-01), so they can't be bought either.
    const notForSale = !features.injuries && INJURY_SHOP_ITEM_KEYS.includes(item)
      ? { code: 'ITEM_DISABLED' as const, message: 'This item is not for sale right now' }
      : checkItemForSale(item, shop);
    if (notForSale) return refuse(notForSale);
    const price = shop[item].price;

    const balance = player.balance ?? 0;
    const shortOfFunds = checkFunds(balance, price);
    if (shortOfFunds) return refuse(shortOfFunds);

    const inventoryItem: InventoryItem = {
      playerId,
      itemId: uuidv4(),
      item,
      status: 'unused',
      purchasedAt: new Date().toISOString(),
      purchaseKey: idempotencyKey,
      price,
    };

    try {
      await runInTransaction(async (tx) => {
        tx.postLedgerEntry({
          playerId,
          kind: 'purchase',
          amount: -price,
          idempotencyKey,
          ref: { type: 'shop', id: item },
          note: item,
          actorUserId: sub || undefined,
        });
        tx.addInventoryItem(inventoryItem);
      });
    } catch (err) {
      if (err instanceof DuplicatePostingError) {
        const existing = await ledger.getByIdempotencyKey(idempotencyKey);
        if (!existing) throw err;
        return replayed(existing);
      }
      if (err instanceof ConcurrencyError) {
        return conflict('Your balance changed while buying. Try again.');
      }
      if (err instanceof NotFoundError) return notFound('Player not found');
      throw err;
    }

    const entry = await ledger.getByIdempotencyKey(idempotencyKey);
    if (!entry) throw new Error(`Ledger entry ${idempotencyKey} missing after commit`);

    await notifyStaffOfPurchase({
      buyerUserId: sub,
      wrestlerName: player.currentWrestler || player.name,
      item,
      price,
      currencySymbol,
      itemId: inventoryItem.itemId,
    });

    const result: PurchaseResult = {
      balance: entry.balanceAfter,
      item: inventoryItem,
      unusedCount: await getRepositories().inventory.countUnused(playerId),
      entry,
      alreadyApplied: false,
    };
    return created(result);
  } catch (err) {
    console.error('Error buying shop item:', err);
    return serverError('Failed to complete the purchase');
  }
};

interface PurchaseNotice {
  buyerUserId: string;
  wrestlerName: string;
  item: PurchasableItem;
  price: number;
  currencySymbol: string;
  itemId: string;
}

/**
 * Tells every staff member except the buyer about a purchase (SHOP-04), the
 * same fan-out as GM interference. Runs after the commit; any failure is
 * logged and never fails the purchase.
 */
async function notifyStaffOfPurchase(notice: PurchaseNotice): Promise<void> {
  try {
    const staffIds = await listStaffUserIds();
    const message = `${notice.wrestlerName} bought ${PURCHASABLE_ITEM_LABELS[notice.item]} for ${notice.currencySymbol}${notice.price.toLocaleString('en-US')}`;
    await createNotifications(
      staffIds
        .filter((staffId) => staffId !== notice.buyerUserId)
        .map((staffId) => ({
          userId: staffId,
          type: 'shop_purchase' as const,
          message,
          sourceId: notice.itemId,
          sourceType: 'economy' as const,
        })),
    );
  } catch (err) {
    console.error('Failed to notify staff of a shop purchase:', err);
  }
}

/**
 * The answer to a resent requestId: the original entry and the inventory item
 * it paid for. A purchase made before SHOP-02 has no inventory item (its
 * effect went on the player), so it is answered with a 409.
 */
async function replayed(entry: LedgerEntry) {
  const { roster: { players }, inventory } = getRepositories();
  const owned = await inventory.listForPlayer(entry.playerId);
  const item = owned.find((candidate) => candidate.purchaseKey === entry.idempotencyKey);
  if (!item) return conflict('This request was already bought before the inventory existed');
  const player = await players.findById(entry.playerId);
  const result: PurchaseResult = {
    balance: player?.balance ?? 0,
    item,
    unusedCount: await inventory.countUnused(entry.playerId),
    entry,
    alreadyApplied: true,
  };
  return success(result);
}
