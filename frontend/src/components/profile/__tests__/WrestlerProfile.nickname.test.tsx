import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Player } from '../../../types';

const { mockGetMyProfile } = vi.hoisted(() => ({ mockGetMyProfile: vi.fn() }));

vi.mock('../../../services/api', () => ({
  profileApi: { getMyProfile: mockGetMyProfile, updateMyProfile: vi.fn() },
  isApiError: () => false,
  overallsApi: { getMyOverall: vi.fn().mockResolvedValue(null) },
  transfersApi: { getMyRequests: vi.fn().mockResolvedValue([]), create: vi.fn() },
  divisionsApi: { getAll: vi.fn().mockResolvedValue([]) },
  storylineRequestsApi: { getMine: vi.fn().mockResolvedValue([]), create: vi.fn() },
  playersApi: { getAll: vi.fn().mockResolvedValue([]) },
}));

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isWrestler: true, playerId: 'p1', refreshProfile: vi.fn() }),
}));

vi.mock('../../../contexts/SiteConfigContext', () => ({
  useSiteConfig: () => ({ features: {}, tickerSettings: { publicRelegationWatch: false }, isLoading: false, refreshConfig: vi.fn() }),
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

vi.mock('../BuildCard', () => ({ default: () => null }));
vi.mock('../../statistics/EmbeddedPlayerStats', () => ({ default: () => null }));
vi.mock('../../progression/CallUpProgress', () => ({ default: () => null }));
vi.mock('../../progression/ConsiderationBanner', () => ({ default: () => null }));
vi.mock('../../progression/DivisionHistory', () => ({ default: () => null }));
vi.mock('../../progression/DivisionProgress', () => ({ default: () => null }));
vi.mock('../../progression/DivisionWatchBanners', () => ({ default: () => null }));
vi.mock('../ProfileRequests', () => ({ default: () => null }));

import WrestlerProfile from '../WrestlerProfile';

const player = {
  playerId: 'p1',
  name: 'Alice',
  currentWrestler: 'Cody Rhodes',
  currentWrestlerId: 'w1',
  wins: 0,
  losses: 0,
  draws: 0,
} as unknown as Player;

function heroOf(heading: HTMLElement): HTMLElement {
  return heading.closest('header') as HTMLElement;
}

describe('WrestlerProfile header names (NICK-05c)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the nickname in front of the wrestler, styled, under the player name', async () => {
    mockGetMyProfile.mockResolvedValue({ ...player, nickname: 'The American Nightmare' });
    render(<MemoryRouter><WrestlerProfile /></MemoryRouter>);

    const heading = await screen.findByRole('heading', { level: 1, name: 'Alice' });
    const line = heroOf(heading).querySelector('.profile-hero__wrestler');
    expect(line).toHaveTextContent('publicProfile.playingAs "The American Nightmare" Cody Rhodes');
    expect(screen.getByText('"The American Nightmare"')).toHaveClass('wrestler-nickname');
  });

  it('shows only the player name, with no stray nickname, when there is no wrestler', async () => {
    mockGetMyProfile.mockResolvedValue({
      ...player, currentWrestler: 'Needs Wrestler', currentWrestlerId: undefined, nickname: 'The American Nightmare',
    });
    render(<MemoryRouter><WrestlerProfile /></MemoryRouter>);

    const heading = await screen.findByRole('heading', { level: 1, name: 'Alice' });
    const hero = heroOf(heading);
    expect(hero.querySelector('.profile-hero__wrestler')).toBeNull();
    expect(hero).not.toHaveTextContent(/The American Nightmare|Needs Wrestler/);
  });
});
