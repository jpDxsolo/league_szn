import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router-dom';

// --- Hoisted mocks ---
const { mockGetAllPlayers, mockCreateTournament } = vi.hoisted(() => ({
  mockGetAllPlayers: vi.fn(),
  mockCreateTournament: vi.fn(),
}));

vi.mock('../../../services/api', () => ({
  playersApi: {
    getAllIncludingHidden: mockGetAllPlayers,
    getBookingSummary: vi.fn().mockResolvedValue({}),
  },
  tournamentsApi: {
    create: mockCreateTournament,
  },
}));

vi.mock('../../../contexts/SiteConfigContext', () => ({
  useSiteConfig: () => ({ features: { injuries: false } }),
}));

// Suppress CSS import
vi.mock('react-i18next', async () => (await import('./i18nMock')).i18nMock);

import CreateTournament from '../CreateTournament';

// --- Test data ---
const mockPlayers = [
  { playerId: 'p1', name: 'John Cena', currentWrestler: 'The Doctor of Thuganomics', wins: 10, losses: 2, draws: 1, createdAt: '2024-01-01', updatedAt: '2024-01-01' },
  { playerId: 'p2', name: 'The Rock', currentWrestler: 'The Great One', wins: 8, losses: 3, draws: 0, createdAt: '2024-01-01', updatedAt: '2024-01-01' },
  { playerId: 'p3', name: 'Undertaker', currentWrestler: 'The Deadman', wins: 15, losses: 5, draws: 2, createdAt: '2024-01-01', updatedAt: '2024-01-01' },
  { playerId: 'p4', name: 'Triple H', currentWrestler: 'The Game', wins: 12, losses: 4, draws: 1, createdAt: '2024-01-01', updatedAt: '2024-01-01' },
  { playerId: 'p5', name: 'Stone Cold', currentWrestler: 'The Rattlesnake', wins: 20, losses: 5, draws: 0, createdAt: '2024-01-01', updatedAt: '2024-01-01' },
];

/** Opens the participants picker and ticks each named player. */
async function pickParticipants(...names: string[]) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Add participants…|selected/ }));
  for (const name of names) {
    await user.click(screen.getByRole('option', { name: new RegExp(name) }));
  }
}

function renderCreateTournament() {
  return render(
    <BrowserRouter>
      <CreateTournament />
    </BrowserRouter>
  );
}

describe('CreateTournament', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders form with type selection and participant list', async () => {
    mockGetAllPlayers.mockResolvedValue(mockPlayers);

    renderCreateTournament();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Create Tournament' })).toBeInTheDocument();
    });

    // Form fields
    expect(screen.getByLabelText('Tournament Name')).toBeInTheDocument();
    expect(screen.getByLabelText('Tournament Type')).toBeInTheDocument();

    // Type options
    const typeSelect = screen.getByLabelText('Tournament Type') as HTMLSelectElement;
    expect(typeSelect.value).toBe('single-elimination');
    expect(screen.getByText('Single Elimination')).toBeInTheDocument();
    expect(screen.getByText('Round Robin (G1 Climax Style)')).toBeInTheDocument();

    // Help text for single elimination
    expect(screen.getByText(/Bracket-style tournament/)).toBeInTheDocument();

    // Participants header with count
    expect(screen.getByText('Participants (Selected: 0)')).toBeInTheDocument();

    // Every player with a wrestler is offered in the participants picker
    await pickParticipants();
    for (const player of mockPlayers) {
      expect(screen.getByRole('option', { name: new RegExp(player.name) })).toBeInTheDocument();
    }

    // Submit button
    expect(screen.getByRole('button', { name: 'Create Tournament' })).toBeInTheDocument();
  });

  it('picks participants with the booking picker and leaves out players with no wrestler', async () => {
    mockGetAllPlayers.mockResolvedValue([
      ...mockPlayers,
      {
        playerId: 'hidden-1', name: 'Newbie', currentWrestler: 'Needs Wrestler',
        wins: 0, losses: 0, draws: 0, createdAt: '2024-01-01', updatedAt: '2024-01-01',
      },
    ]);
    render(<CreateTournament />);
    await screen.findByRole('heading', { name: 'Create Tournament' });

    await pickParticipants(mockPlayers[0]!.name);

    expect(screen.queryByRole('option', { name: /Newbie/ })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: new RegExp(mockPlayers[0]!.name) })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Participants (Selected: 1)')).toBeInTheDocument();
  });

  it('removes a participant from the selected list', async () => {
    mockGetAllPlayers.mockResolvedValue(mockPlayers);
    render(<CreateTournament />);
    await screen.findByRole('heading', { name: 'Create Tournament' });

    await pickParticipants('John Cena', 'The Rock');
    fireEvent.click(screen.getByRole('button', { name: 'Remove John Cena' }));

    expect(screen.getByText('Participants (Selected: 1)')).toBeInTheDocument();
  });

  it('validates minimum number of participants for single elimination', async () => {
    mockGetAllPlayers.mockResolvedValue(mockPlayers);

    renderCreateTournament();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Create Tournament' })).toBeInTheDocument();
    });

    // Fill name
    fireEvent.change(screen.getByLabelText('Tournament Name'), {
      target: { value: 'King of the Ring' },
    });

    // Select only 2 participants (single-elimination requires 4)
    await pickParticipants('John Cena', 'The Rock');

    expect(screen.getByText('Participants (Selected: 2)')).toBeInTheDocument();
    expect(screen.queryByText('Seed / Matchup Order')).not.toBeInTheDocument();

    // Submit
    fireEvent.click(screen.getByRole('button', { name: 'Create Tournament' }));

    await waitFor(() => {
      expect(screen.getByText('Single elimination tournaments require at least 4 participants')).toBeInTheDocument();
    });

    expect(mockCreateTournament).not.toHaveBeenCalled();
  });

  it('submits tournament creation with valid data', async () => {
    mockGetAllPlayers.mockResolvedValue(mockPlayers);
    mockCreateTournament.mockResolvedValue({
      tournamentId: 't1',
      name: 'King of the Ring',
      type: 'single-elimination',
      status: 'upcoming',
      participants: ['p1', 'p2', 'p3', 'p4'],
      createdAt: '2024-01-01',
    });

    renderCreateTournament();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Create Tournament' })).toBeInTheDocument();
    });

    // Fill name
    fireEvent.change(screen.getByLabelText('Tournament Name'), {
      target: { value: 'King of the Ring' },
    });

    // Select 4 participants for single elimination
    await pickParticipants('John Cena', 'The Rock', 'Undertaker', 'Triple H');

    expect(screen.getByText('Participants (Selected: 4)')).toBeInTheDocument();
    expect(screen.getByText('Seed / Matchup Order')).toBeInTheDocument();

    // Reorder seeds: move The Rock down so first matchup is John Cena vs Undertaker
    fireEvent.click(screen.getByLabelText('Move The Rock down'));

    // Submit
    fireEvent.click(screen.getByRole('button', { name: 'Create Tournament' }));

    await waitFor(() => {
      expect(mockCreateTournament).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'King of the Ring',
          type: 'single-elimination',
          participants: ['p1', 'p3', 'p2', 'p4'],
          status: 'upcoming',
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByText('Tournament created successfully!')).toBeInTheDocument();
    });
  });

  it('validates power-of-two participant count for single elimination', async () => {
    mockGetAllPlayers.mockResolvedValue(mockPlayers);

    renderCreateTournament();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Create Tournament' })).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Tournament Name'), {
      target: { value: 'King of Chaos' },
    });

    // Pick 5 participants: valid minimum but invalid for power-of-two rule
    await pickParticipants('John Cena', 'The Rock', 'Undertaker', 'Triple H', 'Stone Cold');

    expect(screen.queryByText('Seed / Matchup Order')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Create Tournament' }));

    await waitFor(() => {
      expect(
        screen.getByText('Single elimination tournaments require a power-of-two participant count (4, 8, 16, ...)')
      ).toBeInTheDocument();
    });

    expect(mockCreateTournament).not.toHaveBeenCalled();
  });
});
