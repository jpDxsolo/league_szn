import { useTranslation } from 'react-i18next';
import { useInventoryCount } from '../../hooks/useInventoryCount';
import { useNavBadges } from '../../hooks/useNavBadges';
import { usePatchNotesBadgeCount } from '../../hooks/usePatchNotesBadge';
import { badgeValue, type NavBadgeKey } from '../../config/navConfig';
import './NavCountBadge.css';

function capped(value: number): string {
  return value > 99 ? '99+' : String(value);
}

/**
 * SHOP-06, BDG-06, BDG-11: a pill on a nav item, hidden at 0. Same look as the
 * notification bell's. `standings` shows movement (▲3 / ▼2); every other key a count.
 */
export default function NavCountBadge({ badgeKey }: { badgeKey: NavBadgeKey }) {
  const { t } = useTranslation();
  const badges = useNavBadges();
  // Keeps the unused-items count in step with the profile; the value itself is read from `badges`.
  useInventoryCount();
  const patchNotesCount = usePatchNotesBadgeCount();
  const value = badgeKey === 'patchNotes' ? patchNotesCount : badgeValue(badgeKey, badges);

  if (badgeKey === 'standings') {
    if (value === 0) return null;
    const up = value > 0;
    const places = Math.abs(value);
    return (
      <>
        <span
          className={`nav-count-badge nav-count-badge--${up ? 'up' : 'down'}`}
          aria-hidden="true"
          data-testid="nav-count-badge"
        >
          {up ? '▲' : '▼'}
          {capped(places)}
        </span>
        <span className="sr-only">{t(up ? 'nav.badges.standingsUp' : 'nav.badges.standingsDown', { count: places })}</span>
      </>
    );
  }

  if (value <= 0) return null;

  return (
    <>
      <span className="nav-count-badge" aria-hidden="true" data-testid="nav-count-badge">
        {capped(value)}
      </span>
      <span className="sr-only">{t(`nav.badges.${badgeKey}`, { count: value })}</span>
    </>
  );
}
