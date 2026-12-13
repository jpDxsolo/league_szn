/**
 * Shop rules the UI checks before a request (ECO-14). The server checks the
 * same rules again (ECO-08, ECO-09); these only grey items out with a reason.
 */
import type { TFunction } from 'i18next';
import type { Match } from '../../types';
import type { CatalogItem, ShopItemKey } from '../../services/api/economy.api';
import type { PlayerEffect, PurchasableItem, ShopRefusalCode } from '../../services/api/shop.api';

/**
 * Items listed as "coming soon" that can't be bought yet. Empty since ECO-10
 * made every shop effect work; kept so a future item can launch the same way.
 */
export const PENDING_EFFECT_ITEMS: ReadonlySet<ShopItemKey> = new Set<ShopItemKey>();

/** Rehab needs at least this many weeks left on the injury (server: REHAB_MIN_WEEKS_LEFT). */
export const REHAB_MIN_WEEKS_LEFT = 2;

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Whole weeks until `returnsAt`, rounded up; null when there is no injury or it is over. */
export function injuryWeeksLeft(returnsAt: string | undefined, now: Date = new Date()): number | null {
  if (!returnsAt) return null;
  const msLeft = Date.parse(returnsAt) - now.getTime();
  if (!Number.isFinite(msLeft) || msLeft <= 0) return null;
  return Math.ceil(msLeft / WEEK_MS);
}

export type ShopBlockReason =
  | 'comingSoon'
  | 'inDebt'
  | 'insufficientFunds'
  | 'shieldActive'
  | 'noActiveInjury'
  | 'injuryTooShort'
  | 'noScheduledMatch'
  | 'requestPending';

export interface ShopContext {
  balance: number;
  price: number;
  effects: readonly PlayerEffect[];
  /** Scheduled matches the player is in and has not boosted yet. */
  boostableMatchCount: number;
  /** The player already waits on a GM interference request. */
  hasPendingRequest: boolean;
  /** Weeks left on the active injury; null with no injury. */
  injuryWeeksLeft: number | null;
  pendingItems?: ReadonlySet<ShopItemKey>;
}

export function hasActiveShield(effects: readonly PlayerEffect[]): boolean {
  return effects.some((effect) => effect.kind === 'injuryShield' && effect.matchesLeft > 0);
}

/** Why the item can't be bought right now, or null when it can. */
export function shopBlockReason(item: ShopItemKey, context: ShopContext): ShopBlockReason | null {
  const pending = context.pendingItems ?? PENDING_EFFECT_ITEMS;
  if (pending.has(item)) return 'comingSoon';
  if (context.balance < 0) return 'inDebt';
  if (context.price > context.balance) return 'insufficientFunds';
  switch (item) {
    case 'injuryShield':
      return hasActiveShield(context.effects) ? 'shieldActive' : null;
    case 'rehab':
      if (context.injuryWeeksLeft === null || context.injuryWeeksLeft <= 0) return 'noActiveInjury';
      return context.injuryWeeksLeft < REHAB_MIN_WEEKS_LEFT ? 'injuryTooShort' : null;
    case 'simInterference':
      return context.boostableMatchCount === 0 ? 'noScheduledMatch' : null;
    case 'gmInterference':
      return context.hasPendingRequest ? 'requestPending' : null;
    default:
      return null;
  }
}

/** Why an inventory item can't be used right now (SHOP-05). */
export type InventoryUseBlockReason =
  | 'shieldActive'
  | 'noActiveInjury'
  | 'injuryTooShort'
  | 'staminaFull'
  | 'noScheduledMatch';

export interface InventoryUseContext {
  effects: readonly PlayerEffect[];
  /** Weeks left on the active injury; null with no injury. */
  injuryWeeksLeft: number | null;
  stamina: number;
  maxStamina: number;
  /** Scheduled matches the player is in and has not boosted yet. */
  boostableMatchCount: number;
}

/**
 * Why the item can't be used now, or null when it can. Mirrors the "at use"
 * checks in `backend/lib/economy/effects.ts`; the server checks them again.
 */
export function inventoryUseBlockReason(item: PurchasableItem, context: InventoryUseContext): InventoryUseBlockReason | null {
  switch (item) {
    case 'injuryShield':
      return hasActiveShield(context.effects) ? 'shieldActive' : null;
    case 'rehab':
      if (context.injuryWeeksLeft === null || context.injuryWeeksLeft <= 0) return 'noActiveInjury';
      return context.injuryWeeksLeft < REHAB_MIN_WEEKS_LEFT ? 'injuryTooShort' : null;
    case 'staminaTopUp':
      return context.stamina >= context.maxStamina ? 'staminaFull' : null;
    case 'simInterference':
      return context.boostableMatchCount === 0 ? 'noScheduledMatch' : null;
    default:
      return null;
  }
}

/** The effect line for each item, with its numbers from the shop settings. */
export function itemEffectText(item: CatalogItem, t: TFunction): string {
  switch (item.key) {
    case 'injuryShield':
      return t('economyShop.items.injuryShield.effect', {
        percent: Math.round(('chanceReduction' in item ? item.chanceReduction : 0) * 100),
        count: 'matches' in item ? item.matches : 0,
      });
    case 'rehab':
      return t('economyShop.items.rehab.effect', { count: 'weeksOff' in item ? item.weeksOff : 0 });
    case 'staminaTopUp':
      return t('economyShop.items.staminaTopUp.effect', { amount: 'amount' in item ? item.amount : 0 });
    case 'simInterference':
      return t('economyShop.items.simInterference.effect', { boost: 'ratingBoost' in item ? item.ratingBoost : 0 });
    case 'gmInterference':
      return t('economyShop.items.gmInterference.effect');
    default:
      return '';
  }
}

/** Scheduled matches the player is in without a sim boost of theirs, soonest first. */
export function boostableMatches(matches: readonly Match[], playerId: string): Match[] {
  return matches
    .filter((match) => match.status === 'scheduled'
      && match.participants.includes(playerId)
      && !(match.simBoosts ?? []).some((boost) => boost.playerId === playerId))
    .sort((first, second) => first.date.localeCompare(second.date));
}

/** i18n key for a server refusal code, under `economyShop.refusals`. */
export function refusalKey(code: ShopRefusalCode): string {
  return `economyShop.refusals.${code}`;
}

/** `$1,200` / `-$50`, with the league's currency symbol. */
export function formatMoney(amount: number, symbol: string, locale?: string): string {
  const sign = amount < 0 ? '-' : '';
  return `${sign}${symbol}${Math.abs(amount).toLocaleString(locale)}`;
}
