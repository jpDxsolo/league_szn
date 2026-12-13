/**
 * Refunds sim interference on a match that will never be simulated (ECO-08):
 * a result recorded by hand, a scheduled match that is deleted, or (ECO-10) a
 * boost added while the official sim was already running.
 *
 * SHOP-03: a boost that came from an inventory item (it has `itemId`) is not
 * refunded as money. Its item goes back to `unused`, so the player can use it
 * on another match; `tx.returnInventoryItem` is guarded on the item still
 * being applied to this match, so running this twice never returns it twice.
 *
 * An older boost (bought straight onto the match, no `itemId`) gets one
 * `refund` entry for exactly what its purchase entry took, keyed
 * `${purchaseKey}#refund`, so running this twice never pays twice.
 *
 * Each boost is its own unit of work: the caller's own transaction may write
 * the same player rows (one DynamoDB operation per item per transaction).
 */
import { getRepositories } from '../repositories';
import { ConcurrencyError, NotFoundError } from '../repositories/errors';
import { DuplicatePostingError } from '../repositories/ledger';
import type { Match, SimBoost } from '../repositories/types';
import { simBoostRefundKey } from './effects';

export type SimBoostRefundReason = 'manualResult' | 'matchDeleted' | 'missedBySim'; // missedBySim: ECO-10

const REFUND_NOTES: Record<SimBoostRefundReason, string> = {
  manualResult: 'Sim interference refunded: the match result was recorded by hand',
  matchDeleted: 'Sim interference refunded: the match was deleted',
  missedBySim: 'Sim interference refunded: it was bought after the sim had already run',
};

/** A concurrent posting for the same player fails the refund; it is safe to retry. */
const MAX_ATTEMPTS = 3;

/** Returns how many boosts were refunded (money posted or item returned) by this call. */
export async function refundSimBoosts(
  match: Pick<Match, 'matchId' | 'simBoosts'>,
  reason: SimBoostRefundReason,
): Promise<number> {
  const boosts = match.simBoosts ?? [];
  let refunded = 0;
  for (const boost of boosts) {
    const done = boost.itemId
      ? await returnBoostItem(match.matchId, boost as SimBoost & { itemId: string })
      : await refundBoostMoney(match.matchId, boost, reason);
    if (done) refunded++;
  }
  return refunded;
}

// SHOP-03
/** Puts the boost's inventory item back to `unused`. False when it already was. */
async function returnBoostItem(matchId: string, boost: SimBoost & { itemId: string }): Promise<boolean> {
  try {
    await getRepositories().runInTransaction(async (tx) => {
      tx.returnInventoryItem(boost.playerId, boost.itemId, matchId);
    });
    return true;
  } catch (err) {
    // Already returned (or no longer applied to this match): nothing left to do.
    if (err instanceof ConcurrencyError) return false;
    throw err;
  }
}

async function refundBoostMoney(matchId: string, boost: SimBoost, reason: SimBoostRefundReason): Promise<boolean> {
  const { ledger, runInTransaction } = getRepositories();
  const purchase = await ledger.getByIdempotencyKey(boost.purchaseKey);
  if (!purchase || purchase.amount >= 0) {
    console.warn(`No purchase entry for sim boost ${boost.purchaseKey}; nothing to refund`);
    return false;
  }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      await runInTransaction(async (tx) => {
        tx.postLedgerEntry({
          playerId: boost.playerId,
          kind: 'refund',
          amount: -purchase.amount,
          idempotencyKey: simBoostRefundKey(boost.purchaseKey),
          ref: { type: 'match', id: matchId },
          note: REFUND_NOTES[reason],
        });
      });
      return true;
    } catch (err) {
      // Already refunded, or the player is gone: nothing left to do.
      if (err instanceof DuplicatePostingError || err instanceof NotFoundError) return false;
      if (err instanceof ConcurrencyError && attempt < MAX_ATTEMPTS) continue;
      throw err;
    }
  }
  return false;
}
