/**
 * An admin refund of a shop item (SHOP-03). Gives back what the item cost
 * (a `refund` ledger entry for `price`, keyed `${purchaseKey}#refund`) and
 * marks the item `refunded` in the same unit of work, so the money and the
 * item never disagree. A refunded item can't be used, and a second refund
 * returns `alreadyRefunded` without paying again.
 *
 * An effect the item already started (a running shield, a boost on a match)
 * stays where it is; only the money goes back.
 *
 * There is no admin route for this yet; it is the one place an admin refund
 * should go through once there is.
 */
import { getRepositories } from '../repositories';
import { ConcurrencyError } from '../repositories/errors';
import { DuplicatePostingError } from '../repositories/ledger';
import type { InventoryItem } from '../repositories/types';
import { simBoostRefundKey } from './effects';

export type RefundInventoryItemResult =
  | { kind: 'refunded'; item: InventoryItem }
  | { kind: 'notFound' }
  | { kind: 'alreadyRefunded' };

/** The refund key derives from the purchase key, like a sim boost refund. */
export const inventoryItemRefundKey = (purchaseKey: string): string => simBoostRefundKey(purchaseKey);

export async function refundInventoryItem(
  playerId: string,
  itemId: string,
  options: { actorUserId?: string; note?: string; now?: Date } = {},
): Promise<RefundInventoryItemResult> {
  const { inventory, runInTransaction } = getRepositories();
  const item = await inventory.get(playerId, itemId);
  if (!item) return { kind: 'notFound' };
  if (item.status === 'refunded') return { kind: 'alreadyRefunded' };

  const refundedAt = (options.now ?? new Date()).toISOString();
  try {
    await runInTransaction(async (tx) => {
      // A ledger entry can't be zero: a free item (e.g. migrated) only changes status.
      if (item.price > 0) {
        tx.postLedgerEntry({
          playerId,
          kind: 'refund',
          amount: item.price,
          idempotencyKey: inventoryItemRefundKey(item.purchaseKey),
          ref: { type: 'inventoryItem', id: itemId },
          note: options.note ?? `Refund: ${item.item}`,
          ...(options.actorUserId && { actorUserId: options.actorUserId }),
        });
      }
      tx.markInventoryItemRefunded(playerId, itemId, refundedAt);
    });
  } catch (err) {
    if (err instanceof DuplicatePostingError) return { kind: 'alreadyRefunded' };
    if (err instanceof ConcurrencyError) {
      const latest = await inventory.get(playerId, itemId);
      if (latest?.status === 'refunded') return { kind: 'alreadyRefunded' };
    }
    throw err;
  }
  return { kind: 'refunded', item: { ...item, status: 'refunded', refundedAt } };
}
