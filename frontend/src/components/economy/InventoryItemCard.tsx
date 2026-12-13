import { useTranslation } from 'react-i18next';
import type { InventoryItem } from '../../services/api/shop.api';
import { formatInstant } from '../../utils/dateUtils';
import Button from '../ui/Button';
import Card from '../ui/Card';

export interface InventoryItemCardProps {
  item: InventoryItem;
  /** What the item does, with its numbers from the shop settings. */
  effect: string;
  /** Why it can't be used now, already translated; null when it can. */
  blockedReason: string | null;
  onUse: (item: InventoryItem) => void;
}

/** One unused item in the inventory grid (SHOP-05). */
export default function InventoryItemCard({ item, effect, blockedReason, onUse }: InventoryItemCardProps) {
  const { t, i18n } = useTranslation();
  const name = t(`economyShop.items.${item.item}.name`);

  return (
    <Card className={`inventory-item${blockedReason ? ' inventory-item--blocked' : ''}`}>
      <h3 className="inventory-item__name">{name}</h3>
      {effect && <p className="inventory-item__effect">{effect}</p>}
      <p className="inventory-item__date">
        {t('inventory.bought', { date: formatInstant(item.purchasedAt, i18n.language) })}
      </p>
      {blockedReason && <p className="inventory-item__reason">{blockedReason}</p>}
      <Button
        size="sm"
        disabled={blockedReason !== null}
        onClick={() => onUse(item)}
        aria-label={t('inventory.useItem', { item: name })}
      >
        {t('inventory.use')}
      </Button>
    </Card>
  );
}
