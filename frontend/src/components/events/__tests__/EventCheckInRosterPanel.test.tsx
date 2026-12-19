import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EventCheckInRoster } from '../../../types/event';

// --- Hoisted mocks ---
const { mockGetCheckIns, mockGetDivisions } = vi.hoisted(() => ({
  mockGetCheckIns: vi.fn(),
  mockGetDivisions: vi.fn(),
}));

vi.mock('../../../services/api/events.api', () => ({
  eventsApi: {
    getCheckIns: mockGetCheckIns,
  },
}));

vi.mock('../../../services/api/divisions.api', () => ({
  divisionsApi: {
    getAll: mockGetDivisions,
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string; count?: number }) =>
      (options?.defaultValue ?? key).replace(
        '{{count}}',
        String(options?.count ?? '')
      ),
  }),
}));

vi.mock('../EventCheckInRosterPanel.css', () => ({}));

import EventCheckInRosterPanel from '../EventCheckInRosterPanel';

const sampleRoster: EventCheckInRoster = {
  available: [
    {
      playerId: 'p1',
      name: 'Alice',
      currentWrestler: 'Alpha',
      imageUrl: 'https://example.com/a.png',
    },
    {
      playerId: 'p2',
      name: 'Bob',
      currentWrestler: 'Bravo',
    },
  ],
  tentative: [
    {
      playerId: 'p3',
      name: 'Carol',
      currentWrestler: 'Charlie',
    },
  ],
  unavailable: [
    {
      playerId: 'p4',
      name: 'Dave',
      currentWrestler: 'Delta',
    },
  ],
  noResponse: [
    {
      playerId: 'p5',
      name: 'Eve',
      currentWrestler: 'Echo',
    },
  ],
};

describe('EventCheckInRosterPanel', () => {
  beforeEach(() => {
    mockGetCheckIns.mockReset();
    mockGetCheckIns.mockResolvedValue(sampleRoster);
    mockGetDivisions.mockReset();
    mockGetDivisions.mockResolvedValue([]);
  });

  it('calls getCheckIns on mount with the correct eventId', async () => {
    render(<EventCheckInRosterPanel eventId="evt-123" />);
    await waitFor(() => {
      expect(mockGetCheckIns).toHaveBeenCalledWith('evt-123');
    });
  });

  it('renders the response buckets and only a count for no response', async () => {
    render(<EventCheckInRosterPanel eventId="evt-123" />);
    await waitFor(() => {
      expect(screen.getByText(/Available \(2\)/)).toBeInTheDocument();
    });
    expect(screen.getByText(/Tentative \(1\)/)).toBeInTheDocument();
    expect(screen.getByText(/Unavailable \(1\)/)).toBeInTheDocument();
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.getByText('Carol')).toBeInTheDocument();
    expect(screen.getByText('Dave')).toBeInTheDocument();
    // Players who haven't answered get no column and no chips, just a header count.
    expect(screen.queryByText(/No Response \(1\)/)).not.toBeInTheDocument();
    expect(screen.queryByText('Eve')).not.toBeInTheDocument();
    expect(screen.getByText('1 no response')).toBeInTheDocument();
  });

  it('hides the no response count when everyone has answered', async () => {
    mockGetCheckIns.mockResolvedValue({ ...sampleRoster, noResponse: [] });
    render(<EventCheckInRosterPanel eventId="evt-123" />);
    await waitFor(() => {
      expect(screen.getByText('Alice')).toBeInTheDocument();
    });
    expect(screen.queryByText(/no response/)).not.toBeInTheDocument();
  });

  it('treats a roster where nobody has answered as empty', async () => {
    mockGetCheckIns.mockResolvedValue({
      available: [],
      tentative: [],
      unavailable: [],
      noResponse: [
        { playerId: 'p4', name: 'Dave', currentWrestler: 'Delta' },
        { playerId: 'p6', name: 'Finn', currentWrestler: 'Fox' },
      ],
    });
    render(<EventCheckInRosterPanel eventId="evt-123" />);
    await waitFor(() => {
      expect(screen.getByText('No check-ins yet.')).toBeInTheDocument();
    });
    expect(screen.getByText('2 no response')).toBeInTheDocument();
    expect(screen.queryByText('Dave')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy as text' })).toBeDisabled();
  });

  it('refetches when refresh button clicked', async () => {
    const user = userEvent.setup();
    render(<EventCheckInRosterPanel eventId="evt-123" />);
    await waitFor(() => {
      expect(mockGetCheckIns).toHaveBeenCalledTimes(1);
    });
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => {
      expect(mockGetCheckIns).toHaveBeenCalledTimes(2);
    });
  });

  it('copies plaintext roster to clipboard when copy button clicked', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });

    render(<EventCheckInRosterPanel eventId="evt-123" />);
    await waitFor(() => {
      expect(screen.getByText('Alice')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Copy as text' }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    const text = writeText.mock.calls[0][0] as string;
    expect(text).toContain('Available (2):');
    expect(text).toContain('- Alice (Alpha)');
    expect(text).toContain('- Bob (Bravo)');
    expect(text).toContain('Tentative (1):');
    expect(text).toContain('- Carol (Charlie)');
    expect(text).toContain('Unavailable (1):');
    expect(text).toContain('- Dave (Delta)');
    expect(text).not.toContain('No Response');
    expect(text).not.toContain('Eve');

    await waitFor(() => {
      expect(screen.getByText('Copied!')).toBeInTheDocument();
    });
  });

  it('shows the nickname on the chip and in the copied text (NICK-05)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    mockGetCheckIns.mockResolvedValue({
      available: [{ playerId: 'p1', name: 'Alice', currentWrestler: 'Stone Cold', nickname: 'Rattlesnake' }],
      tentative: [],
      unavailable: [],
      noResponse: [],
    });

    const { container } = render(<EventCheckInRosterPanel eventId="evt-123" />);
    await waitFor(() => {
      expect(screen.getByText('Alice')).toBeInTheDocument();
    });

    expect(container.querySelector('.checkin-roster-chip-wrestler')).toHaveTextContent('"Rattlesnake" Stone Cold');
    fireEvent.click(screen.getByRole('button', { name: 'Copy as text' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    expect(writeText.mock.calls[0][0]).toContain('- Alice ("Rattlesnake" Stone Cold)');
  });

  it('names a player with no wrestler once, without the placeholder or a nickname', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    mockGetCheckIns.mockResolvedValue({
      available: [{ playerId: 'p6', name: 'Frank', currentWrestler: 'Needs Wrestler', nickname: 'Unused' }],
      tentative: [],
      unavailable: [],
      noResponse: [],
    });

    const { container } = render(<EventCheckInRosterPanel eventId="evt-123" />);
    await waitFor(() => {
      expect(screen.getByText('Frank')).toBeInTheDocument();
    });

    expect(container.querySelector('.checkin-roster-chip-wrestler')).toBeNull();
    expect(screen.queryByText(/Needs Wrestler/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Unused/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy as text' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    const text = writeText.mock.calls[0][0] as string;
    expect(text).toContain('- Frank');
    expect(text).not.toContain('Needs Wrestler');
    expect(text).not.toContain('Unused');
  });

  it('shows error state when API throws', async () => {
    mockGetCheckIns.mockRejectedValueOnce(new Error('network down'));
    render(<EventCheckInRosterPanel eventId="evt-err" />);
    await waitFor(() => {
      expect(
        screen.getByText('Failed to load check-in roster.')
      ).toBeInTheDocument();
    });
  });

  it('groups available wrestlers by division when divisions are loaded', async () => {
    mockGetCheckIns.mockResolvedValue({
      available: [
        { playerId: 'p1', name: 'Alice', currentWrestler: 'Alpha', divisionId: 'd1' },
        { playerId: 'p2', name: 'Bob', currentWrestler: 'Bravo', divisionId: 'd2' },
        { playerId: 'p3', name: 'Frank', currentWrestler: 'Foxtrot' },
      ],
      tentative: [],
      unavailable: [
        { playerId: 'p4', name: 'Dave', currentWrestler: 'Delta', divisionId: 'd1' },
      ],
      noResponse: [],
    });
    mockGetDivisions.mockResolvedValue([
      { divisionId: 'd1', name: 'Heavyweight', createdAt: '', updatedAt: '' },
      { divisionId: 'd2', name: 'Cruiserweight', createdAt: '', updatedAt: '' },
    ]);

    render(<EventCheckInRosterPanel eventId="evt-123" />);

    await waitFor(() => {
      expect(screen.getByText(/Heavyweight \(1\)/)).toBeInTheDocument();
    });
    expect(screen.getByText(/Cruiserweight \(1\)/)).toBeInTheDocument();
    expect(screen.getByText(/Unassigned \(1\)/)).toBeInTheDocument();
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.getByText('Frank')).toBeInTheDocument();
    // Other buckets are not grouped: Dave (in unavailable, divisionId d1) should
    // appear without a Heavyweight subheader inside that column.
    expect(screen.getByText('Dave')).toBeInTheDocument();
    expect(screen.getAllByText(/Heavyweight \(1\)/)).toHaveLength(1);
  });

  it('marks available wrestlers as Booked when their playerId is in bookedPlayerIds', async () => {
    mockGetCheckIns.mockResolvedValue({
      available: [
        { playerId: 'p1', name: 'Alice', currentWrestler: 'Alpha' },
        { playerId: 'p2', name: 'Bob', currentWrestler: 'Bravo' },
      ],
      tentative: [],
      unavailable: [
        // Carol is unavailable AND in the booked set; should NOT show "Booked"
        // since the indicator only applies to the Available column.
        { playerId: 'p3', name: 'Carol', currentWrestler: 'Charlie' },
      ],
      noResponse: [],
    });

    const booked = new Set(['p1', 'p3']);
    render(
      <EventCheckInRosterPanel eventId="evt-123" bookedPlayerIds={booked} />
    );

    await waitFor(() => {
      expect(screen.getByText('Alice')).toBeInTheDocument();
    });

    // Exactly one "Booked" badge — for Alice, in Available
    const badges = screen.getAllByText('Booked');
    expect(badges).toHaveLength(1);
    // Bob (available, not booked) should not have a badge near him
    expect(screen.getByText('Bob')).toBeInTheDocument();
    // Carol (unavailable, booked) should NOT show a Booked indicator
    expect(screen.getByText('Carol')).toBeInTheDocument();
  });
});
