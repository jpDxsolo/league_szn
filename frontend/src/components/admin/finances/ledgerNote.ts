import type { TFunction } from 'i18next';
import { SHOP_ITEM_KEYS, type ShopItemKey } from '../../../services/api/economy.api';

const isShopItemKey = (value: string): value is ShopItemKey =>
  (SHOP_ITEM_KEYS as readonly string[]).includes(value);

/**
 * Shop purchases write the item key as the ledger note (`rehab`,
 * `gmInterference`, `gmInterference refund`). Shows those as item names;
 * any other note, such as a GM's bonus reason, is shown as written.
 */
export function ledgerNoteLabel(note: string | undefined, t: TFunction): string {
  if (!note) return '';
  if (isShopItemKey(note)) return t(`economyShop.items.${note}.name`);
  const refunded = /^(\w+) refund$/.exec(note)?.[1];
  if (refunded && isShopItemKey(refunded)) {
    return t('admin.finances.noteRefund', { item: t(`economyShop.items.${refunded}.name`) });
  }
  return note;
}
