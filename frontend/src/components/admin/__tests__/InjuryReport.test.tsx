import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const {
  mockListActive, mockHeal, mockUpdateCurrent, mockAdjustStamina, mockGetConfig, mockGetPlayers,
  mockCreateStoryline, mockRunRecovery, mockUseAuth,
} = vi.hoisted(() => ({
  mockCreateStoryline: vi.fn(),
  mockRunRecovery: vi.fn(),
  mockUseAuth: vi.fn(),
  mockListActive: vi.fn(),
  mockHeal: vi.fn(),
  mockUpdateCurrent: vi.fn(),
  mockAdjustStamina: vi.fn(),
  mockGetConfig: vi.fn(),
  mockGetPlayers: vi.fn(),
}));

vi.mock('../../../services/api/injuries.api', () => ({
  injuriesApi: {
    listActive: mockListActive,
    heal: mockHeal,
    updateCurrent: mockUpdateCurrent,
    adjustStamina: mockAdjustStamina,
    getConfig: mockGetConfig,
    createStoryline: mockCreateStoryline,
    runRecovery: mockRunRecovery,
  },
}));
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: mockUseAuth }));
vi.mock('../../../services/api', () => ({ playersApi: { getAllWithActivity: mockGetPlayers } }));
vi.mock('react-i18next', async () => (await import('./i18nMock')).i18nMock);

import InjuryReport from '../InjuryReport';
import type { InjuryBoardEntry } from '../../../types/injuryReport';

const returnsAt = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();

const entry: InjuryBoardEntry = {
  injury: {
    playerId: 'p1',
    startedAt: '2024-01-01T00:00:00Z',
    injuryId: 'inj-1',
    source: 'match',
    severity: 'moderate',
    weeks: 2,
    returnsAt,
    matchId: 'm1',
    changes: [],
  },
  player: { playerId: 'p1', name: 'Rock', currentWrestler: 'The Rock', stamina: 30 },
  pastReturnDate: false,
  impact: { scheduledMatchIds: ['m2', 'm3'], titles: ['World Title'] },
};

const roster = [
  { playerId: 'p1', name: 'Rock', currentWrestler: 'The Rock', stamina: 30, wins: 0, losses: 0, draws: 0,
    currentInjury: { startedAt: entry.injury.startedAt, returnsAt, severity: 'moderate', weeks: 2 } },
  { playerId: 'p2', name: 'Steve', currentWrestler: 'Stone Cold', wins: 0, losses: 0, draws: 0,
    lastMatchDate: new Date().toISOString() },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockUseAuth.mockReturnValue({ isAdminOrModerator: true, isSuperAdmin: true });
  mockListActive.mockResolvedValue([entry]);
  mockGetPlayers.mockResolvedValue(roster);
  mockGetConfig.mockResolvedValue({ settings: { maxStamina: 100 }, history: [] });
});

describe('InjuryReport', () => {
  it('lists active injuries with what they affect', async () => {
    render(<InjuryReport />);
    const table = await screen.findByRole('table', { name: 'injuryReport.activeTitle' });
    const row = within(table).getByText('The Rock (Rock)').closest('tr')!;
    expect(row).toHaveTextContent('injuryReport.severity.moderate');
    expect(row).toHaveTextContent('injuryReport.affectedMatches');
    expect(row).toHaveTextContent('World Title');
  });

  it('highlights low stamina in the roster table', async () => {
    render(<InjuryReport />);
    const table = await screen.findByRole('table', { name: 'injuryReport.rosterTitle' });
    expect(within(table).getByText('Stone Cold').closest('tr')).not.toHaveClass('injury-report__row--low');
    expect(within(table).getByText('The Rock').closest('tr')).toHaveClass('injury-report__row--low');
  });

  it('hides inactive players who are not injured until asked', async () => {
    mockGetPlayers.mockResolvedValue([
      ...roster,
      { playerId: 'p3', name: 'Idle', currentWrestler: 'Sting', wins: 0, losses: 0, draws: 0,
        lastMatchDate: '2020-01-01T00:00:00.000Z' },
    ]);
    render(<InjuryReport />);
    const table = await screen.findByRole('table', { name: 'injuryReport.rosterTitle' });
    // Rock has no recent match but is injured, so he stays.
    expect(within(table).getByText('The Rock')).toBeInTheDocument();
    expect(within(table).queryByText('Sting')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('checkbox', { name: /injuryReport.showInactive/ }));

    expect(within(table).getByText('Sting')).toBeInTheDocument();
  });

  it('heals an injury after confirming and reloads the board', async () => {
    mockHeal.mockResolvedValue({});
    render(<InjuryReport />);
    await userEvent.click(await screen.findByRole('button', { name: 'injuryReport.heal' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'injuryReport.heal' }));

    await waitFor(() => expect(mockHeal).toHaveBeenCalledWith('p1', undefined));
    await waitFor(() => expect(mockListActive).toHaveBeenCalledTimes(2));
  });

  it('extends an injury to a new total length in weeks', async () => {
    mockUpdateCurrent.mockResolvedValue({ ...entry.injury, weeks: 4, returnsAt });
    render(<InjuryReport />);
    await userEvent.click(await screen.findByRole('button', { name: 'injuryReport.extend' }));
    const weeks = await screen.findByLabelText('injuryReport.totalWeeks');
    await userEvent.clear(weeks);
    await userEvent.type(weeks, '4');
    await userEvent.click(screen.getByRole('button', { name: 'injuryReport.save' }));

    await waitFor(() => expect(mockUpdateCurrent).toHaveBeenCalledWith('p1', { weeks: 4 }));
  });

  it('sets a player\'s stamina', async () => {
    mockAdjustStamina.mockResolvedValue({ playerId: 'p2', staminaBefore: null, stamina: 55 });
    render(<InjuryReport />);
    const table = await screen.findByRole('table', { name: 'injuryReport.rosterTitle' });
    const row = within(table).getByText('Stone Cold').closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: 'injuryReport.adjust' }));
    const input = await screen.findByLabelText('injuryReport.staminaLabel');
    await userEvent.clear(input);
    await userEvent.type(input, '55');
    await userEvent.click(screen.getByRole('button', { name: 'injuryReport.save' }));

    await waitFor(() => expect(mockAdjustStamina).toHaveBeenCalledWith('p2', 55, undefined));
  });

  describe('add storyline injury', () => {
    const openForm = async () => {
      render(<InjuryReport />);
      await userEvent.click(await screen.findByRole('button', { name: 'injuryReport.addStoryline' }));
      return screen.findByRole('dialog');
    };

    it('saves a valid storyline injury and reloads the board', async () => {
      mockCreateStoryline.mockResolvedValue({ ...entry.injury, source: 'storyline', returnsAt });
      const dialog = await openForm();
      await userEvent.selectOptions(within(dialog).getByLabelText('injuryReport.columns.player'), 'p2');
      await userEvent.selectOptions(within(dialog).getByLabelText('injuryReport.columns.severity'), 'major');
      await userEvent.type(within(dialog).getByLabelText('injuryReport.storylineWeeks'), '3');
      await userEvent.type(within(dialog).getByLabelText('injuryReport.note'), ' Attacked backstage ');
      await userEvent.click(within(dialog).getByRole('button', { name: 'injuryReport.save' }));

      await waitFor(() => expect(mockCreateStoryline).toHaveBeenCalledWith('p2', {
        weeks: 3,
        severity: 'major',
        note: 'Attacked backstage',
      }));
      await waitFor(() => expect(mockListActive).toHaveBeenCalledTimes(2));
    });

    it('leaves the note out when it is empty', async () => {
      mockCreateStoryline.mockResolvedValue({ ...entry.injury, returnsAt });
      const dialog = await openForm();
      await userEvent.selectOptions(within(dialog).getByLabelText('injuryReport.columns.player'), 'p1');
      await userEvent.type(within(dialog).getByLabelText('injuryReport.storylineWeeks'), '1');
      await userEvent.click(within(dialog).getByRole('button', { name: 'injuryReport.save' }));

      await waitFor(() => expect(mockCreateStoryline).toHaveBeenCalledWith('p1', { weeks: 1, severity: 'minor' }));
    });

    it('refuses to save without a player or weeks', async () => {
      const dialog = await openForm();
      await userEvent.click(within(dialog).getByRole('button', { name: 'injuryReport.save' }));

      expect(await within(dialog).findByText('injuryReport.playerRequired')).toBeInTheDocument();
      expect(within(dialog).getByText('injuryReport.weeksRequired')).toBeInTheDocument();
      expect(mockCreateStoryline).not.toHaveBeenCalled();
    });

    it('refuses weeks outside 1 to 52', async () => {
      const dialog = await openForm();
      await userEvent.selectOptions(within(dialog).getByLabelText('injuryReport.columns.player'), 'p2');
      await userEvent.type(within(dialog).getByLabelText('injuryReport.storylineWeeks'), '53');
      await userEvent.click(within(dialog).getByRole('button', { name: 'injuryReport.save' }));

      expect(await within(dialog).findByText('injuryReport.weeksRequired')).toBeInTheDocument();
      expect(mockCreateStoryline).not.toHaveBeenCalled();
    });

    it('is offered to moderators too', async () => {
      mockUseAuth.mockReturnValue({ isAdminOrModerator: true, isSuperAdmin: false });
      render(<InjuryReport />);
      expect(await screen.findByRole('button', { name: 'injuryReport.addStoryline' })).toBeInTheDocument();
    });

    it('is hidden from people who are not staff', async () => {
      mockUseAuth.mockReturnValue({ isAdminOrModerator: false, isSuperAdmin: false });
      render(<InjuryReport />);
      await screen.findByRole('table', { name: 'injuryReport.activeTitle' });
      expect(screen.queryByRole('button', { name: 'injuryReport.addStoryline' })).not.toBeInTheDocument();
    });
  });

  describe('run recovery now', () => {
    it('asks for confirmation, then runs and shows the counts', async () => {
      mockRunRecovery.mockResolvedValue({
        status: 'recovered', weekKey: '2026-12-06', staminaRecovered: 4, injuriesEnded: ['a', 'b'], failed: 0,
      });
      render(<InjuryReport />);
      await userEvent.click(await screen.findByRole('button', { name: 'injuryReport.runRecovery' }));
      const dialog = await screen.findByRole('dialog');
      expect(mockRunRecovery).not.toHaveBeenCalled();
      await userEvent.click(within(dialog).getByRole('button', { name: 'injuryReport.recovery.confirm' }));

      await waitFor(() => expect(mockRunRecovery).toHaveBeenCalledTimes(1));
      expect(await screen.findByText(/injuryReport\.recovery\.done/)).toBeInTheDocument();
      await waitFor(() => expect(mockListActive).toHaveBeenCalledTimes(2));
    });

    it('does not run when the confirmation is cancelled', async () => {
      render(<InjuryReport />);
      await userEvent.click(await screen.findByRole('button', { name: 'injuryReport.runRecovery' }));
      const dialog = await screen.findByRole('dialog');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      expect(mockRunRecovery).not.toHaveBeenCalled();
    });

    it('says so when this week has already run', async () => {
      mockRunRecovery.mockResolvedValue({ status: 'alreadyRun', weekKey: '2026-12-06' });
      render(<InjuryReport />);
      await userEvent.click(await screen.findByRole('button', { name: 'injuryReport.runRecovery' }));
      const dialog = await screen.findByRole('dialog');
      await userEvent.click(within(dialog).getByRole('button', { name: 'injuryReport.recovery.confirm' }));

      expect(await screen.findByText('injuryReport.recovery.alreadyRun')).toBeInTheDocument();
    });

    it('is hidden from moderators', async () => {
      mockUseAuth.mockReturnValue({ isAdminOrModerator: true, isSuperAdmin: false });
      render(<InjuryReport />);
      await screen.findByRole('table', { name: 'injuryReport.activeTitle' });
      expect(screen.queryByRole('button', { name: 'injuryReport.runRecovery' })).not.toBeInTheDocument();
    });
  });
});
