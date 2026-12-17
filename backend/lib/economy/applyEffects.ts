/**
 * Applying shop items (ECO-10, SHOP-03). Nothing is applied at purchase any
 * more: a purchase only adds an `unused` inventory item (SHOP-02), and the
 * player uses it later with `POST /inventory/{itemId}/apply`
 * (`useInventoryItem` below). Using an item writes its effect and marks the
 * item `applied` (with `appliedAt`, `appliedTarget` and `outcome`) in one
 * unit of work, so an item is used exactly once:
 *
 * - **Rehab** (`planRehab`): moves the active injury's return `weeksOff`
 *   league weeks earlier and logs a `rehab` change on the injury.
 * - **Stamina top-up** (`planStaminaTopUp`): adds stamina up to the maximum.
 * - **Injury shield** (`planInjuryShield`): appends an `InjuryShieldEffect`
 *   to `Player.effects`. While it has `matchesLeft`, INJ-04's injury roll
 *   takes `reduction` off the chance (`injuryShieldReduction`, passed to
 *   `loadMatchConditionPlan` as `chanceReductionFor`). After a result
 *   commits, `consumeInjuryShields` counts one match off each shield that was
 *   used, in its own unit of work (the result's condition write already owns
 *   the player row), and never fails the result.
 * - **Sim interference**: writes a `SimBoost` (with the item's `itemId`) on
 *   one of the player's own scheduled matches. `simBoostModifiers`
 *   (lib/sim/loadSimInputs.ts) turns it into a rating modifier for the
 *   official sim. If the match is never simulated, `refundSimBoosts` puts the
 *   item back to `unused` instead of refunding money.
 *
 * The item's numbers (weeks off, amount, reduction, boost) come from the shop
 * settings at the time it is used. A racing write is retried from a fresh
 * read.
 */
import { getRepositories } from '../repositories';
import { isConcurrentWriteError } from '../repositories/errors';
import type { UnitOfWork } from '../repositories/unitOfWork';
import type {
  CurrentInjury,
  InjuryChange,
  InjuryPatch,
  PlayerConditionGuard,
  PlayerConditionPatch,
} from '../repositories/injuries';
import { applyInventoryItemApplication, type InventoryItemApplication } from '../repositories/inventory';
import type {
  InjuryShieldEffect,
  InventoryItem,
  Player,
  PurchaseOutcome,
} from '../repositories/types';
import type { ShopSettings } from '../policies/economyDefaults';
import { activeInjury, currentStamina, injuryWeeksLeft } from '../injuries';
import { returnDate } from '../policies/fatigue';
import { leagueWeekOf } from '../leagueWeek';
import {
  buildPlayerEffect,
  buildSimBoost,
  checkInjuryShield,
  checkRehab,
  checkSimInterference,
  checkStaminaTopUp,
  isActiveInjuryShield,
  type ApplyRefusal,
} from './effects';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A racing write to the player row is retried this many times. */
export const EFFECT_WRITE_ATTEMPTS = 3;

type EffectsField = Pick<Player, 'effects'>;

// ─── Injury shield ──────────────────────────────────────────────────

/** The player's active injury shield and where it sits in `effects`, or null. */
export function activeInjuryShield(player: EffectsField): { effect: InjuryShieldEffect; index: number } | null {
  const effects = player.effects ?? [];
  const index = effects.findIndex(isActiveInjuryShield);
  return index === -1 ? null : { effect: effects[index] as InjuryShieldEffect, index };
}

/** Injury chance reduction (0..1) from an active shield; 0 without one. */
export function injuryShieldReduction(player: EffectsField): number {
  return activeInjuryShield(player)?.effect.reduction ?? 0;
}

/**
 * After a result commits: count one match off the active shield of each
 * player whose roll it reduced. Each player is its own unit of work, read
 * fresh. A player whose shield is already gone (two results raced on its
 * last match) is skipped. Logs failures; never throws.
 */
export async function consumeInjuryShields(playerIds: readonly string[]): Promise<void> {
  const { roster: { players }, runInTransaction } = getRepositories();
  for (const playerId of new Set(playerIds)) {
    for (let attempt = 1; attempt <= EFFECT_WRITE_ATTEMPTS; attempt++) {
      try {
        const player = await players.findById(playerId);
        const shield = player ? activeInjuryShield(player) : null;
        if (!shield) break;
        const before = shield.effect.matchesLeft;
        await runInTransaction(async (tx) => {
          tx.updatePlayerCondition(playerId, {
            useEffect: {
              effectId: shield.effect.effectId,
              index: shield.index,
              matchesLeft: { before, after: before - 1 },
            },
          });
        });
        break;
      } catch (err) {
        if (isConcurrentWriteError(err) && attempt < EFFECT_WRITE_ATTEMPTS) continue;
        console.error(`Injury shield use failed for ${playerId}:`, err);
        break;
      }
    }
  }
}

// ─── Rehab ──────────────────────────────────────────────────────────

/**
 * The return date after rehab: `weeksOff` league weeks earlier, still on a
 * week boundary (Sunday 00:00 league time, INJ-02 `returnDate`). Never earlier
 * than one week from the injury's start, never before the next boundary from
 * `now`, and never later than it was.
 */
export function rehabReturnDate(
  injury: Pick<CurrentInjury, 'startedAt' | 'returnsAt'>,
  weeksOff: number,
  now: Date | string,
  timezone: string,
): string {
  const current = Date.parse(injury.returnsAt);
  const weeks = Math.max(0, Math.trunc(weeksOff));
  // Land mid-week, then snap to that week's start: robust to DST hours.
  const moved = leagueWeekOf(new Date(current - weeks * WEEK_MS + DAY_MS / 2), timezone).weekStart.getTime();
  const oneWeekFromStart = returnDate(injury.startedAt, 1, timezone).getTime();
  const nextBoundary = returnDate(now, 0, timezone).getTime();
  return new Date(Math.min(current, Math.max(moved, oneWeekFromStart, nextBoundary))).toISOString();
}

/** The injury's length after its return moved earlier: one week less per boundary moved, at least 1. */
function weeksAfterRehab(weeks: number, returnsAtBefore: string, returnsAtAfter: string): number {
  const weeksMoved = Math.round((Date.parse(returnsAtBefore) - Date.parse(returnsAtAfter)) / WEEK_MS);
  return Math.max(1, weeks - weeksMoved);
}

export interface RehabPlan {
  injuryStartedAt: string;
  returnsAtBefore: string;
  returnsAt: string;
  injuryPatch: InjuryPatch;
  conditionPatch: PlayerConditionPatch;
  guard: PlayerConditionGuard;
}

/** Pure: the writes for a rehab of `weeksOff` weeks on the player's active injury; null without one. */
export function planRehab(
  player: Pick<Player, 'playerId' | 'userId' | 'currentInjury'>,
  weeksOff: number,
  now: string,
  timezone: string,
): RehabPlan | null {
  const injury = activeInjury(player, now);
  if (!injury) return null;
  const returnsAt = rehabReturnDate(injury, weeksOff, now, timezone);
  const weeks = weeksAfterRehab(injury.weeks, injury.returnsAt, returnsAt);
  const change: InjuryChange = {
    kind: 'rehab',
    at: now,
    by: player.userId || player.playerId,
    returnsAtBefore: injury.returnsAt,
    returnsAtAfter: returnsAt,
    weeksBefore: injury.weeks,
    weeksAfter: weeks,
  };
  return {
    injuryStartedAt: injury.startedAt,
    returnsAtBefore: injury.returnsAt,
    returnsAt,
    injuryPatch: { returnsAt, weeks, appendChanges: [change] },
    conditionPatch: { currentInjury: { ...injury, returnsAt, weeks } },
    guard: { currentInjuryId: injury.injuryId },
  };
}

// ─── Stamina top-up ─────────────────────────────────────────────────

/** Stamina after a top-up: `amount` added, capped at `maxStamina`. */
export function toppedUpStamina(stamina: number, amount: number, maxStamina: number): number {
  return Math.min(maxStamina, Math.max(0, stamina) + Math.max(0, amount));
}

/** Pure: the write for a stamina top-up of `amount`. */
export function planStaminaTopUp(
  player: Pick<Player, 'stamina' | 'currentInjury'>,
  amount: number,
  maxStamina: number,
): { patch: PlayerConditionPatch; guard: PlayerConditionGuard } {
  return {
    patch: { stamina: toppedUpStamina(currentStamina(player, maxStamina), amount, maxStamina) },
    guard: { stamina: typeof player.stamina === 'number' ? player.stamina : null },
  };
}

// ─── Injury shield from the inventory (SHOP-03) ─────────────────────

/**
 * Pure: the write that starts `effect` (a new shield), guarded on the number
 * of effects as read so a shield started in the meantime is never doubled.
 * It counts down from the player's next match.
 */
export function planInjuryShield(
  player: EffectsField,
  effect: InjuryShieldEffect,
): { patch: PlayerConditionPatch; guard: PlayerConditionGuard } {
  return {
    patch: { addEffect: effect },
    guard: { effectCount: (player.effects ?? []).length },
  };
}

// ─── Using an inventory item (SHOP-03) ──────────────────────────────

export type UseInventoryItemResult =
  | { kind: 'applied'; item: InventoryItem; outcome: PurchaseOutcome }
  | { kind: 'refused'; refusal: ApplyRefusal }
  /** The caller has no such item (another player's item looks the same). */
  | { kind: 'itemNotFound' }
  | { kind: 'matchNotFound' };

/** What one attempt would write: the effect, the item's application and the result. */
type UsePlan =
  | { refusal: ApplyRefusal }
  | { matchNotFound: true }
  | { stage: (tx: UnitOfWork) => void; outcome: PurchaseOutcome; appliedTarget?: string };

const ITEM_ALREADY_USED: ApplyRefusal = {
  code: 'ITEM_ALREADY_USED',
  message: 'This item was already used or refunded',
};

/**
 * Uses one of the player's inventory items now (`POST /inventory/{itemId}/apply`):
 * checks it can be used, then writes its effect and `tx.markInventoryItemApplied`
 * in one unit of work. A refusal leaves the item `unused`. `target` is the
 * matchId for sim interference (the caller checks it is given only there).
 * A racing write is retried from a fresh read; the last one throws.
 */
export async function useInventoryItem(
  playerId: string,
  itemId: string,
  target: string | undefined,
  now: Date = new Date(),
): Promise<UseInventoryItemResult> {
  const repos = getRepositories();
  const { roster: { players }, inventory, runInTransaction } = repos;
  const { shop } = await repos.user.siteConfig.getEconomySettings();
  const appliedAt = now.toISOString();

  for (let attempt = 1; ; attempt++) {
    const [player, item] = await Promise.all([players.findById(playerId), inventory.get(playerId, itemId)]);
    if (!player || player.deletedAt || !item) return { kind: 'itemNotFound' };
    if (item.status !== 'unused') return { kind: 'refused', refusal: ITEM_ALREADY_USED };

    const plan = await planUse(player, item, target, shop, appliedAt);
    if ('refusal' in plan) return { kind: 'refused', refusal: plan.refusal };
    if ('matchNotFound' in plan) return { kind: 'matchNotFound' };

    const application: InventoryItemApplication = {
      appliedAt,
      ...(plan.appliedTarget !== undefined && { appliedTarget: plan.appliedTarget }),
      outcome: plan.outcome,
    };
    try {
      await runInTransaction(async (tx) => {
        plan.stage(tx);
        tx.markInventoryItemApplied(playerId, itemId, application);
      });
      return { kind: 'applied', item: applyInventoryItemApplication(item, application), outcome: plan.outcome };
    } catch (err) {
      if (isConcurrentWriteError(err) && attempt < EFFECT_WRITE_ATTEMPTS) continue;
      throw err;
    }
  }
}

async function planUse(
  player: Player,
  item: InventoryItem,
  target: string | undefined,
  shop: ShopSettings,
  now: string,
): Promise<UsePlan> {
  const playerId = player.playerId;
  switch (item.item) {
    case 'rehab': {
      const tunables = await getRepositories().user.siteConfig.getInjuryTunables();
      const refusal = checkRehab(injuryWeeksLeft(player, now));
      if (refusal) return { refusal };
      const plan = planRehab(player, shop.rehab.weeksOff, now, tunables.timezone);
      if (!plan) return { refusal: { code: 'NO_ACTIVE_INJURY', message: 'Rehab needs an active injury' } };
      return {
        stage: (tx) => {
          tx.updateInjury(playerId, plan.injuryStartedAt, plan.injuryPatch);
          tx.updatePlayerCondition(playerId, plan.conditionPatch, plan.guard);
        },
        outcome: {
          item: 'rehab',
          previousReturnsAt: plan.returnsAtBefore,
          returnsAt: plan.returnsAt,
          healed: Date.parse(plan.returnsAt) <= Date.parse(now),
        },
      };
    }
    case 'staminaTopUp': {
      const { maxStamina } = await getRepositories().user.siteConfig.getInjuryTunables();
      const previousStamina = currentStamina(player, maxStamina);
      const refusal = checkStaminaTopUp(previousStamina, maxStamina);
      if (refusal) return { refusal };
      const { patch, guard } = planStaminaTopUp(player, shop.staminaTopUp.amount, maxStamina);
      return {
        stage: (tx) => tx.updatePlayerCondition(playerId, patch, guard),
        outcome: { item: 'staminaTopUp', previousStamina, stamina: patch.stamina ?? previousStamina },
      };
    }
    case 'injuryShield': {
      const refusal = checkInjuryShield(player.effects);
      if (refusal) return { refusal };
      const effect = buildPlayerEffect('injuryShield', shop, {
        effectId: item.itemId,
        purchasedAt: item.purchasedAt,
        purchaseKey: item.purchaseKey,
      }) as InjuryShieldEffect;
      const { patch, guard } = planInjuryShield(player, effect);
      return {
        stage: (tx) => tx.updatePlayerCondition(playerId, patch, guard),
        outcome: { item: 'injuryShield', matchesLeft: effect.matchesLeft, reduction: effect.reduction },
      };
    }
    case 'simInterference': {
      if (target === undefined) {
        return { refusal: { code: 'MATCH_NOT_SCHEDULED', message: 'Sim interference needs a scheduled match' } };
      }
      const match = await getRepositories().competition.matches.findByIdWithDate(target);
      if (!match) return { matchNotFound: true };
      const refusal = checkSimInterference(match, playerId);
      if (refusal) return { refusal };
      const boost = buildSimBoost(playerId, shop, {
        purchasedAt: item.purchasedAt,
        purchaseKey: item.purchaseKey,
        itemId: item.itemId,
      });
      return {
        // Guarded on the match as read: still scheduled, no boost added since.
        stage: (tx) => tx.updateMatch(
          match.matchId,
          match.date,
          { simBoosts: [...(match.simBoosts ?? []), boost] },
          { kind: 'unchangedSince', updatedAt: match.updatedAt },
        ),
        outcome: { item: 'simInterference', matchId: match.matchId, ratingBoost: boost.boost },
        appliedTarget: match.matchId,
      };
    }
    case 'attack':
    case 'maskedAttack':
      // ATK-01 only sells attacks; using one on a target comes with ATK-04.
      return { refusal: { code: 'ITEM_DISABLED', message: 'Attacks can not be used yet' } };
  }
}
