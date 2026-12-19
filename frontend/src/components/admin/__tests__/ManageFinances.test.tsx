import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../../../i18n';

const { mockFinancesApi, mockEconomyApi, mockFinesApi } = vi.hoisted(() => ({
  mockFinancesApi: { getBalances: vi.fn(), getFeed: vi.fn(), getInventory: vi.fn() },
  mockEconomyApi: { getCatalog: vi.fn(), getConfig: vi.fn() },
  mockFinesApi: { getPlayerLedger: vi.fn() },
}));

vi.mock('../../../services/api/finances.api', async () => {
  const actual = await vi.importActual<typeof import('../../../services/api/finances.api')>('../../../services/api/finances.api');
  return { ...actual, financesApi: mockFinancesApi };
});
vi.mock('../../../services/api/economy.api', async () => {
  const actual = await vi.importActual<typeof import('../../../services/api/economy.api')>('../../../services/api/economy.api');
  return { ...actual, economyApi: mockEconomyApi };
});
vi.mock('../../../services/api/fines.api', async () => {
  const actual = await vi.importActual<typeof import('../../../services/api/fines.api')>('../../../services/api/fines.api');
  return { ...actual, finesApi: mockFinesApi };
});

import ManageFinances from '../ManageFinances';

const renderPage = (path = '/admin/finances') => render(
  <MemoryRouter initialEntries={[path]}>
    <ManageFinances />
  </MemoryRouter>,
);

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.clearAllMocks();
  mockEconomyApi.getCatalog.mockResolvedValue({ currencySymbol: '$' });
  mockFinancesApi.getBalances.mockResolvedValue({
    total: 1150,
    players: [
      { playerId: 'p1', name: 'Rock', currentWrestler: 'The Rock', balance: 1200, deactivated: false, lastMatchDate: daysAgo(3) },
      { playerId: 'p3', name: 'Mankind', currentWrestler: 'Mick Foley', balance: 50, deactivated: true, lastMatchDate: daysAgo(1) },
      { playerId: 'p2', name: 'Austin', currentWrestler: 'Stone Cold', balance: -100, deactivated: false, lastMatchDate: daysAgo(5) },
      { playerId: 'p4', name: 'Edge', currentWrestler: 'Rated R', balance: 0, deactivated: false },
      { playerId: 'p5', name: 'Christian', currentWrestler: 'Captain Charisma', balance: 0, deactivated: false, lastMatchDate: daysAgo(30) },
    ],
  });
  mockFinancesApi.getFeed.mockResolvedValue({
    items: [
      { playerId: 'p1', playerName: 'Rock', entryId: 'e2', createdAt: '2026-11-30T20:00:00Z', kind: 'bonus', amount: 300, balanceAfter: 1200, note: 'Match of the night' },
      { playerId: 'p2', playerName: 'Austin', entryId: 'e1', createdAt: '2026-11-29T20:00:00Z', kind: 'fine', amount: -100, balanceAfter: -100, note: 'Pause abuse' },
      { playerId: 'p2', playerName: 'Austin', entryId: 'e0', createdAt: '2026-11-28T20:00:00Z', kind: 'purchase', amount: -400, balanceAfter: 0, note: 'rehab' },
    ],
    nextCursor: 'cursor-1',
  });
  mockFinancesApi.getInventory.mockResolvedValue({
    items: [
      {
        playerId: 'p1', playerName: 'Rock', currentWrestler: 'The Rock', itemId: 'i1', item: 'staminaTopUp',
        status: 'unused', purchasedAt: '2026-12-02T10:00:00Z', purchaseKey: 'k1', price: 100,
      },
      {
        playerId: 'p1', playerName: 'Rock', currentWrestler: 'The Rock', itemId: 'i2', item: 'rehab',
        status: 'applied', purchasedAt: '2026-11-20T10:00:00Z', purchaseKey: 'k2', price: 400,
        appliedAt: '2026-11-21T15:30:00Z',
        outcome: { item: 'rehab', previousReturnsAt: '2027-01-18T00:00:00Z', returnsAt: '2027-01-04T00:00:00Z', healed: false },
      },
    ],
    activeEffects: {
      injuryShields: [{ effectId: 'ef1', kind: 'injuryShield', purchasedAt: '2026-12-01T10:00:00Z', purchaseKey: 'k3', reduction: 0.5, matchesLeft: 2 }],
      simBoosts: [],
    },
  });
  mockFinesApi.getPlayerLedger.mockResolvedValue({
    playerId: 'p1',
    balance: 1200,
    items: [
      { playerId: 'p1', entryId: 'l1', createdAt: '2026-12-02T10:00:00Z', kind: 'purchase', amount: -100, balanceAfter: 1200, note: 'staminaTopUp' },
    ],
  });
});

describe('ManageFinances', () => {
  it('lists balances with the totals and hides deactivated players by default', async () => {
    const user = userEvent.setup();
    renderPage();

    const table = await screen.findByRole('table', { name: 'Balances' });
    expect(within(table).getByText('Rock')).toBeInTheDocument();
    expect(within(table).getByText('-$100')).toBeInTheDocument();
    expect(within(table).queryByText('Mankind')).not.toBeInTheDocument();
    expect(screen.getByText('$1,150')).toBeInTheDocument();

    await user.click(screen.getByLabelText('Show deactivated players'));
    expect(within(table).getByText('Mankind')).toBeInTheDocument();
  });

  it('hides inactive players by default and shows them with the toggle', async () => {
    const user = userEvent.setup();
    renderPage();

    const table = await screen.findByRole('table', { name: 'Balances' });
    expect(within(table).queryByText('Edge')).not.toBeInTheDocument();
    expect(within(table).queryByText('Christian')).not.toBeInTheDocument();
    expect(within(table).getByText('Last match: 3 days ago')).toBeInTheDocument();

    await user.click(screen.getByLabelText('Show inactive (2)'));
    expect(within(table).getByText('Edge')).toBeInTheDocument();
    expect(within(table).getByText('Christian')).toBeInTheDocument();
    expect(within(table).getByText('Last match: never')).toBeInTheDocument();
    expect(within(table).getByText('Last match: 30 days ago')).toBeInTheDocument();
  });

  it('finds inactive players by search while the toggle is off', async () => {
    const user = userEvent.setup();
    renderPage();

    const table = await screen.findByRole('table', { name: 'Balances' });
    await user.type(screen.getByRole('searchbox', { name: 'Search players' }), 'edge');
    expect(within(table).getByText('Edge')).toBeInTheDocument();
    expect(within(table).queryByText('Rock')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Show inactive (2)')).not.toBeChecked();
  });

  it('shows the payouts feed, with item names in the note column, and pages it', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('tab', { name: 'Payouts' }));
    const table = await screen.findByRole('table', { name: 'Payouts' });
    expect(within(table).getByText('+$300')).toBeInTheDocument();
    expect(within(table).getByText('Pause abuse')).toBeInTheDocument();
    expect(within(table).getByText('Rehab')).toBeInTheDocument();
    expect(within(table).queryByText('rehab')).not.toBeInTheDocument();

    mockFinancesApi.getFeed.mockResolvedValueOnce({ items: [] });
    await user.click(screen.getByRole('button', { name: 'Show older entries' }));
    expect(mockFinancesApi.getFeed).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'cursor-1' }));
  });

  it('opens a player\'s history in the payouts tab without opening the drawer', async () => {
    const user = userEvent.setup();
    renderPage();

    const table = await screen.findByRole('table', { name: 'Balances' });
    const rockRow = within(table).getByText('Rock').closest('tr');
    await user.click(within(rockRow as HTMLElement).getByRole('button', { name: 'History' }));

    expect(await screen.findByRole('table', { name: 'Payouts' })).toBeInTheDocument();
    expect(mockFinancesApi.getFeed).toHaveBeenLastCalledWith(expect.objectContaining({ playerId: 'p1' }), expect.anything());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens the player drawer when a row is clicked', async () => {
    const user = userEvent.setup();
    renderPage();

    const table = await screen.findByRole('table', { name: 'Balances' });
    await user.click(within(table).getByText('Rock'));

    const drawer = await screen.findByRole('dialog', { name: 'Rock' });
    expect(within(drawer).getByText('The Rock')).toBeInTheDocument();
    expect(within(drawer).getByText('Balance: $1,200')).toBeInTheDocument();
    expect(await within(drawer).findByText('Stamina top-up', { selector: '.finance-drawer__item-name' })).toBeInTheDocument();
    expect(within(drawer).getByText('Injury shield: 50% lower chance, 2 matches left')).toBeInTheDocument();
    expect(within(drawer).getByText('Recent activity')).toBeInTheDocument();
    expect(mockFinancesApi.getInventory).toHaveBeenCalledWith(expect.objectContaining({ playerId: 'p1' }), expect.anything());
    expect(mockFinesApi.getPlayerLedger).toHaveBeenCalledWith('p1', { limit: 20 }, expect.anything());
  });

  it('opens the drawer from the keyboard', async () => {
    const user = userEvent.setup();
    renderPage();

    const row = await screen.findByRole('row', { name: 'Open Austin\'s finances' });
    row.focus();
    await user.keyboard('{Enter}');

    expect(await screen.findByRole('dialog', { name: 'Austin' })).toBeInTheDocument();
  });

  it('opens the drawer from a ?player= deep link', async () => {
    renderPage('/admin/finances?player=p1');

    expect(await screen.findByRole('dialog', { name: 'Rock' })).toBeInTheDocument();
    expect(mockFinancesApi.getInventory).toHaveBeenCalledWith(expect.objectContaining({ playerId: 'p1' }), expect.anything());
  });

  // NICK-05d
  it('puts the nickname in front of the wrestler in the balances table and the drawer, and searches it', async () => {
    const user = userEvent.setup();
    mockFinancesApi.getBalances.mockResolvedValue({
      total: 1100,
      players: [
        { playerId: 'p1', name: 'Rock', currentWrestler: 'The Rock', nickname: 'The Great One', balance: 1200, deactivated: false, lastMatchDate: daysAgo(3) },
        { playerId: 'p2', name: 'Austin', currentWrestler: 'Stone Cold', balance: -100, deactivated: false, lastMatchDate: daysAgo(5) },
      ],
    });
    renderPage();

    const table = await screen.findByRole('table', { name: 'Balances' });
    const nickname = within(table).getByText('"The Great One"');
    expect(nickname).toHaveClass('wrestler-nickname');
    expect(nickname.parentElement).toHaveTextContent('"The Great One" The Rock');

    await user.type(screen.getByRole('searchbox', { name: 'Search players' }), 'great one');
    expect(within(table).getByText('Rock')).toBeInTheDocument();
    expect(within(table).queryByText('Austin')).not.toBeInTheDocument();

    await user.click(within(table).getByText('Rock'));
    const drawer = await screen.findByRole('dialog', { name: 'Rock' });
    expect(within(drawer).getByText('"The Great One"').parentElement).toHaveTextContent('"The Great One" The Rock');
  });

  it('shows only the player\'s name for a player without a wrestler, in the table and the drawer', async () => {
    const user = userEvent.setup();
    mockFinancesApi.getBalances.mockResolvedValue({
      total: 25,
      players: [{ playerId: 'p9', name: 'Rookie Ron', currentWrestler: 'Needs Wrestler', balance: 25, deactivated: false, lastMatchDate: daysAgo(1) }],
    });
    mockFinancesApi.getInventory.mockResolvedValue({ items: [] });
    renderPage();

    const table = await screen.findByRole('table', { name: 'Balances' });
    expect(within(table).getByText('Rookie Ron')).toBeInTheDocument();
    expect(table).not.toHaveTextContent('Needs Wrestler');

    await user.click(within(table).getByText('Rookie Ron'));
    const drawer = await screen.findByRole('dialog', { name: 'Rookie Ron' });
    expect(drawer).not.toHaveTextContent('Needs Wrestler');
  });

  it('shows a used item with its use date and result', async () => {
    const user = userEvent.setup();
    renderPage('/admin/finances?player=p1');

    const drawer = await screen.findByRole('dialog', { name: 'Rock' });
    await user.click(await within(drawer).findByRole('tab', { name: 'Used (1)' }));

    const item = within(drawer).getByText('Rehab', { selector: '.finance-drawer__item-name' }).closest('li') as HTMLElement;
    const usedAt = new Date('2026-11-21T15:30:00Z').toLocaleString('en', {
      year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    });
    expect(within(item).getByText('Used')).toBeInTheDocument();
    expect(within(item).getByText(usedAt)).toBeInTheDocument();
    expect(within(item).getByText('back Jan 4')).toBeInTheDocument();
  });
});
