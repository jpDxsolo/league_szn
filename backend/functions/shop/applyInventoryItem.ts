import { APIGatewayProxyHandler } from 'aws-lambda';
import { getAuthContext, requireRole } from '../../lib/auth';
import { parseBody } from '../../lib/parseBody';
import { getRepositories } from '../../lib/repositories';
import { isConcurrentWriteError } from '../../lib/repositories/errors';
import type { InventoryItem, PurchaseOutcome } from '../../lib/repositories/types';
import {
  badRequest,
  conflict,
  errorWithDetails,
  forbidden,
  notFound,
  serverError,
  success,
} from '../../lib/response';
import { useInventoryItem } from '../../lib/economy/applyEffects';
import { PURCHASABLE_ITEM_LABELS, type ApplyRefusal } from '../../lib/economy/effects';
import { createNotifications } from '../../lib/notifications';
import { listStaffUserIds } from '../../lib/staffUsers';

interface ApplyBody {
  /** simInterference: the matchId to use it on. */
  target?: unknown;
}

export interface ApplyInventoryItemResult {
  /** The item, now `applied`. */
  item: InventoryItem;
  outcome: PurchaseOutcome;
}

const refuse = (refusal: ApplyRefusal) => errorWithDetails(409, refusal.message, { code: refusal.code });

/**
 * POST /inventory/{itemId}/apply (the player themselves, SHOP-03). Uses one of
 * the caller's own `unused` inventory items now: writes its effect and marks
 * the item `applied` with `appliedAt`, `appliedTarget` and `outcome` in one
 * unit of work (see `useInventoryItem` in lib/economy/applyEffects.ts).
 *
 * Body `{ target?: matchId }`: required for sim interference, refused for
 * every other item. Refusals (409 with `code`) leave the item unused:
 * NO_ACTIVE_INJURY / INJURY_TOO_SHORT (rehab), STAMINA_FULL (top-up),
 * SHIELD_ACTIVE, MATCH_NOT_SCHEDULED / NOT_IN_MATCH / BOOST_ALREADY_BOUGHT
 * (sim interference), ITEM_ALREADY_USED. Another player's item is a 404.
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  const denied = requireRole(event, 'Wrestler');
  if (denied) return denied;

  try {
    const itemId = event.pathParameters?.itemId;
    if (!itemId) return badRequest('itemId is required');

    // The body is optional: only sim interference needs one.
    let body: ApplyBody = {};
    if (event.body) {
      const parsed = parseBody<ApplyBody>(event);
      if (parsed.error) return parsed.error;
      body = parsed.data;
    }
    const { target } = body;
    if (target !== undefined && (typeof target !== 'string' || target.trim() === '')) {
      return badRequest('target must be a matchId');
    }

    const { user: { siteConfig }, roster: { players }, inventory } = getRepositories();
    const features = await siteConfig.getFeatures();
    if (!features.economy) return forbidden('The league economy is turned off');

    const { sub } = getAuthContext(event);
    const player = await players.findByUserId(sub);
    if (!player) return notFound('No player profile found for this user');

    // Looked up under the caller's own player, so another player's item is not found.
    const item = await inventory.get(player.playerId, itemId);
    if (!item) return notFound('Inventory item not found');
    if (item.item === 'simInterference') {
      if (target === undefined) return badRequest('target (a matchId) is required for sim interference');
    } else if (target !== undefined) {
      return badRequest('target is only used for sim interference');
    }

    let result;
    try {
      result = await useInventoryItem(player.playerId, itemId, target as string | undefined);
    } catch (err) {
      if (isConcurrentWriteError(err)) return conflict('Something changed while using the item. Try again.');
      throw err;
    }

    switch (result.kind) {
      case 'itemNotFound':
        return notFound('Inventory item not found');
      case 'matchNotFound':
        return notFound('Match not found');
      case 'refused':
        return refuse(result.refusal);
      case 'applied': {
        await notifyStaffOfApply({
          userId: sub,
          wrestlerName: player.currentWrestler || player.name,
          item: result.item,
          outcome: result.outcome,
        });
        const response: ApplyInventoryItemResult = { item: result.item, outcome: result.outcome };
        return success(response);
      }
    }
  } catch (err) {
    console.error('Error using inventory item:', err);
    return serverError('Failed to use the item');
  }
};

interface ApplyNotice {
  /** The player who used it; never notified. */
  userId: string;
  wrestlerName: string;
  item: InventoryItem;
  outcome: PurchaseOutcome;
}

/** "Jan 4" from an ISO date or timestamp (UTC). */
const shortDate = (iso: string): string =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** A short English summary of what using the item did, for the staff notification. */
async function describeOutcome(outcome: PurchaseOutcome): Promise<string> {
  switch (outcome.item) {
    case 'rehab':
      return outcome.healed ? 'healed now' : `back ${shortDate(outcome.returnsAt)}`;
    case 'staminaTopUp':
      return `stamina ${outcome.previousStamina} → ${outcome.stamina}`;
    case 'injuryShield':
      return `shield for ${outcome.matchesLeft} ${outcome.matchesLeft === 1 ? 'match' : 'matches'}`;
    case 'simInterference': {
      const match = await getRepositories().competition.matches.findByIdWithDate(outcome.matchId);
      if (!match) return 'boost on a match';
      const format = match.matchFormat ?? match.matchType;
      return `boost on the ${format ? `${format} ` : ''}match on ${shortDate(match.date)}`;
    }
  }
}

/**
 * Tells every staff member except the player about a used item (SHOP-04), the
 * same fan-out as a purchase. Runs after the commit; any failure is logged and
 * never fails the apply.
 */
async function notifyStaffOfApply(notice: ApplyNotice): Promise<void> {
  try {
    const staffIds = await listStaffUserIds();
    const recipients = staffIds.filter((staffId) => staffId !== notice.userId);
    if (recipients.length === 0) return;
    const summary = await describeOutcome(notice.outcome);
    const message = `${notice.wrestlerName} used ${PURCHASABLE_ITEM_LABELS[notice.item.item]}: ${summary}`;
    await createNotifications(
      recipients.map((staffId) => ({
        userId: staffId,
        type: 'shop_item_applied' as const,
        message,
        sourceId: notice.item.itemId,
        sourceType: 'economy' as const,
      })),
    );
  } catch (err) {
    console.error('Failed to notify staff of a used shop item:', err);
  }
}
