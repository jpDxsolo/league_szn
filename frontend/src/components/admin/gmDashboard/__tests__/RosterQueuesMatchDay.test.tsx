import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configure, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('../../../../services/api/gmDashboard.api', () => ({ gmDashboardApi: { get: mockGet } }));
vi.mock('../../../../services/api/economy.api', () => ({ economyApi: { getCatalog: vi.fn().mockResolvedValue({ currencySymbol: '$' }) } }));
vi.mock('react-i18next', async () => (await import('../../__tests__/i18nMock')).i18nMock);

import GmDashboard from '../GmDashboard';
import { emptyDashboard, player } from './fixtures';

// The dashboard panels are lazy and role queries are slow when the whole suite runs in parallel.
configure({ asyncUtilTimeout: 5000 });

const renderPage = () => render(<MemoryRouter><GmDashboard /></MemoryRouter>);

const sectionTitled = async (titleKey: string) => {
  const heading = await screen.findByRole('heading', { name: new RegExp(titleKey) });
  return heading.closest('section') as HTMLElement;
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GM Dashboard unavailable panel', () => {
  it('flags an injury past its return date and links to the Injury Report', async () => {
    mockGet.mockResolvedValue(emptyDashboard({
      unavailable: {
        injured: [
          {
            player: player('p1', 'Rock', 'The Rock'), injuryId: 'i1', severity: 'major', source: 'match',
            startedAt: '2026-11-01T00:00:00.000Z', returnsAt: '2026-12-15T00:00:00.000Z', pastReturnDate: true,
          },
          {
            player: player('p2', 'Steve', 'Stone Cold'), injuryId: 'i2', severity: 'minor', source: 'storyline',
            startedAt: '2026-12-10T00:00:00.000Z', returnsAt: '2026-12-24T00:00:00.000Z', pastReturnDate: false,
          },
        ],
        suspended: [{
          player: player('p3', 'Shawn'), status: 'signup-blocked', activeStrikeCount: 3,
          cooldownEndsAt: null, signupBlockedUntil: '2026-12-30T00:00:00.000Z', deactivatedAt: null,
        }],
      },
    }));
    renderPage();
    const injured = await sectionTitled('admin.gmDashboard.unavailable.injured');
    const rock = within(injured).getByRole('link', { name: /The Rock/ }).closest('li') as HTMLElement;
    const steve = within(injured).getByRole('link', { name: /Stone Cold/ }).closest('li') as HTMLElement;
    expect(rock).toHaveTextContent('admin.gmDashboard.unavailable.pastReturn');
    expect(rock).toHaveClass('gmd-row--urgent');
    expect(steve).not.toHaveTextContent('admin.gmDashboard.unavailable.pastReturn');
    expect(within(injured).getByRole('link', { name: 'admin.panel.tabs.injuryReport' })).toHaveAttribute('href', '/admin/injury-report');

    const suspended = await sectionTitled('admin.gmDashboard.unavailable.suspended');
    expect(suspended).toHaveTextContent('discipline.status.signupBlocked');
    expect(suspended).toHaveTextContent('admin.gmDashboard.unavailable.strikes');
    expect(within(suspended).getByRole('link', { name: 'admin.panel.tabs.managePlayers' })).toHaveAttribute('href', '/admin/players');
  });

  it('leaves out the injured list while injuries are off', async () => {
    mockGet.mockResolvedValue(emptyDashboard({
      unavailable: {
        suspended: [{
          player: player('p3', 'Shawn'), status: 'cooldown', activeStrikeCount: 2,
          cooldownEndsAt: '2026-12-30T00:00:00.000Z', signupBlockedUntil: null, deactivatedAt: null,
        }],
      },
    }));
    renderPage();
    await sectionTitled('admin.gmDashboard.unavailable.suspended');
    expect(screen.queryByRole('heading', { name: /admin.gmDashboard.unavailable.injured/ })).not.toBeInTheDocument();
  });
});

describe('GM Dashboard queues panel', () => {
  it('links each queue to its tab, mutes empty queues and shows a dash for a failed one', async () => {
    mockGet.mockResolvedValue(emptyDashboard({
      queues: [
        { key: 'factions', count: 2 },
        { key: 'tagTeams', count: 0 },
        { key: 'considerations', count: 1 },
        { key: 'videos', count: null, error: true },
      ],
    }));
    renderPage();
    const panel = await sectionTitled('admin.gmDashboard.queues.title');
    const factions = within(panel).getByRole('link', { name: /queues.labels.factions/ });
    expect(factions).toHaveAttribute('href', '/admin/factions');
    expect(factions).not.toHaveClass('gmd-queue--muted');
    const tagTeams = within(panel).getByRole('link', { name: /queues.labels.tagTeams/ });
    expect(tagTeams).toHaveAttribute('href', '/admin/tag-teams');
    expect(tagTeams).toHaveClass('gmd-queue--muted');
    expect(within(panel).getByRole('link', { name: /queues.labels.considerations/ })).toHaveAttribute('href', '/admin/progression');
    expect(within(panel).getByRole('link', { name: /queues.labels.videos/ })).toHaveTextContent('—');
  });
});

describe('GM Dashboard match day panel', () => {
  it('links an overdue event match to its event and a standalone one to Standalone Matches', async () => {
    mockGet.mockResolvedValue(emptyDashboard({
      matchDay: {
        overdue: [
          {
            matchId: 'm1', date: '2026-12-10', eventId: 'e1', eventName: 'Raw 12',
            participants: [{ playerId: 'p1', name: 'Rock' }, { playerId: 'p2', name: 'Steve' }],
          },
          { matchId: 'm2', date: '2026-12-11', participants: [{ playerId: 'p3', name: 'Shawn' }, { playerId: 'p4', name: 'Bret' }] },
        ],
        nextEvent: null,
      },
    }));
    renderPage();
    const overdue = await sectionTitled('admin.gmDashboard.matchDay.overdue');
    const eventRow = within(overdue).getByText('Rock vs Steve').closest('li') as HTMLElement;
    expect(eventRow).toHaveTextContent('Raw 12');
    expect(within(eventRow).getByRole('link', { name: 'admin.gmDashboard.matchDay.recordResult' })).toHaveAttribute('href', '/events/e1');
    const standaloneRow = within(overdue).getByText('Shawn vs Bret').closest('li') as HTMLElement;
    expect(within(standaloneRow).getByRole('link', { name: 'admin.gmDashboard.matchDay.recordResult' }))
      .toHaveAttribute('href', '/admin/standalone-matches');
  });

  it('says so when there is no upcoming event', async () => {
    mockGet.mockResolvedValue(emptyDashboard());
    renderPage();
    expect(await screen.findByText('admin.gmDashboard.matchDay.noEvent')).toBeInTheDocument();
  });

  it('shows the next event with its check-in counts and lock state', async () => {
    mockGet.mockResolvedValue(emptyDashboard({
      matchDay: {
        overdue: [],
        nextEvent: {
          eventId: 'e9', name: 'Smackdown 40', date: '2026-12-20', checkInsLocked: true,
          available: 8, tentative: 2, unavailable: 1, noResponse: 5,
        },
      },
    }));
    renderPage();
    expect(await screen.findByRole('link', { name: 'Smackdown 40' })).toHaveAttribute('href', '/events/e9');
    expect(screen.getByText('admin.gmDashboard.matchDay.locked')).toBeInTheDocument();
    expect(within(screen.getByTestId('gmd-checkins-available')).getByRole('definition')).toHaveTextContent('8');
    expect(within(screen.getByTestId('gmd-checkins-noResponse')).getByRole('definition')).toHaveTextContent('5');
  });
});
