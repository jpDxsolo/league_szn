import type { TFunction } from 'i18next';
import type { PurchaseOutcome } from '../../services/api/shop.api';
import { formatMatchDate } from '../../utils/dateUtils';

/*
 * What using an inventory item did, in one line (SHOP-05). Shared by the
 * inventory's result dialog and its history; staff views can use it too.
 */

const SHORT_DATE: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };

/** A short day like "Jan 4", in the viewer's time zone. */
export function shortDate(iso: string, language: string): string {
  return formatMatchDate(iso, language, SHORT_DATE);
}

/**
 * "Back Jan 4, was Jan 11" / "Fully healed", "Stamina 55 → 75",
 * "Active for your next 3 matches", "+5% rating for Dec 1 vs Rival".
 * `describeMatch` names the boosted match when the caller knows it.
 */
export function outcomeSummary(
  outcome: PurchaseOutcome,
  t: TFunction,
  language: string,
  describeMatch?: (matchId: string) => string | undefined,
): string {
  switch (outcome.item) {
    case 'rehab':
      return outcome.healed
        ? t('inventory.outcome.rehabHealed')
        : t('inventory.outcome.rehab', {
          date: shortDate(outcome.returnsAt, language),
          previous: shortDate(outcome.previousReturnsAt, language),
        });
    case 'staminaTopUp':
      return t('inventory.outcome.staminaTopUp', { from: outcome.previousStamina, to: outcome.stamina });
    case 'injuryShield':
      return t('inventory.outcome.injuryShield', { count: outcome.matchesLeft });
    case 'simInterference': {
      const match = describeMatch?.(outcome.matchId);
      return match
        ? t('inventory.outcome.simInterference', { boost: outcome.ratingBoost, match })
        : t('inventory.outcome.simInterferenceNoMatch', { boost: outcome.ratingBoost });
    }
    default:
      return '';
  }
}
