import { APIGatewayProxyHandler } from 'aws-lambda';
import { getAuthContext, requireRole } from '../../lib/auth';
import { getRepositories } from '../../lib/repositories';
import type { InjuryShieldEffect, InventoryItem, Player, SimBoost } from '../../lib/repositories/types';
import { isActiveInjuryShield } from '../../lib/economy/effects';
import { notFound, serverError, success } from '../../lib/response';

/** Most applied items `GET /inventory/me` returns, newest use first. */
export const APPLIED_ITEMS_LIMIT = 50;

/** A sim boost the player has on an upcoming (scheduled) match. */
export type ActiveSimBoost = SimBoost & { matchId: string; matchDate: string };

export interface ActiveEffects {
  /** Injury shields that still have matches to cover. */
  injuryShields: InjuryShieldEffect[];
  /** The player's sim boosts on scheduled matches, soonest first. */
  simBoosts: ActiveSimBoost[];
}

export interface MyInventory {
  /** Waiting to be used, newest purchase first. */
  unused: InventoryItem[];
  /** Already used, newest use first, at most APPLIED_ITEMS_LIMIT. */
  applied: InventoryItem[];
  activeEffects: ActiveEffects;
}

/**
 * What is running for a player right now: shields with matches left and sim
 * boosts on scheduled matches. Shared by `/inventory/me` and the staff
 * inventory view (FINP-01).
 */
export async function loadActiveEffects(player: Pick<Player, 'playerId' | 'effects'>): Promise<ActiveEffects> {
  const scheduled = await getRepositories().competition.matches.listByStatus('scheduled');
  const simBoosts: ActiveSimBoost[] = [];
  for (const match of scheduled) {
    for (const boost of match.simBoosts ?? []) {
      if (boost.playerId === player.playerId) simBoosts.push({ ...boost, matchId: match.matchId, matchDate: match.date });
    }
  }
  simBoosts.sort((a, b) => a.matchDate.localeCompare(b.matchDate));
  return {
    injuryShields: (player.effects ?? []).filter(isActiveInjuryShield),
    simBoosts,
  };
}

/**
 * GET /inventory/me (the player themselves, SHOP-02): their unused items, the
 * latest applied ones, and what is running right now (shields with matches
 * left, sim boosts on upcoming matches).
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  const denied = requireRole(event, 'Wrestler');
  if (denied) return denied;

  try {
    const { roster: { players }, inventory } = getRepositories();
    const { sub } = getAuthContext(event);
    const player = await players.findByUserId(sub);
    if (!player) return notFound('No player profile found for this user');
    const playerId = player.playerId;

    const [unused, applied, activeEffects] = await Promise.all([
      inventory.listForPlayer(playerId, { status: 'unused' }),
      inventory.listForPlayer(playerId, { status: 'applied' }),
      loadActiveEffects(player),
    ]);

    const result: MyInventory = {
      unused,
      applied: [...applied]
        .sort((a, b) => (b.appliedAt ?? '').localeCompare(a.appliedAt ?? ''))
        .slice(0, APPLIED_ITEMS_LIMIT),
      activeEffects,
    };
    return success(result);
  } catch (err) {
    console.error('Error loading own inventory:', err);
    return serverError('Failed to load your inventory');
  }
};
