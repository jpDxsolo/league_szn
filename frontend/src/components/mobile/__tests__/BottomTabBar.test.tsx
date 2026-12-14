import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18next, { type TFunction } from 'i18next';
import type { SiteFeatures } from '../../../services/api';
import type { NavBadges } from '../../../services/api/navBadges.api';
import de from '../../../i18n/locales/de.json';

const { mockUseAuth, mockUseSiteConfig, badgeState, translator } = vi.hoisted(() => ({
  mockUseAuth: vi.fn(),
  mockUseSiteConfig: vi.fn(),
  badgeState: { badges: {} as NavBadges, patchNotes: 0 },
  translator: { t: null as ((key: string, options?: Record<string, unknown>) => string) | null },
}));

vi.mock('../../../contexts/AuthContext', () => ({ useAuth: mockUseAuth }));
vi.mock('../../../contexts/SiteConfigContext', () => ({ useSiteConfig: mockUseSiteConfig }));
vi.mock('../../../hooks/useNavBadges', () => ({ useNavBadges: () => badgeState.badges }));
vi.mock('../../../hooks/useInventoryCount', () => ({ useInventoryCount: () => badgeState.badges.unusedInventory ?? 0 }));
vi.mock('../../../hooks/usePatchNotesBadge', () => ({ usePatchNotesBadgeCount: () => badgeState.patchNotes }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => (translator.t ? translator.t(key, options) : key) }),
}));

import BottomTabBar from '../BottomTabBar';

const ALL_FEATURES: SiteFeatures = {
  challenges: true,
  promos: true,
  contenders: true,
  statistics: true,
  stables: true,
  notifications: true,
  rivalries: true,
  transfers: true,
  ticker: true,
  economy: true,
  injuries: true,
};

function renderTabBar(route = '/') {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <BottomTabBar />
    </MemoryRouter>,
  );
}

describe('BottomTabBar', () => {
  beforeEach(() => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isWrestler: true, isAdminOrModerator: false, isSuperAdmin: false });
    mockUseSiteConfig.mockReturnValue({ features: ALL_FEATURES });
    badgeState.badges = {};
    badgeState.patchNotes = 0;
    translator.t = null;
  });

  it('renders the five sections', () => {
    renderTabBar();
    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
      'nav.sections.home',
      'nav.sections.events',
      'nav.sections.rankings',
      'nav.sections.storylines',
      'nav.sections.me',
    ]);
  });

  it.each([
    ['/', 'nav.sections.home'],
    ['/activity', 'nav.sections.home'],
    ['/events/abc/results', 'nav.sections.events'],
    ['/matches', 'nav.sections.events'],
    ['/stats/records', 'nav.sections.rankings'],
    ['/player/p1', 'nav.sections.rankings'],
    ['/promos/p1', 'nav.sections.storylines'],
    ['/my-faction', 'nav.sections.me'],
    ['/contenders/my-status', 'nav.sections.me'],
    ['/admin/players', 'nav.sections.me'],
  ])('highlights the section for %s', (route, label) => {
    renderTabBar(route);
    const current = screen.getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'page');
    expect(current.map((link) => link.textContent)).toEqual([label]);
  });

  it('turns Me into a sign-in entry when signed out', () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: false, isWrestler: false, isAdminOrModerator: false, isSuperAdmin: false });
    renderTabBar();
    expect(screen.getByRole('link', { name: 'common.signIn' })).toHaveAttribute('href', '/me');
    expect(screen.queryByRole('link', { name: 'nav.sections.me' })).not.toBeInTheDocument();
  });

  it('does not light Sign In for a guest reading help', () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: false, isWrestler: false, isAdminOrModerator: false, isSuperAdmin: false });
    renderTabBar('/guide/wiki/league-rules');
    const current = screen.getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'page');
    expect(current).toEqual([]);
  });

  it('lands Storylines on the first enabled tab', () => {
    mockUseSiteConfig.mockReturnValue({ features: { ...ALL_FEATURES, rivalries: false } });
    renderTabBar();
    expect(screen.getByRole('link', { name: 'nav.sections.storylines' })).toHaveAttribute('href', '/promos');
  });

  it('hides Storylines when all of its features are off', () => {
    mockUseSiteConfig.mockReturnValue({ features: { ...ALL_FEATURES, rivalries: false, promos: false, stables: false } });
    renderTabBar();
    expect(screen.queryByRole('link', { name: 'nav.sections.storylines' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('link')).toHaveLength(4);
  });

  describe('section dot (BDG-09)', () => {
    const dotted = () =>
      screen
        .getAllByRole('link')
        .filter((link) => link.querySelector('[data-testid="section-badge-dot"]'))
        .map((link) => link.querySelector('.bottom-tab-bar__label')?.textContent);

    it('shows no dot when every badge is 0', () => {
      badgeState.badges = { standings: { movement: 0 }, contenders: { count: 0 }, shop: { count: 0 }, unusedInventory: 0 };
      renderTabBar();
      expect(screen.queryByTestId('section-badge-dot')).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'nav.sections.rankings' })).toBeInTheDocument();
    });

    it('lights Rankings when Standings has moved, and says so to screen readers', () => {
      badgeState.badges = { standings: { movement: -2 } };
      renderTabBar();
      expect(dotted()).toEqual(['nav.sections.rankings']);
      expect(screen.getByRole('link', { name: 'nav.badges.sectionNew' })).toHaveAttribute('href', '/standings');
    });

    it('ignores a badge on a tab whose feature is off', () => {
      mockUseSiteConfig.mockReturnValue({ features: { ...ALL_FEATURES, contenders: false } });
      badgeState.badges = { contenders: { count: 3 } };
      renderTabBar();
      expect(screen.queryByTestId('section-badge-dot')).not.toBeInTheDocument();
    });

    it('ignores wrestler-only badges for a signed-in non-wrestler', () => {
      mockUseAuth.mockReturnValue({ isAuthenticated: true, isWrestler: false, isAdminOrModerator: false, isSuperAdmin: false });
      badgeState.badges = { shop: { count: 2 }, unusedInventory: 1 };
      renderTabBar();
      expect(screen.queryByTestId('section-badge-dot')).not.toBeInTheDocument();
    });

    it('lights Home for unread patch notes', () => {
      badgeState.patchNotes = 1;
      renderTabBar();
      expect(dotted()).toEqual(['nav.sections.home']);
    });

    it('lights Me for the shop and unused items', () => {
      badgeState.badges = { unusedInventory: 2 };
      renderTabBar();
      expect(dotted()).toEqual(['nav.sections.me']);
    });

    it('rolls staff requests into Me for staff only', () => {
      badgeState.badges = { staff: { factions: 1, tagTeams: 0 } };
      renderTabBar();
      expect(screen.queryByTestId('section-badge-dot')).not.toBeInTheDocument();
      cleanup();

      mockUseAuth.mockReturnValue({ isAuthenticated: true, isWrestler: false, isAdminOrModerator: true, isSuperAdmin: false });
      renderTabBar();
      expect(dotted()).toEqual(['nav.sections.me']);
    });

    it('reads the section label and "new items" in German', async () => {
      const instance = i18next.createInstance();
      await instance.init({ lng: 'de', resources: { de: { translation: de } }, interpolation: { escapeValue: false } });
      const germanT: TFunction = instance.t;
      translator.t = (key, options) => germanT(key, options);
      badgeState.badges = { awards: { count: 2 } };
      renderTabBar();
      expect(screen.getByRole('link', { name: 'Ranglisten, neue Einträge' })).toHaveAttribute('href', '/standings');
      expect(screen.getByRole('link', { name: 'Start' })).toBeInTheDocument();
      expect(germanT('nav.badges.awards', { count: 1 })).toBe('Jetzt vorn bei 1 Auszeichnung');
      expect(germanT('nav.badges.contenders', { count: 2 })).toBe('Herausforderer-Rang bei 2 Titeln geändert');
      expect(germanT('nav.badges.unusedInventory', { count: 3 })).toBe('3 unbenutzte Artikel');
    });
  });
});
