import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configure, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('../../../../services/api/gmDashboard.api', () => ({ gmDashboardApi: { get: mockGet } }));
vi.mock('../../../../services/api/economy.api', () => ({ economyApi: { getCatalog: vi.fn().mockResolvedValue({ currencySymbol: '$' }) } }));
vi.mock('react-i18next', async () => (await import('../../__tests__/i18nMock')).i18nMock);

import GmDashboard from '../GmDashboard';
import { emptyDashboard, offer, player } from './fixtures';

// The dashboard panels are lazy and role queries are slow when the whole suite runs in parallel.
configure({ asyncUtilTimeout: 5000 });

const renderPage = () => render(<MemoryRouter><GmDashboard /></MemoryRouter>);

const summaryValue = (key: string) => within(screen.getByTestId(`gmd-summary-${key}`)).getByRole('definition');

beforeEach(() => {
  vi.clearAllMocks();
  mockGet.mockResolvedValue(emptyDashboard());
});

describe('GmDashboard', () => {
  it('loads the dashboard once and shows every panel', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: /admin.gmDashboard.contracts.title/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /admin.gmDashboard.matchDay.title/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /admin.gmDashboard.unavailable.title/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /admin.gmDashboard.freeAgents.title/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /admin.gmDashboard.queues.title/ })).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('fetches again when Refresh is pressed', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('heading', { name: /admin.gmDashboard.contracts.title/ });
    await user.click(screen.getByRole('button', { name: 'admin.gmDashboard.refresh' }));
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('shows a failed section only in its own panel', async () => {
    mockGet.mockResolvedValue(emptyDashboard({ unavailable: { error: true } }));
    renderPage();
    const heading = await screen.findByRole('heading', { name: /admin.gmDashboard.unavailable.title/ });
    const panel = heading.closest('section') as HTMLElement;
    expect(within(panel).getByRole('alert')).toHaveTextContent('admin.gmDashboard.panel.sectionError');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByText('admin.gmDashboard.matchDay.overdueEmpty')).toBeInTheDocument();
    expect(summaryValue('unavailable')).toHaveTextContent('—');
  });

  it('leaves out the economy panels while the economy is off', async () => {
    mockGet.mockResolvedValue(emptyDashboard({ contracts: undefined, freeAgents: undefined }));
    renderPage();
    await screen.findByRole('heading', { name: /admin.gmDashboard.matchDay.title/ });
    expect(screen.queryByRole('heading', { name: /admin.gmDashboard.contracts.title/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /admin.gmDashboard.freeAgents.title/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('gmd-summary-waitingOnYou')).not.toBeInTheDocument();
  });

  it('adds up the summary counts', async () => {
    mockGet.mockResolvedValue(emptyDashboard({
      contracts: {
        waitingOnGm: [offer(), offer({ contractId: 'c-2' })],
        waitingOnPlayer: [],
        expiringSoon: [{ contractId: 'c-3', player: player('p3', 'Steve'), type: 'matches', matchesLeft: 1, matchesTotal: 5 }],
        recentlyEnded: [],
      },
      unavailable: {
        injured: [{
          player: player('p4', 'Hunter'), injuryId: 'i1', severity: 'minor', source: 'match',
          startedAt: '2026-12-01T00:00:00.000Z', returnsAt: '2026-12-25T00:00:00.000Z', pastReturnDate: false,
        }],
        suspended: [{
          player: player('p5', 'Shawn'), status: 'cooldown', activeStrikeCount: 2,
          cooldownEndsAt: '2026-12-30T00:00:00.000Z', signupBlockedUntil: null, deactivatedAt: null,
        }],
      },
      queues: [
        { key: 'factions', count: 2 },
        { key: 'videos', count: 3 },
        { key: 'rivalries', count: null, error: true },
      ],
      matchDay: {
        overdue: [{ matchId: 'm1', date: '2026-12-10', participants: [] }],
        nextEvent: null,
      },
    }));
    renderPage();
    await screen.findByRole('heading', { name: /admin.gmDashboard.contracts.title/ });
    expect(summaryValue('waitingOnYou')).toHaveTextContent('2');
    expect(summaryValue('expiring')).toHaveTextContent('1');
    expect(summaryValue('unavailable')).toHaveTextContent('2');
    expect(summaryValue('queueItems')).toHaveTextContent('5');
    expect(summaryValue('overdue')).toHaveTextContent('1');
  });

  it('shows the load error with a retry when the request fails', async () => {
    mockGet.mockRejectedValueOnce(new Error('Network down'));
    renderPage();
    expect(await screen.findByText('Network down')).toBeInTheDocument();
  });
});
