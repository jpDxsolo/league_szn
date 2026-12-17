import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import i18n from '../../../i18n';
import { ApiError } from '../../../services/api/apiClient';
import type { Division } from '../../../types';
import type { ProgressionBoardEntry, ProgressionEventEntry, ProgressionTrack } from '../../../types/progression';
import { ToastContext } from '../../ui/toastContext';

const { mockProgressionApi, mockDivisionsApi } = vi.hoisted(() => ({
  mockProgressionApi: {
    getTracks: vi.fn(),
    createTrack: vi.fn(),
    updateTrack: vi.fn(),
    getBoard: vi.fn(),
    setConsideration: vi.fn(),
    execute: vi.fn(),
    recompute: vi.fn(),
    getEvents: vi.fn(),
    resetGoals: vi.fn(),
  },
  mockDivisionsApi: { getAll: vi.fn() },
}));

vi.mock('../../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api')>()),
  progressionApi: mockProgressionApi,
  divisionsApi: mockDivisionsApi,
}));

import ManageProgression from '../ManageProgression';
import TrackEditor from '../progression/TrackEditor';
import { emptyTrackDraft, validateTrackDraft } from '../progression/trackDraft';

const divisions: Division[] = [
  { divisionId: 'yb', name: 'Young Boys', isDevelopmental: true, createdAt: '', updatedAt: '' },
  { divisionId: 'nxt', name: 'NXT', isDevelopmental: true, createdAt: '', updatedAt: '' },
  { divisionId: 'raw', name: 'Raw', tier: 1, createdAt: '', updatedAt: '' },
];

const track: ProgressionTrack = {
  trackId: 't1',
  kind: 'callup',
  name: 'Young Boys Call-Up',
  fromDivisionId: 'yb',
  toDivisionId: 'raw',
  goals: [
    { goalId: 'g1', metric: 'matchesCompeted', threshold: 10, weight: 1 },
    { goalId: 'g2', metric: 'avgStarRating', threshold: 3, weight: 2, params: { minRatedMatches: 5 } },
  ],
  windowMode: 'sinceJoinedDivision',
  isActive: true,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

function entry(playerId: string, name: string, progressPct: number, met: [boolean, boolean]): ProgressionBoardEntry {
  return {
    playerId,
    name,
    wrestlerName: `${name} Wrestler`,
    progressPct,
    computedAt: '2026-11-10T00:00:00.000Z',
    goals: [
      { goalId: 'g1', metric: 'matchesCompeted', threshold: 10, weight: 1, direction: 'atLeast', current: met[0] ? 10 : 4, met: met[0] },
      { goalId: 'g2', metric: 'avgStarRating', threshold: 3, weight: 2, direction: 'atLeast', current: met[1] ? 3.5 : null, met: met[1] },
    ],
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS - 60_000).toISOString();

// Deliberately out of order: the board sorts by progress.
// Last match: High Hana 3 days ago, Mid Mo 20 days ago, Low Larry never.
const boardPlayers = [
  entry('p-low', 'Low Larry', 20, [false, false]),
  { ...entry('p-high', 'High Hana', 90, [true, true]), lastMatchDate: daysAgo(3) },
  { ...entry('p-mid', 'Mid Mo', 55, [true, false]), lastMatchDate: daysAgo(20) },
];

const historyEvents: ProgressionEventEntry[] = [
  {
    eventId: 'e3',
    type: 'executed',
    kind: 'callup',
    trackId: 't1',
    trackName: 'Young Boys Call-Up',
    playerId: 'p-high',
    playerName: 'High Hana',
    wrestlerName: 'High Hana Wrestler',
    fromDivisionId: 'yb',
    fromDivisionName: 'Young Boys',
    toDivisionId: 'raw',
    toDivisionName: 'Raw',
    actorUserId: 'sub-gm',
    actorName: 'GM Gina',
    createdAt: '2026-11-11T18:00:00.000Z',
  },
  {
    eventId: 'e2',
    type: 'consideration_removed',
    kind: 'callup',
    trackId: 't1',
    trackName: 'Young Boys Call-Up',
    playerId: 'p-mid',
    playerName: 'Mid Mo',
    wrestlerName: null,
    fromDivisionId: 'yb',
    fromDivisionName: 'Young Boys',
    actorUserId: 'system',
    actorName: null,
    createdAt: '2026-11-10T18:00:00.000Z',
  },
  {
    eventId: 'e1',
    type: 'consideration_added',
    kind: 'callup',
    trackId: 't1',
    trackName: 'Young Boys Call-Up',
    playerId: 'p-gone',
    playerName: null,
    wrestlerName: null,
    fromDivisionId: 'yb',
    fromDivisionName: 'Young Boys',
    actorUserId: '0c6d3c1e-0000-4000-8000-000000000000',
    actorName: null,
    createdAt: '2026-11-09T18:00:00.000Z',
  },
];

const showToast = vi.fn();

function renderWithToast(ui: ReactElement) {
  return render(<ToastContext.Provider value={{ showToast }}>{ui}</ToastContext.Provider>);
}

/**
 * Renders the board. Inactive candidates are hidden by default (DECL-03), so most
 * tests turn on "Show inactive" to work with every row.
 */
async function renderBoard({ showInactive = true }: { showInactive?: boolean } = {}) {
  renderWithToast(<ManageProgression />);
  const toggle = await screen.findByLabelText(/^Show inactive/);
  if (showInactive) fireEvent.click(toggle);
  return screen.queryAllByTestId('candidate-row');
}

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

beforeEach(() => {
  vi.clearAllMocks();
  mockProgressionApi.getTracks.mockResolvedValue([track]);
  mockDivisionsApi.getAll.mockResolvedValue(divisions);
  mockProgressionApi.getBoard.mockResolvedValue({ track, players: boardPlayers.map((player) => ({ ...player })) });
  mockProgressionApi.getEvents.mockResolvedValue(historyEvents);
});

describe('validateTrackDraft', () => {
  it('flags a missing name, source division, bad numbers and a developmental call-up target', () => {
    const draft = emptyTrackDraft();
    draft.toDivisionId = 'nxt';
    draft.goals[0] = { ...draft.goals[0], threshold: '0', weight: '-1' };
    draft.goals.push({ key: 'stars', metric: 'avgStarRating', threshold: '3', weight: '1', direction: 'atLeast', param: '1.5' });

    const errors = validateTrackDraft(draft, divisions);

    expect(errors.name).toBe('progression.admin.editor.errors.nameRequired');
    expect(errors.fromDivisionId).toBe('progression.admin.editor.errors.fromRequired');
    expect(errors.toDivisionId).toBe('progression.admin.editor.errors.toDevelopmental');
    expect(errors.goalErrors[draft.goals[0].key]).toEqual({
      threshold: 'progression.admin.editor.errors.thresholdInvalid',
      weight: 'progression.admin.editor.errors.weightInvalid',
    });
    expect(errors.goalErrors.stars).toEqual({ param: 'progression.admin.editor.errors.paramInvalid' });
  });

  it('allows a developmental target for a relegation track', () => {
    const draft = { ...emptyTrackDraft(), kind: 'relegation' as const, name: 'Drop', fromDivisionId: 'raw', toDivisionId: 'nxt' };
    draft.goals[0] = { ...draft.goals[0], threshold: '2' };
    expect(validateTrackDraft(draft, divisions)).toEqual({ goalErrors: {} });
  });

  it('checks promotion and relegation targets against the ladder', () => {
    const ladder: Division[] = [
      ...divisions,
      { divisionId: 'sd', name: 'SmackDown', tier: 2, createdAt: '', updatedAt: '' },
      { divisionId: 'legends', name: 'Legends', createdAt: '', updatedAt: '' },
    ];
    const base = { ...emptyTrackDraft(), name: 'Move', fromDivisionId: 'sd' };
    base.goals[0] = { ...base.goals[0], threshold: '2' };

    expect(validateTrackDraft({ ...base, kind: 'promotion', toDivisionId: 'raw' }, ladder)).toEqual({ goalErrors: {} });
    expect(validateTrackDraft({ ...base, kind: 'promotion', toDivisionId: '' }, ladder)).toEqual({ goalErrors: {} });
    expect(validateTrackDraft({ ...base, kind: 'promotion', toDivisionId: 'yb' }, ladder).toDivisionId)
      .toBe('progression.admin.editor.errors.toNotAbove');
    expect(validateTrackDraft({ ...base, kind: 'relegation', toDivisionId: 'raw' }, ladder).toDivisionId)
      .toBe('progression.admin.editor.errors.toNotBelow');
    expect(validateTrackDraft({ ...base, kind: 'relegation', fromDivisionId: 'legends' }, ladder).fromDivisionId)
      .toBe('progression.admin.editor.errors.fromNeedsTier');
  });

  it('requires at least one goal', () => {
    const draft = { ...emptyTrackDraft(), name: 'X', fromDivisionId: 'yb', goals: [] };
    expect(validateTrackDraft(draft, divisions).goals).toBe('progression.admin.editor.errors.goalsRequired');
  });
});

describe('TrackEditor', () => {
  const renderEditor = (editing: ProgressionTrack | null = null) => {
    const onSaved = vi.fn();
    renderWithToast(
      <TrackEditor open track={editing} divisions={divisions} onClose={vi.fn()} onSaved={onSaved} />,
    );
    return { onSaved, dialog: screen.getByRole('dialog') };
  };

  it('shows inline errors and does not call the API when the form is invalid', async () => {
    const user = userEvent.setup();
    const { dialog } = renderEditor();

    await user.click(within(dialog).getByRole('button', { name: 'Create track' }));

    expect(within(dialog).getByText('Give the track a name.')).toBeInTheDocument();
    expect(within(dialog).getByText('Pick the division this track ranks.')).toBeInTheDocument();
    expect(within(dialog).getByText('Enter a threshold above 0.')).toBeInTheDocument();
    expect(mockProgressionApi.createTrack).not.toHaveBeenCalled();
  });

  it('disables developmental divisions in the call-up target picker', async () => {
    const user = userEvent.setup();
    const { dialog } = renderEditor();

    await user.click(within(dialog).getByLabelText('To division'));

    expect(screen.getByRole('option', { name: /NXT/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('option', { name: /Raw/ })).not.toHaveAttribute('aria-disabled');
  });

  it('shows the param field only for metrics that take one', async () => {
    const user = userEvent.setup();
    const { dialog } = renderEditor();

    expect(within(dialog).queryByLabelText('Minimum rated matches')).not.toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText('Metric'), 'avgStarRating');
    expect(within(dialog).getByLabelText('Minimum rated matches')).toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText('Metric'), 'promosWithReactions');
    expect(within(dialog).getByLabelText('Minimum reactions per promo')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Minimum rated matches')).not.toBeInTheDocument();
  });

  it('labels the windows by the last move, explains resets and offers the PRL-03 metrics', async () => {
    const { dialog } = renderEditor();

    const windowSelect = within(dialog).getByLabelText('Count stats from');
    expect(within(windowSelect).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Since last move',
      'This season (since last move)',
      'Since last move (any season)',
    ]);
    expect(windowSelect).toHaveAccessibleDescription(
      'Goals restart whenever a player changes division or a GM resets them. Win-loss records are never affected.',
    );
    const metricSelect = within(dialog).getByLabelText('Metric');
    expect(within(metricSelect).getByRole('option', { name: 'Losses' })).toHaveValue('losses');
    expect(within(metricSelect).getByRole('option', { name: 'Winless streak' })).toHaveValue('currentWinlessStreak');
  });

  it('sends the edited goals and shows a 409 inline', async () => {
    const user = userEvent.setup();
    mockProgressionApi.updateTrack.mockRejectedValue(new ApiError('Track "Other" is already the active callup track', 409));
    const { dialog, onSaved } = renderEditor(track);

    const weights = within(dialog).getAllByLabelText('Weight');
    await user.clear(weights[0]);
    await user.type(weights[0], '3');
    await user.click(within(dialog).getByRole('button', { name: 'Save track' }));

    expect(await within(dialog).findByText(/Another track is already active here/)).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    expect(mockProgressionApi.updateTrack).toHaveBeenCalledWith('t1', expect.objectContaining({
      name: 'Young Boys Call-Up',
      toDivisionId: 'raw',
      goals: [
        { goalId: 'g1', metric: 'matchesCompeted', threshold: 10, weight: 3, direction: 'atLeast' },
        { goalId: 'g2', metric: 'avgStarRating', threshold: 3, weight: 2, direction: 'atLeast', params: { minRatedMatches: 5 } },
      ],
    }));
  });
});

describe('ManageProgression board', () => {
  it('renders candidates sorted by progress with goal counts', async () => {
    const rows = await renderBoard();

    expect(mockProgressionApi.getBoard).toHaveBeenCalledWith('t1', undefined, expect.any(AbortSignal));
    expect(rows.map((row) => within(row).getByText(/^(High Hana|Mid Mo|Low Larry)$/).textContent))
      .toEqual(['High Hana', 'Mid Mo', 'Low Larry']);
    expect(within(rows[0]).getByText('2/2 goals')).toBeInTheDocument();
    expect(within(rows[1]).getByText('1/2 goals')).toBeInTheDocument();
    expect(within(rows[0]).getByTestId('progression-meter-pct')).toHaveTextContent('90%');
  });

  // NICK-05d
  it('puts the nickname in front of a candidate\'s wrestler', async () => {
    mockProgressionApi.getBoard.mockResolvedValue({
      track,
      players: [{ ...boardPlayers[1], wrestlerName: 'Cody Rhodes', nickname: 'The American Nightmare' }],
    });
    const [row] = await renderBoard();

    const nickname = within(row).getByText('"The American Nightmare"');
    expect(nickname).toHaveClass('wrestler-nickname');
    expect(nickname.parentElement).toHaveTextContent('"The American Nightmare" Cody Rhodes');
    expect(within(row).getByText('High Hana')).toBeInTheDocument();
  });

  it('shows only the player\'s name for a candidate without a wrestler', async () => {
    mockProgressionApi.getBoard.mockResolvedValue({
      track,
      players: [{ ...boardPlayers[1], wrestlerName: 'Needs Wrestler' }],
    });
    const [row] = await renderBoard();

    expect(within(row).getByText('High Hana')).toBeInTheDocument();
    expect(row).not.toHaveTextContent('Needs Wrestler');
  });

  it('expands a row into the goal checklist', async () => {
    const user = userEvent.setup();
    const rows = await renderBoard();

    await user.click(within(rows[1]).getByRole('button', { name: 'Goals' }));
    expect(within(rows[1]).getByText('Needs 1 rated match')).toBeInTheDocument();
  });

  it('flags a candidate with a note, then unflags them', async () => {
    const user = userEvent.setup();
    mockProgressionApi.setConsideration.mockResolvedValueOnce({
      playerId: 'p-mid',
      trackId: 't1',
      considering: true,
      changed: true,
      consideration: { status: 'considering', markedBy: 'gm', markedAt: '2026-11-12T00:00:00.000Z', note: 'Strong promos' },
    });
    const rows = await renderBoard();

    await user.click(within(rows[1]).getByRole('button', { name: 'Flag Mid Mo for consideration' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('GM note (optional)'), 'Strong promos');
    await user.click(within(dialog).getByRole('button', { name: 'Flag' }));

    expect(mockProgressionApi.setConsideration).toHaveBeenCalledWith('p-mid', { trackId: 't1', considering: true, note: 'Strong promos' });
    expect(await within(rows[1]).findByText('Under consideration')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Strong promos')).toBeInTheDocument();
    expect(showToast).toHaveBeenCalledWith('Mid Mo is under consideration.', 'success');

    mockProgressionApi.setConsideration.mockResolvedValueOnce({
      playerId: 'p-mid', trackId: 't1', considering: false, changed: true, consideration: null,
    });
    await user.click(within(rows[1]).getByRole('button', { name: 'Remove Mid Mo from consideration' }));
    expect(mockProgressionApi.setConsideration).toHaveBeenLastCalledWith('p-mid', { trackId: 't1', considering: false });
    expect(await within(rows[1]).findByText('Not flagged')).toBeInTheDocument();
  });

  it('resets a candidate\'s goals with a note and shows them at 0% without a flag', async () => {
    const user = userEvent.setup();
    mockProgressionApi.getBoard.mockResolvedValue({
      track,
      players: [{
        ...entry('p-high', 'High Hana', 90, [true, true]),
        consideration: { status: 'considering', markedBy: 'gm', markedAt: '2026-11-12T00:00:00.000Z' },
      }],
    });
    mockProgressionApi.resetGoals.mockResolvedValue({
      playerId: 'p-high', progressionEpochAt: '2026-11-24T00:00:00.000Z', deletedTrackIds: ['t1'], events: [],
    });
    const [row] = await renderBoard();
    expect(within(row).getByText('Under consideration')).toBeInTheDocument();

    await user.click(within(row).getByRole('button', { name: 'Reset goals for High Hana' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reset goals for High Hana?' });
    await user.type(within(dialog).getByLabelText('GM note (optional)'), 'Fresh start');
    await user.click(within(dialog).getByRole('button', { name: 'Reset goals' }));

    expect(mockProgressionApi.resetGoals).toHaveBeenCalledWith('p-high', 'Fresh start');
    await waitFor(() => expect(within(row).getByTestId('progression-meter-pct')).toHaveTextContent('0%'));
    expect(within(row).getByText('0/2 goals')).toBeInTheDocument();
    expect(within(row).getByText('Not flagged')).toBeInTheDocument();
    expect(showToast).toHaveBeenCalledWith("High Hana's goals were reset. Progress refills as they compete.", 'success');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the reset dialog open with the error when the API refuses', async () => {
    const user = userEvent.setup();
    mockProgressionApi.resetGoals.mockRejectedValue(new ApiError('Player has no progression tracks in their current division', 400));
    const rows = await renderBoard();

    await user.click(within(rows[0]).getByRole('button', { name: 'Reset goals for High Hana' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Reset goals' }));

    expect(mockProgressionApi.resetGoals).toHaveBeenCalledWith('p-high', undefined);
    expect(await within(dialog).findByText('Player has no progression tracks in their current division')).toBeInTheDocument();
    expect(within(rows[0]).getByTestId('progression-meter-pct')).toHaveTextContent('90%');
  });

  it('retries a call-up with force after HOLDS_DIVISION_TITLE, then removes the row', async () => {
    const user = userEvent.setup();
    mockProgressionApi.execute
      .mockRejectedValueOnce(new ApiError('Holds a division title', 409, {
        code: 'HOLDS_DIVISION_TITLE',
        body: { championships: [{ championshipId: 'c1', name: 'Young Boys Title' }] },
      }))
      .mockResolvedValueOnce({
        playerId: 'p-high',
        trackId: 't1',
        kind: 'callup',
        fromDivisionId: 'yb',
        toDivisionId: 'raw',
        divisionJoinedAt: '2026-11-12T00:00:00.000Z',
        event: {},
        announcementId: 'a1',
      });
    const rows = await renderBoard();

    await user.click(within(rows[0]).getByRole('button', { name: 'Call up High Hana' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Target division')).toHaveValue('Raw');
    expect(within(dialog).getByLabelText('Announce on News')).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Call up' }));

    expect(await within(dialog).findByText('Young Boys Title')).toBeInTheDocument();
    expect(mockProgressionApi.execute).toHaveBeenCalledWith('p-high', { trackId: 't1', toDivisionId: 'raw', announce: true });

    await user.click(within(dialog).getByRole('button', { name: 'Proceed anyway' }));

    expect(mockProgressionApi.execute).toHaveBeenLastCalledWith('p-high', {
      trackId: 't1', toDivisionId: 'raw', announce: true, force: true,
    });
    await waitFor(() => expect(screen.getAllByTestId('candidate-row')).toHaveLength(2));
    expect(screen.queryByText('High Hana')).not.toBeInTheDocument();
    expect(showToast).toHaveBeenCalledWith('High Hana moved to Raw and announced on News.', 'success');
  });

  it('shows other execute refusals inline', async () => {
    const user = userEvent.setup();
    mockProgressionApi.execute.mockRejectedValueOnce(new ApiError('moved', 409, { code: 'CONCURRENT_UPDATE' }));
    const rows = await renderBoard();

    await user.click(within(rows[2]).getByRole('button', { name: 'Call up Low Larry' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByLabelText('Announce on News'));
    await user.click(within(dialog).getByRole('button', { name: 'Call up' }));

    expect(await within(dialog).findByText('Someone else moved Low Larry first. Reload the board and try again.')).toBeInTheDocument();
    expect(mockProgressionApi.execute).toHaveBeenCalledWith('p-low', { trackId: 't1', toDivisionId: 'raw', announce: false });
    expect(within(dialog).queryByRole('button', { name: 'Proceed anyway' })).not.toBeInTheDocument();
    expect(screen.getAllByTestId('candidate-row')).toHaveLength(3);
  });

  it('shows each candidate\'s last match date, or that they have none', async () => {
    const rows = await renderBoard();

    const lastMatch = rows.map((row) => within(row).getByTestId('last-match'));
    expect(lastMatch[0]).toHaveTextContent('3 days ago');
    expect(within(lastMatch[0]).getByText((_, element) => element?.tagName === 'TIME')).toHaveAttribute(
      'dateTime',
      boardPlayers[1].lastMatchDate,
    );
    expect(lastMatch[1]).toHaveTextContent('20 days ago');
    expect(lastMatch[2]).toHaveTextContent('No matches yet');
    // The cell names itself for screen readers; the desktop column header is visual only.
    expect(within(lastMatch[2]).getByText('Last match')).toBeInTheDocument();
  });

  it('hides candidates inactive for 14+ days by default, counting those with no match', async () => {
    const user = userEvent.setup();
    const rows = await renderBoard({ showInactive: false });

    expect(rows.map((row) => within(row).getByText(/^(High Hana|Mid Mo|Low Larry)$/).textContent)).toEqual(['High Hana']);
    expect(within(rows[0]).queryByTestId('inactive-badge')).not.toBeInTheDocument();
    const toggle = screen.getByLabelText('Show inactive (2)');
    expect(toggle).not.toBeChecked();
    expect(screen.getByText('1 candidate')).toBeInTheDocument();
    expect(screen.getByText('(+2 inactive hidden)')).toBeInTheDocument();

    await user.click(toggle);

    const allRows = screen.getAllByTestId('candidate-row');
    expect(allRows.map((row) => within(row).getByText(/^(High Hana|Mid Mo|Low Larry)$/).textContent))
      .toEqual(['High Hana', 'Mid Mo', 'Low Larry']);
    expect(within(allRows[1]).getByTestId('inactive-badge')).toHaveTextContent('Inactive');
    expect(within(allRows[2]).getByTestId('inactive-badge')).toHaveTextContent('Inactive');
    expect(screen.getByText('3 candidates')).toBeInTheDocument();
    expect(screen.queryByText(/inactive hidden/)).not.toBeInTheDocument();
  });

  it('explains the empty board when everyone on it is inactive', async () => {
    const user = userEvent.setup();
    mockProgressionApi.getBoard.mockResolvedValue({ track, players: [boardPlayers[0], boardPlayers[2]] });
    const rows = await renderBoard({ showInactive: false });

    expect(rows).toHaveLength(0);
    expect(screen.getByText(
      'All 2 candidates here are inactive (no match in 14+ days). Turn on Show inactive to see them.',
    )).toBeInTheDocument();

    await user.click(screen.getByLabelText('Show inactive (2)'));
    expect(screen.getAllByTestId('candidate-row')).toHaveLength(2);
  });

  it('counts only active candidates in the editor note, with the hidden inactive ones beside it', async () => {
    const user = userEvent.setup();
    await renderBoard({ showInactive: false });

    await user.click(screen.getByRole('button', { name: 'Edit track' }));
    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getByText(
      'Saving recomputes 1 player in Young Boys. Plus 2 inactive players hidden on the board.',
    )).toBeInTheDocument();
  });

  it('recomputes and reports the counts', async () => {
    const user = userEvent.setup();
    mockProgressionApi.recompute.mockResolvedValue({ playersProcessed: 12, rowsUpdated: 9, rowsDropped: 1, failures: [] });
    await renderBoard();

    await user.click(screen.getByRole('button', { name: 'Recompute now' }));

    expect(mockProgressionApi.recompute).toHaveBeenCalledWith();
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(
      'Recomputed 12 players: 9 rows updated, 1 dropped.',
      'success',
    ));
    await waitFor(() => expect(mockProgressionApi.getBoard).toHaveBeenCalledTimes(2));
  });
});

describe('ManageProgression history', () => {
  async function openHistory() {
    const user = userEvent.setup();
    await renderBoard();
    await user.click(screen.getByRole('tab', { name: 'History' }));
    const table = await screen.findByRole('table', { name: 'History' });
    return { user, table };
  }

  it('lists events newest first with localized types, player, divisions and actor', async () => {
    const { table } = await openHistory();

    expect(mockProgressionApi.getEvents).toHaveBeenCalledWith({ trackId: undefined, limit: 100 }, expect.any(AbortSignal));
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);

    expect(within(rows[0]).getByText('Called up')).toBeInTheDocument();
    expect(within(rows[0]).getByText('High Hana')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Young Boys → Raw')).toBeInTheDocument();
    expect(within(rows[0]).getByText('GM Gina')).toBeInTheDocument();
    expect(within(rows[0]).getByText((_, element) => element?.tagName === 'TIME')).toHaveAttribute(
      'dateTime',
      '2026-11-11T18:00:00.000Z',
    );

    expect(within(rows[1]).getByText('Call-up flag removed')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Young Boys')).toBeInTheDocument();
    expect(within(rows[1]).getByText('System')).toBeInTheDocument();

    expect(within(rows[2]).getByText('Flagged for call-up')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Removed player')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Staff member')).toBeInTheDocument();
    expect(screen.getByText('3 events')).toBeInTheDocument();
  });

  // NICK-05d
  it('puts the nickname in front of the wrestler in the player column', async () => {
    mockProgressionApi.getEvents.mockResolvedValue([{ ...historyEvents[0], nickname: 'The Hana Bomb' }]);
    const { table } = await openHistory();

    const [row] = within(table).getAllByRole('row').slice(1);
    const nickname = within(row).getByText('"The Hana Bomb"');
    expect(nickname).toHaveClass('wrestler-nickname');
    expect(nickname.parentElement).toHaveTextContent('"The Hana Bomb" High Hana Wrestler');
  });

  it('shows only the player\'s name when the player has no wrestler', async () => {
    mockProgressionApi.getEvents.mockResolvedValue([{ ...historyEvents[0], wrestlerName: 'Needs Wrestler' }]);
    const { table } = await openHistory();

    const [row] = within(table).getAllByRole('row').slice(1);
    expect(within(row).getByText('High Hana')).toBeInTheDocument();
    expect(row).not.toHaveTextContent('Needs Wrestler');
  });

  it('shows a goals reset with who did it and the GM note', async () => {
    mockProgressionApi.getEvents.mockResolvedValue([{
      eventId: 'e4',
      type: 'goals_reset',
      kind: 'promotion',
      trackId: 't2',
      trackName: 'Raw to SmackDown',
      playerId: 'p-mid',
      playerName: 'Mid Mo',
      wrestlerName: null,
      fromDivisionId: 'raw',
      fromDivisionName: 'Raw',
      actorUserId: 'sub-gm',
      actorName: 'GM Gina',
      createdAt: '2026-11-12T18:00:00.000Z',
      note: 'Fresh start',
    } satisfies ProgressionEventEntry]);
    const { table } = await openHistory();

    const [row] = within(table).getAllByRole('row').slice(1);
    expect(within(row).getByText('Promotion goals reset')).toBeInTheDocument();
    expect(within(row).getByText('Goals reset by GM Gina')).toBeInTheDocument();
    expect(within(row).getByText('Fresh start')).toBeInTheDocument();
    expect(within(row).getByText('Raw')).toBeInTheDocument();
  });

  it('reloads for the chosen track', async () => {
    const { user } = await openHistory();

    await user.click(screen.getByRole('combobox', { name: 'Filter by track' }));
    await user.click(await screen.findByRole('option', { name: 'Young Boys Call-Up' }));

    await waitFor(() => expect(mockProgressionApi.getEvents).toHaveBeenLastCalledWith(
      { trackId: 't1', limit: 100 },
      expect.any(AbortSignal),
    ));
  });

  it('shows an empty state when nothing has happened yet', async () => {
    mockProgressionApi.getEvents.mockResolvedValue([]);
    const user = userEvent.setup();
    await renderBoard();
    await user.click(screen.getByRole('tab', { name: 'History' }));

    expect(await screen.findByText('No call-up activity yet.')).toBeInTheDocument();
  });

  it('reports a load failure with a retry', async () => {
    mockProgressionApi.getEvents.mockRejectedValueOnce(new Error('boom'));
    const user = userEvent.setup();
    await renderBoard();
    await user.click(screen.getByRole('tab', { name: 'History' }));

    expect(await screen.findByText('Could not load the history: boom')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('table', { name: 'History' })).toBeInTheDocument();
  });
});
