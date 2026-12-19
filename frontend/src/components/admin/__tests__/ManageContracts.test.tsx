import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { Contract, RosterPlayer } from '../../../services/api/contracts.api';

const { mockContractsApi, mockEconomyApi, mockPlayersApi, mockSeasonsApi, mockUseAuth } = vi.hoisted(() => ({
  mockContractsApi: {
    list: vi.fn(),
    getFreeAgents: vi.fn(),
    withdraw: vi.fn(),
    release: vi.fn(),
    adjustBalance: vi.fn(),
    offer: vi.fn(),
    acceptCounter: vi.fn(),
    counterBack: vi.fn(),
  },
  mockEconomyApi: { getConfig: vi.fn() },
  mockPlayersApi: { getAllIncludingHidden: vi.fn() },
  mockSeasonsApi: { getAll: vi.fn() },
  mockUseAuth: vi.fn(),
}));

vi.mock('../../../services/api/contracts.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api/contracts.api')>()),
  contractsApi: mockContractsApi,
}));
vi.mock('../../../services/api/economy.api', async () => {
  const actual = await vi.importActual<typeof import('../../../services/api/economy.api')>('../../../services/api/economy.api');
  return { ...actual, economyApi: mockEconomyApi };
});
vi.mock('../../../services/api/players.api', () => ({ playersApi: mockPlayersApi }));
vi.mock('../../../services/api/seasons.api', () => ({ seasonsApi: mockSeasonsApi }));
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: mockUseAuth }));

import { ApiError } from '../../../services/api/apiClient';
import i18n from '../../../i18n';
import ManageContracts from '../ManageContracts';

function makePlayer(overrides: Partial<RosterPlayer>): RosterPlayer {
  return {
    playerId: 'p1',
    name: 'Alex',
    currentWrestler: 'Cody Rhodes',
    wins: 4,
    losses: 2,
    draws: 0,
    hasLinkedAccount: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeContract(overrides: Partial<Contract>): Contract {
  return {
    contractId: 'c1',
    playerId: 'p1',
    type: 'season',
    status: 'active',
    matchesPlayed: 2,
    seasonId: 's4',
    perMatchPay: 100,
    weeklySalary: 250,
    winBonus: 50,
    offeredBy: 'gm',
    offeredAt: '2026-11-01T00:00:00.000Z',
    offerExpiresAt: '2026-11-04T00:00:00.000Z',
    startedAt: '2026-11-02T00:00:00.000Z',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-02T00:00:00.000Z',
    ...overrides,
  };
}

const players = [
  makePlayer({ activeContractId: 'c1', balance: 900 }),
  makePlayer({ playerId: 'p2', name: 'Sam', currentWrestler: 'Seth Rollins', balance: 120 }),
];

const contracts = [
  makeContract({}),
  makeContract({
    contractId: 'c2', playerId: 'p2', type: 'matches', status: 'offered',
    seasonId: undefined, matchesTotal: 5, matchesPlayed: 0, weeklySalary: 0, startedAt: undefined,
  }),
  makeContract({ contractId: 'c3', playerId: 'p2', status: 'released', note: 'No-shows', endedAt: '2026-10-01T00:00:00.000Z' }),
];

// CTR-05: the GM's first offer to Sam, and Sam's counter waiting on a GM.
const gmOffer = makeContract({
  contractId: 'n1', playerId: 'p2', type: 'matches', status: 'countered', seasonId: undefined,
  matchesTotal: 5, matchesPlayed: 0, perMatchPay: 100, weeklySalary: 200, winBonus: 50,
  startedAt: undefined, round: 0, awaiting: undefined,
});
const playerCounter = makeContract({
  contractId: 'n2', playerId: 'p2', type: 'matches', status: 'offered', seasonId: undefined,
  matchesTotal: 5, matchesPlayed: 0, perMatchPay: 150, weeklySalary: 200, winBonus: 75,
  startedAt: undefined, round: 1, awaiting: 'gm', parentContractId: 'n1', negotiationId: 'n1',
  note: 'I draw a crowd',
});

/** `list({})` returns everything; `list({ awaiting: 'gm' })` only the counters waiting on a GM. */
function mockLists(all: Contract[]) {
  mockContractsApi.list.mockImplementation(async (filter: { awaiting?: string } = {}) => (
    filter.awaiting ? all.filter((contract) => contract.status === 'offered' && contract.awaiting === filter.awaiting) : all
  ));
}

/** GMD-04: the page reads `?view=` to open a tab, so it needs a router. */
const renderPage = (path = '/admin/contracts') => render(
  <MemoryRouter initialEntries={[path]}><ManageContracts /></MemoryRouter>,
);

const waitingCalls = () => mockContractsApi.list.mock.calls.filter(([filter]) => filter?.awaiting === 'gm').length;

describe('ManageContracts', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage('en');
    mockUseAuth.mockReturnValue({ isSuperAdmin: false });
    mockLists(contracts);
    mockContractsApi.getFreeAgents.mockResolvedValue([players[1]]);
    mockPlayersApi.getAllIncludingHidden.mockResolvedValue(players);
    mockSeasonsApi.getAll.mockResolvedValue([{ seasonId: 's4', name: 'Season 4', status: 'active' }]);
    mockEconomyApi.getConfig.mockResolvedValue({ settings: { currencySymbol: '$', maxCounterRounds: 3 } });
  });

  it('lists active contracts with their terms and counts each filter', async () => {
    renderPage();

    const table = await screen.findByRole('table', { name: 'Active' });
    expect(within(table).getByText('Cody Rhodes')).toBeInTheDocument();
    expect(within(table).getByText('Through Season 4')).toBeInTheDocument();
    expect(within(table).getByText('$250')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Offered (1)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Free agents (1)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'History (1)' })).toBeInTheDocument();
  });

  // NICK-05c
  it('puts the nickname in front of the wrestler in the table and the offer dialog', async () => {
    const user = userEvent.setup();
    const nicknamed = [
      makePlayer({ activeContractId: 'c1', balance: 900, nickname: 'The American Nightmare' }),
      makePlayer({ playerId: 'p2', name: 'Sam', currentWrestler: 'Seth Rollins', nickname: 'The Visionary', balance: 120 }),
    ];
    mockPlayersApi.getAllIncludingHidden.mockResolvedValue(nicknamed);
    mockContractsApi.getFreeAgents.mockResolvedValue([nicknamed[1]]);
    render(<ManageContracts />);

    const table = await screen.findByRole('table', { name: 'Active' });
    expect(within(table).getByText('"The American Nightmare"')).toHaveClass('wrestler-nickname');
    expect(within(table).getByText('"The American Nightmare"').parentElement).toHaveTextContent('"The American Nightmare" Cody Rhodes');
    expect(within(table).getByText('Alex')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Free agents (1)' }));
    await user.click(within(await screen.findByRole('table', { name: 'Free agents' })).getByRole('button', { name: 'Offer' }));
    expect(await screen.findByRole('dialog', { name: 'Offer a contract to "The Visionary" Seth Rollins' })).toBeInTheDocument();
  });

  it('names a player without a wrestler by their own name, with no stray nickname', async () => {
    const user = userEvent.setup();
    const rookie = makePlayer({ playerId: 'p2', name: 'Sam', currentWrestler: 'Needs Wrestler', nickname: 'Rookie', balance: 120 });
    mockPlayersApi.getAllIncludingHidden.mockResolvedValue([players[0], rookie]);
    mockContractsApi.getFreeAgents.mockResolvedValue([rookie]);
    render(<ManageContracts />);

    await user.click(await screen.findByRole('tab', { name: 'Free agents (1)' }));
    const table = await screen.findByRole('table', { name: 'Free agents' });
    expect(within(table).getByText('Sam')).toBeInTheDocument();
    expect(table).not.toHaveTextContent(/Rookie|Needs Wrestler/);

    await user.click(within(table).getByRole('button', { name: 'Offer' }));
    expect(await screen.findByRole('dialog', { name: 'Offer a contract to Sam' })).toBeInTheDocument();
  });

  it('releases a contract only with a reason and sends it', async () => {
    const user = userEvent.setup();
    mockContractsApi.release.mockResolvedValue(makeContract({ status: 'released' }));
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Release' }));
    const dialog = await screen.findByRole('dialog');
    const submit = within(dialog).getByRole('button', { name: 'Release' });
    expect(submit).toBeDisabled();

    await user.type(within(dialog).getByLabelText('Reason'), 'Missed three shows');
    await user.click(submit);

    await waitFor(() => expect(mockContractsApi.release).toHaveBeenCalledWith('c1', 'Missed three shows'));
    // Each load reads the full list and the counters waiting on a GM.
    expect(mockContractsApi.list).toHaveBeenCalledTimes(4);
  });

  it('withdraws an open offer after confirming', async () => {
    const user = userEvent.setup();
    mockContractsApi.withdraw.mockResolvedValue(makeContract({ contractId: 'c2', status: 'withdrawn' }));
    renderPage();

    await user.click(await screen.findByRole('tab', { name: 'Offered (1)' }));
    const table = await screen.findByRole('table', { name: 'Offered' });
    expect(within(table).getByText('5 of 5 matches left')).toBeInTheDocument();
    await user.click(within(table).getByRole('button', { name: 'Withdraw' }));
    const dialog = await screen.findByRole('dialog', { name: 'Withdraw this offer?' });
    await user.click(within(dialog).getByRole('button', { name: 'Withdraw' }));

    await waitFor(() => expect(mockContractsApi.withdraw).toHaveBeenCalledWith('c2'));
  });

  it('shows history with the status and note', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('tab', { name: 'History (1)' }));
    const table = await screen.findByRole('table', { name: 'History' });
    expect(within(table).getByText('Released')).toBeInTheDocument();
    expect(within(table).getByText('No-shows')).toBeInTheDocument();
  });

  it('opens the tab named in ?view=, as the GM Dashboard links do', async () => {
    renderPage('/admin/contracts?view=freeAgents');
    expect(await screen.findByRole('tab', { name: 'Free agents (1)' })).toHaveAttribute('aria-selected', 'true');
  });

  it('hides balance adjustments from Moderators', async () => {
    renderPage();
    await screen.findByRole('table', { name: 'Active' });
    expect(screen.queryByRole('button', { name: 'Adjust balance' })).not.toBeInTheDocument();
  });

  it('lets an Admin adjust a balance with a reason', async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({ isSuperAdmin: true });
    mockContractsApi.adjustBalance.mockResolvedValue({ balance: 800, alreadyApplied: false });
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Adjust balance' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Current balance: $900')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Amount ($)'), '-100');
    await user.type(within(dialog).getByLabelText('Reason'), 'Refund');
    await user.click(within(dialog).getByRole('button', { name: 'Adjust balance' }));

    await waitFor(() => expect(mockContractsApi.adjustBalance).toHaveBeenCalledWith('p1', expect.objectContaining({
      amount: -100,
      note: 'Refund',
      requestId: expect.any(String),
    })));
  });

  describe('counters waiting on you (CTR-05)', () => {
    const openOfferToPlayer = makeContract({
      contractId: 'o1', playerId: 'p1', type: 'matches', status: 'offered', seasonId: undefined,
      matchesTotal: 3, matchesPlayed: 0, startedAt: undefined, awaiting: 'player',
    });

    beforeEach(() => {
      mockLists([...contracts, gmOffer, playerCounter, openOfferToPlayer]);
    });

    const openWaiting = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(await screen.findByRole('tab', { name: 'Waiting on you (1)' }));
      return screen.findByRole('list', { name: 'Waiting on you' });
    };

    it('lists only counters waiting on a GM, the GM offer beside the counter with changes marked', async () => {
      const user = userEvent.setup();
      renderPage();
      const list = await openWaiting(user);

      expect(mockContractsApi.list).toHaveBeenCalledWith({ awaiting: 'gm' }, expect.anything());
      const rows = within(list).getAllByRole('listitem').filter((item) => item.dataset.testid?.startsWith('waiting-'));
      expect(rows).toHaveLength(1);
      expect(within(list).getByText('Seth Rollins')).toBeInTheDocument();
      expect(within(list).queryByText('Cody Rhodes')).not.toBeInTheDocument();
      expect(within(list).getByText('I draw a crowd')).toBeInTheDocument();

      const table = within(list).getByRole('table', { name: 'Terms for Seth Rollins' });
      const payRow = within(table).getByRole('row', { name: /Pay per match/ });
      expect(payRow).toHaveClass('mc-compare__row--changed');
      expect(within(payRow).getByText('$100')).toBeInTheDocument();
      expect(within(payRow).getByText('$150')).toBeInTheDocument();
      expect(within(table).getByRole('row', { name: /Weekly salary/ })).not.toHaveClass('mc-compare__row--changed');

      const history = within(list).getByRole('region', { name: 'Negotiation history' });
      expect(within(history).getByText('Round 1 · GM')).toBeInTheDocument();
      expect(within(history).getByText('Round 2 · Player')).toBeInTheDocument();
    });

    it('accepts a counter and reloads the list', async () => {
      const user = userEvent.setup();
      mockContractsApi.acceptCounter.mockResolvedValue({ contract: { ...playerCounter, status: 'active' }, withdrawnOfferIds: [] });
      renderPage();
      const list = await openWaiting(user);
      expect(waitingCalls()).toBe(1);

      await user.click(within(list).getByRole('button', { name: 'Accept counter' }));

      await waitFor(() => expect(mockContractsApi.acceptCounter).toHaveBeenCalledWith('n2'));
      await waitFor(() => expect(waitingCalls()).toBe(2));
    });

    it('explains when the player already signed elsewhere', async () => {
      const user = userEvent.setup();
      mockContractsApi.acceptCounter.mockRejectedValue(new ApiError('This player already has an active contract', 409));
      renderPage();
      const list = await openWaiting(user);

      await user.click(within(list).getByRole('button', { name: 'Accept counter' }));

      expect(await within(list).findByRole('alert')).toHaveTextContent('This player already signed another contract');
    });

    it('counters back from the player terms and sends only the changed values', async () => {
      const user = userEvent.setup();
      mockContractsApi.counterBack.mockResolvedValue({ ...playerCounter, contractId: 'n3', round: 2, awaiting: 'player' });
      renderPage();
      const list = await openWaiting(user);

      await user.click(within(list).getByRole('button', { name: 'Counter back' }));
      const form = within(list).getByRole('form', { name: 'Counter back' });
      const pay = within(form).getByLabelText('Pay per match');
      expect(pay).toHaveValue(150);
      expect(within(form).getByLabelText('Weekly salary')).toHaveValue(200);
      expect(within(form).getByLabelText('Win bonus')).toHaveValue(75);
      expect(within(form).getByLabelText('Length (matches)')).toHaveValue(5);

      await user.clear(pay);
      await user.type(pay, '125');
      expect(within(form).getByText('Player asked: $150')).toBeInTheDocument();
      await user.type(within(form).getByLabelText('Note to the player (optional)'), 'Meet me halfway');
      await user.click(within(form).getByRole('button', { name: 'Send counter back' }));

      await waitFor(() => expect(mockContractsApi.counterBack).toHaveBeenCalledWith('n2', {
        perMatchPay: 125,
        note: 'Meet me halfway',
      }));
      await waitFor(() => expect(waitingCalls()).toBe(2));
    });

    it('hides Counter back once the negotiation is at the round limit', async () => {
      const user = userEvent.setup();
      mockEconomyApi.getConfig.mockResolvedValue({ settings: { currencySymbol: '$', maxCounterRounds: 1 } });
      renderPage();
      const list = await openWaiting(user);

      expect(within(list).queryByRole('button', { name: 'Counter back' })).not.toBeInTheDocument();
      expect(within(list).getByRole('button', { name: 'Accept counter' })).toBeInTheDocument();
      expect(within(list).getByText('0 counter rounds left')).toBeInTheDocument();
    });

    it('asks before withdrawing and only withdraws once confirmed', async () => {
      const user = userEvent.setup();
      mockContractsApi.withdraw.mockResolvedValue({ ...playerCounter, status: 'withdrawn' });
      renderPage();
      const list = await openWaiting(user);

      await user.click(within(list).getByRole('button', { name: 'Withdraw' }));
      const dialog = await screen.findByRole('dialog', { name: 'Close this negotiation?' });
      expect(mockContractsApi.withdraw).not.toHaveBeenCalled();
      await user.click(within(dialog).getByRole('button', { name: 'Withdraw' }));

      await waitFor(() => expect(mockContractsApi.withdraw).toHaveBeenCalledWith('n2'));
    });
  });
});
