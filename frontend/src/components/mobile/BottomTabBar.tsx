import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LogIn } from 'lucide-react';
import { useNavContext } from '../../hooks/useNavContext';
import { useNavBadges } from '../../hooks/useNavBadges';
import { useInventoryCount } from '../../hooks/useInventoryCount';
import { usePatchNotesBadgeCount } from '../../hooks/usePatchNotesBadge';
import {
  getActiveSectionKey,
  getSectionLandingPath,
  getVisibleSections,
  isAdminPath,
  sectionHasBadge,
} from '../../config/navConfig';
import './BottomTabBar.css';

/**
 * Fixed tab bar with the same sections as the desktop header. BDG-09: the
 * pages under a section are hidden on phones, so a section with a badged page
 * inside gets a dot on its icon.
 */
export default function BottomTabBar() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const navContext = useNavContext();
  const badges = useNavBadges();
  // Keeps the unused-items count in step with the profile; the value itself is read from `badges`.
  useInventoryCount();
  const patchNotesCount = usePatchNotesBadgeCount();

  // Admin hangs off the Me hub on phones, so its pages keep Me highlighted.
  const activeKey = isAdminPath(pathname) ? 'me' : getActiveSectionKey(pathname, navContext.isAuthenticated);

  return (
    <nav className="bottom-tab-bar" aria-label={t('mobileNav.ariaLabel')}>
      {getVisibleSections(navContext).map((section) => {
        const active = section.key === activeKey;
        const isSignIn = section.key === 'me' && !navContext.isAuthenticated;
        const Icon = isSignIn ? LogIn : section.icon;
        const label = t(isSignIn ? 'common.signIn' : section.labelKey);
        const hasBadge = sectionHasBadge(section, navContext, badges, patchNotesCount);
        return (
          <Link
            key={section.key}
            to={getSectionLandingPath(section, navContext)}
            className={`bottom-tab-bar__item ${active ? 'bottom-tab-bar__item--active' : ''}`}
            aria-current={active ? 'page' : undefined}
            aria-label={hasBadge ? t('nav.badges.sectionNew', { section: label }) : undefined}
          >
            <span className="bottom-tab-bar__icon-wrap">
              <Icon aria-hidden="true" className="bottom-tab-bar__icon" size={24} />
              {hasBadge && <span className="bottom-tab-bar__dot" aria-hidden="true" data-testid="section-badge-dot" />}
            </span>
            <span className="bottom-tab-bar__label">{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
