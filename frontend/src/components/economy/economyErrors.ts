import type { TFunction } from 'i18next';
import { ApiError } from '../../services/api/apiClient';
import { isCounterRefusalCode, type ContractOfferError } from '../../services/api/contracts.api';
import { isShopRefusalCode } from '../../services/api/shop.api';
import { refusalKey } from './shopItems';

/**
 * The message for a refused counter offer (CTR-04): a friendly line for a known
 * refusal code, the offer rules the server's check failed, the server's own
 * message, or a general fallback.
 */
export function counterErrorMessage(err: unknown, t: TFunction): string {
  if (err instanceof ApiError) {
    if (isCounterRefusalCode(err.code)) return t(`myContract.counter.refusals.${err.code}`, err.message);
    const errors = err.details['errors'];
    if (Array.isArray(errors) && errors.length > 0) {
      return (errors as ContractOfferError[])
        .map((error) => t(`contracts.offer.serverErrors.${error.code}`, error.message))
        .join(' ');
    }
    if (err.message) return err.message;
  }
  return t('myContract.counter.failed', 'Could not send your counter offer.');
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
