import type { TFunction } from 'i18next';
import { ApiError } from '../../services/api/apiClient';
import { isCounterRefusalCode, type ContractOfferError } from '../../services/api/contracts.api';
import { isShopRefusalCode } from '../../services/api/shop.api';
import { refusalKey } from './shopItems';

/** The offer rules a 400 `errors[]` says failed, as one line; null when there are none. */
function offerRuleErrors(err: ApiError, t: TFunction): string | null {
  const errors = err.details['errors'];
  if (!Array.isArray(errors) || errors.length === 0) return null;
  return (errors as ContractOfferError[])
    .map((error) => t(`contracts.offer.serverErrors.${error.code}`, error.message))
    .join(' ');
}

/**
 * The message for a refused counter offer (CTR-04): a friendly line for a known
 * refusal code, the offer rules the server's check failed, the server's own
 * message, or a general fallback.
 */
export function counterErrorMessage(err: unknown, t: TFunction): string {
  if (err instanceof ApiError) {
    if (isCounterRefusalCode(err.code)) return t(`myContract.counter.refusals.${err.code}`, err.message);
    const rules = offerRuleErrors(err, t);
    if (rules) return rules;
    if (err.message) return err.message;
  }
  return t('myContract.counter.failed', 'Could not send your counter offer.');
}

/**
 * The 409 message accept-counter sends when the player signed another contract
 * first (`PLAYER_UNDER_CONTRACT_MESSAGE` in backend/functions/contracts/acceptCounter.ts).
 * It has no refusal code, so the message is the only way to tell it apart.
 */
const PLAYER_UNDER_CONTRACT_MESSAGE = 'This player already has an active contract';

/**
 * The message for a GM's refused answer to a counter (CTR-05): accept, counter
 * back or withdraw. A friendly line for a known refusal code or for a player who
 * already signed elsewhere, the offer rules the server's check failed, the
 * server's own message, or `fallback`.
 */
export function gmNegotiationErrorMessage(err: unknown, t: TFunction, fallback: string): string {
  if (err instanceof ApiError) {
    if (isCounterRefusalCode(err.code)) return t(`contracts.desk.refusals.${err.code}`, err.message);
    if (err.status === 409 && err.message === PLAYER_UNDER_CONTRACT_MESSAGE) {
      return t('contracts.desk.refusals.signedElsewhere', err.message);
    }
    const rules = offerRuleErrors(err, t);
    if (rules) return rules;
    if (err.message) return err.message;
  }
  return fallback;
}

/**
 * The message for a failed shop, GM interference, fine or no-show request:
 * a translated refusal when the server sent a known `code`, the server's own
 * message for other API errors, and `fallback` otherwise.
 */
export function economyErrorMessage(err: unknown, t: TFunction, fallback: string): string {
  if (err instanceof ApiError) {
    if (isShopRefusalCode(err.code)) return t(refusalKey(err.code), err.message);
    if (err.message) return err.message;
  }
  return fallback;
}
