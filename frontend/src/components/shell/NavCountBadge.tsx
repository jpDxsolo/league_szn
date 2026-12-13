import { useTranslation } from 'react-i18next';
import { useInventoryCount } from '../../hooks/useInventoryCount';
import type { NavBadgeKey } from '../../config/navConfig';
import './NavCountBadge.css';

/** SHOP-06: a count pill on a nav item, hidden at 0. Same look as the notification bell's. */
export default function NavCountBadge({ badgeKey }: { badgeKey: NavBadgeKey }) {
  const { t } = useTranslation();
  const inventoryCount = useInventoryCount();
  const count = badgeKey === 'unusedInventory' ? inventoryCount : 0;
  if (count <= 0) return null;

  return (
    <>
      <span className="nav-count-badge" aria-hidden="true" data-testid="nav-count-badge">
        {count > 99 ? '99+' : count}
      </span>
      <span className="sr-only">{t('nav.badges.unusedInventory', { count })}</span>
    </>
  );
}
