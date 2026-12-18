import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const { mockGet, mockEconomyApi, mockSeasonsApi, mockOffer } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockOffer: vi.fn(),
  mockEconomyApi: { getConfig: vi.fn(), getCatalog: vi.fn() },
  mockSeasonsApi: { getAll: vi.fn() },
}));

vi.mock('../../../../services/api/gmDashboard.api', () => ({ gmDashboardApi: { get: mockGet } }));
vi.mock('../../../../services/api/economy.api', async () => {
  const actual = await vi.importActual<typeof import('../../../../services/api/economy.api')>('../../../../services/api/economy.api');
  return { ...actual, economyApi: mockEconomyApi };
});
vi.mock('../../../../services/api/contracts.api', async () => {
  const actual = await vi.importActual<typeof import('../../../../services/api/contracts.api')>('../../../../services/api/contracts.api');
  return { ...actual, contractsApi: { offer: mockOffer } };
});
vi.mock('../../../../services/api/seasons.api', () => ({ seasonsApi: mockSeasonsApi }));
vi.mock('react-i18next', async () => (await import('../../__tests__/i18nMock')).i18nMock);

import GmDashboard from '../GmDashboard';
import { emptyDashboard, offer, player } from './fixtures';

// The dashboard panels are lazy and role queries are slow when the whole suite runs in parallel.
configure({ asyncUtilTimeout: 5000 });

const renderPage = () => render(<MemoryRouter><GmDashboard /></MemoryRouter>);

const subsection = async (titleKey: string) => {
  const heading = await screen.findByRole('heading', { name: new RegExp(titleKey) });
  return heading.closest('section') as HTMLElement;
};

beforeEach(() => {
  vi.clearAllMocks();
  mockEconomyApi.getCatalog.mockResolvedValue({ currencySymbol: '$' });
  mockEconomyApi.getConfig.mockResolvedValue({
    settings: {
      currencySymbol: '$',
      offerExpiryDays: 3,
      maxCounterRounds: 3,
      contractDefaults: {
        tryout: { matches: 3, perMatchPay: 10, weeklySalary: 0, winBonus: 5 },
        matches: { matchesTotal: 10, perMatchPay: 20, weeklySalary: 0, winBonus: 10 },
        season: { perMatchPay: 30, weeklySalary: 50, winBonus: 15 },
      },
    },
  });
  mockSeasonsApi.getAll.mockResolvedValue([{ seasonId: 's1', name: 'Season 1', status: 'active' }]);
});

describe('GM Dashboard contracts panel', () => {
  it('shows a counter with the ask against the GM\'s last offer', async () => {
    mockGet.mockResolvedValue(emptyDashboard({
      contracts: {
        waitingOnGm: [offer({
          round: 2,
          perMatchPay: 150,
          previousOffer: { contractId: 'c-0', type: 'season', perMatchPay: 100, weeklySalary: 50, winBonus: 25 },
        })],
        waitingOnPlayer: [],
        expiringSoon: [],
        recentlyEnded: [],
      },
    }));
    renderPage();
    const section = await subsection('admin.gmDashboard.contracts.waitingOnGm');
    const row = within(section).getByRole('link', { name: /The Rock/ }).closest('li') as HTMLElement;
    expect(within(row).getByRole('link', { name: /The Rock/ })).toHaveAttribute('href', '/player/p1');
    expect(row).toHaveTextContent('admin.gmDashboard.contracts.round');
    const pay = within(row).getByText('contracts.offer.perMatchPay').closest('div') as HTMLElement;
    expect(pay).toHaveTextContent('$150');
    expect(pay).toHaveTextContent('admin.gmDashboard.contracts.youOffered');
    expect(pay).toHaveClass('gmd-terms__item--changed');
    const salary = within(row).getByText('contracts.offer.weeklySalary').closest('div') as HTMLElement;
    expect(salary).not.toHaveClass('gmd-terms__item--changed');
    expect(within(section).getByRole('link', { name: 'admin.gmDashboard.contracts.answer' }))
      .toHaveAttribute('href', '/admin/contracts?view=waiting');
  });

  it('highlights an offer to a player that expires within a day', async () => {
    mockGet.mockResolvedValue(emptyDashboard({
      contracts: {
        waitingOnGm: [],
        waitingOnPlayer: [
          offer({ contractId: 'c-soon', expiresSoon: true, offerExpiresAt: '2026-12-18T20:00:00.000Z' }),
          offer({ contractId: 'c-later', player: player('p2', 'Steve', 'Stone Cold'), offerExpiresAt: '2026-12-22T12:00:00.000Z' }),
        ],
        expiringSoon: [],
        recentlyEnded: [],
      },
    }));
    renderPage();
    const section = await subsection('admin.gmDashboard.contracts.waitingOnPlayer');
    const soon = within(section).getByRole('link', { name: /The Rock/ }).closest('li') as HTMLElement;
    const later = within(section).getByRole('link', { name: /Stone Cold/ }).closest('li') as HTMLElement;
    expect(soon).toHaveClass('gmd-row--urgent');
    expect(soon).toHaveTextContent('admin.gmDashboard.contracts.expiresSoon');
    expect(later).not.toHaveClass('gmd-row--urgent');
  });

  it('opens the offer composer for the player on Re-sign and refreshes after the offer', async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue(emptyDashboard({
      contracts: {
        waitingOnGm: [],
        waitingOnPlayer: [],
        expiringSoon: [{ contractId: 'c-5', player: player('p5', 'Cody', 'Cody Rhodes'), type: 'matches', matchesLeft: 1, matchesTotal: 10 }],
        recentlyEnded: [],
      },
    }));
    renderPage();
    const section = await subsection('admin.gmDashboard.contracts.expiringSoon');
    expect(section).toHaveTextContent('admin.gmDashboard.contracts.matchesLeft');
    await user.click(within(section).getByRole('button', { name: 'admin.gmDashboard.contracts.reSign' }));
    const dialog = await screen.findByRole('dialog', { name: 'Offer a contract to Cody Rhodes' });
    expect(within(dialog).queryByText('Pick a player')).not.toBeInTheDocument();
    mockOffer.mockResolvedValue({ contractId: 'c-new' });
    await user.click(await within(dialog).findByRole('button', { name: 'Send offer' }));
    expect(mockOffer).toHaveBeenCalledWith(expect.objectContaining({ playerId: 'p5' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('shows the section error inside the contracts panel only', async () => {
    mockGet.mockResolvedValue(emptyDashboard({ contracts: { error: true } }));
    renderPage();
    const panel = await subsection('admin.gmDashboard.contracts.title');
    expect(within(panel).getByRole('alert')).toHaveTextContent('admin.gmDashboard.panel.sectionError');
  });
});

describe('GM Dashboard free agents panel', () => {
  it('tags a player who only checked in and one who cannot be booked', async () => {
    mockGet.mockResolvedValue(emptyDashboard({
      freeAgents: {
        seasonId: 's1',
        players: [
          { player: player('p7', 'Finn', 'Finn Balor'), reasons: ['checkedIn'], unavailableReason: null },
          {
            player: player('p8', 'Seth', 'Seth Rollins'),
            reasons: ['played', 'checkedIn'],
            lastMatchDate: '2026-12-10',
            seasonRecord: { wins: 4, losses: 2, draws: 1 },
            unavailableReason: 'injured',
          },
        ],
      },
    }));
    renderPage();
    const panel = await subsection('admin.gmDashboard.freeAgents.title');
    const finn = within(panel).getByRole('link', { name: /Finn Balor/ }).closest('li') as HTMLElement;
    const seth = within(panel).getByRole('link', { name: /Seth Rollins/ }).closest('li') as HTMLElement;
    expect(finn).toHaveTextContent('admin.gmDashboard.freeAgents.checkedIn');
    expect(finn).toHaveTextContent('admin.gmDashboard.freeAgents.noMatches');
    expect(seth).not.toHaveTextContent('admin.gmDashboard.freeAgents.checkedIn');
    expect(seth).toHaveTextContent('4-2-1');
    expect(seth).toHaveTextContent('admin.gmDashboard.freeAgents.injured');
    expect(within(panel).getByRole('link', { name: 'admin.gmDashboard.panel.viewAll' }))
      .toHaveAttribute('href', '/admin/contracts?view=freeAgents');
  });

  it('opens the offer composer from a free agent', async () => {
    const user = userEvent.setup();
    mockGet.mockResolvedValue(emptyDashboard({
      freeAgents: { seasonId: 's1', players: [{ player: player('p7', 'Finn', 'Finn Balor'), reasons: ['played'], unavailableReason: null }] },
    }));
    renderPage();
    const panel = await subsection('admin.gmDashboard.freeAgents.title');
    await user.click(within(panel).getByRole('button', { name: 'admin.gmDashboard.freeAgents.offer' }));
    expect(await screen.findByRole('dialog', { name: 'Offer a contract to Finn Balor' })).toBeInTheDocument();
  });
});
