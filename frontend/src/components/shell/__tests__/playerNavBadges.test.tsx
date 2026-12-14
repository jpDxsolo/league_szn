import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

/*
 * BDG-07: Standings, Contenders, Awards and Shop badges come from the shared
 * store and clear when the player opens the page.
 */

const { auth, api, pageApi } = vi.hoisted(() => ({
  auth: {
    current: {
      isAuthenticated: true,
      isLoading: false,
      isWrestler: true,
      isAdminOrModerator: false,
      isSuperAdmin: false,
      email: 'p@example.com' as string | null,
      profile: null as unknown,
    },
  },
  api: { get: vi.fn(), markSeen: vi.fn(), markPatchNotesSeen: vi.fn() },
  pageApi: {
    getStandings: vi.fn(),
    getSeasons: vi.fn(),
    getDivisions: vi.fn(),
    getConsiderations: vi.fn(),
  },
}));

vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('../../../contexts/SiteConfigContext', () => ({
  useSiteConfig: () => ({
    features: { contenders: true, statistics: true, economy: true, stables: true, promos: true, rivalries: true, challenges: true },
    tickerSettings: { publicRelegationWatch: false },
  }),
}));
vi.mock('../../../services/api/navBadges.api', () => ({ navBadgesApi: api }));
vi.mock('../../../services/api', () => ({
  standingsApi: { get: pageApi.getStandings },
  seasonsApi: { getAll: pageApi.getSeasons },
  divisionsApi: { getAll: pageApi.getDivisions },
  progressionApi: { getConsiderations: pageApi.getConsiderations },
}));
vi.mock('../../../utils/logger', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) => (options?.count === undefined ? key : `${key}:${options.count}`),
    i18n: { language: 'en' },
  }),
}));

import ShellSidebar from '../ShellSidebar';
import Standings from '../../Standings';
import { useMarkNavBadgeSeen } from '../../../hooks/useMarkNavBadgeSeen';
import { resetNavBadgesForTesting } from '../../../hooks/useNavBadges';
import { resetPatchNotesBadgeForTesting } from '../../../hooks/usePatchNotesBadge';
import { resetConsiderationsCache } from '../../../hooks/useConsiderations';

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function badgeIn(linkName: string): HTMLElement | null {
  const link = screen.getByRole('link', { name: new RegExp(`^${linkName}`) });
  return within(link).queryByTestId('nav-count-badge');
}

function ShopPage() {
  useMarkNavBadgeSeen('shop');
  return null;
}

beforeEach(() => {
  resetNavBadgesForTesting();
  resetPatchNotesBadgeForTesting();
  resetConsiderationsCache();
  localStorage.clear();
  auth.current = {
    isAuthenticated: true,
    isLoading: false,
    isWrestler: true,
    isAdminOrModerator: false,
    isSuperAdmin: false,
    email: 'p@example.com',
    profile: null,
  };
  api.get.mockReset();
  api.markSeen.mockReset();
  api.get.mockResolvedValue({ standings: { movement: 2 }, contenders: { count: 1 }, awards: { count: 3 }, shop: { count: 4 } });
  api.markSeen.mockImplementation(async (key: string) => ({
    standings: { movement: key === 'standings' ? 0 : 2 },
    contenders: { count: 1 },
    awards: { count: 3 },
    shop: { count: key === 'shop' ? 0 : 4 },
  }));
  pageApi.getStandings.mockResolvedValue({ players: [], sortedByWins: true });
  pageApi.getSeasons.mockResolvedValue([]);
  pageApi.getDivisions.mockResolvedValue([]);
  pageApi.getConsiderations.mockResolvedValue([]);
  global.fetch = vi.fn(async () => new Response(JSON.stringify({ releases: [] }), { status: 200 })) as typeof fetch;
});

describe('player menu badges', () => {
  it('shows each badge from the store on its tab', async () => {
    render(<MemoryRouter initialEntries={['/']}><ShellSidebar /></MemoryRouter>);
    await flush();
    expect(badgeIn('nav.standings')).toHaveTextContent('▲2');
    expect(badgeIn('nav.contenders')).toHaveTextContent('1');
    expect(badgeIn('nav.tabs.awards')).toHaveTextContent('3');
    expect(badgeIn('nav.shop')).toHaveTextContent('4');
    expect(screen.getByText('nav.badges.standingsUp:2')).toBeInTheDocument();
  });

  it('opening Standings marks it seen once and the badge disappears', async () => {
    const view = render(
      <MemoryRouter initialEntries={['/standings']}>
        <ShellSidebar />
        <Standings />
      </MemoryRouter>,
    );
    await flush();
    expect(api.markSeen).toHaveBeenCalledTimes(1);
    expect(api.markSeen).toHaveBeenCalledWith('standings');
    expect(badgeIn('nav.standings')).toBeNull();
    expect(badgeIn('nav.shop')).toHaveTextContent('4');

    view.rerender(
      <MemoryRouter initialEntries={['/standings']}>
        <ShellSidebar />
        <Standings />
      </MemoryRouter>,
    );
    await flush();
    expect(api.markSeen).toHaveBeenCalledTimes(1);
  });

  it('clears once the store loads after the page has mounted', async () => {
    let resolveGet: (value: unknown) => void = () => undefined;
    api.get.mockImplementation(() => new Promise((resolve) => (resolveGet = resolve)));
    render(<MemoryRouter><ShopPage /></MemoryRouter>);
    await flush();
    expect(api.markSeen).not.toHaveBeenCalled();
    await act(async () => {
      resolveGet({ shop: { count: 2 } });
    });
    await flush();
    expect(api.markSeen).toHaveBeenCalledTimes(1);
    expect(api.markSeen).toHaveBeenCalledWith('shop');
  });

  it('does not call the API when the badge is already 0', async () => {
    api.get.mockResolvedValue({ standings: { movement: 0 }, shop: { count: 0 } });
    render(<MemoryRouter initialEntries={['/standings']}><Standings /></MemoryRouter>);
    await flush();
    expect(api.markSeen).not.toHaveBeenCalled();
  });

  it('never marks anything seen for a guest', async () => {
    auth.current = { ...auth.current, isAuthenticated: false, isWrestler: false, email: null };
    render(<MemoryRouter initialEntries={['/standings']}><Standings /></MemoryRouter>);
    await flush();
    expect(api.get).not.toHaveBeenCalled();
    expect(api.markSeen).not.toHaveBeenCalled();
  });
});
