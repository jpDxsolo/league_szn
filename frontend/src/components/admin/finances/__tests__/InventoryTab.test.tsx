import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../../i18n';
import type { PlayerBalanceRow } from '../../../../services/api/finances.api';

const { mockFinancesApi, mockEconomyApi } = vi.hoisted(() => ({
  mockFinancesApi: { getInventory: vi.fn(), getPurchaseSummary: vi.fn() },
  mockEconomyApi: { getCatalog: vi.fn(), getConfig: vi.fn() },
}));

vi.mock('../../../../services/api/finances.api', async () => {
  const actual = await vi.importActual<typeof import('../../../../services/api/finances.api')>('../../../../services/api/finances.api');
  return { ...actual, financesApi: mockFinancesApi };
});
vi.mock('../../../../services/api/economy.api', async () => {
  const actual = await vi.importActual<typeof import('../../../../services/api/economy.api')>('../../../../services/api/economy.api');
  return { ...actual, economyApi: mockEconomyApi };
});
vi.mock('../../../ui/Select', () => ({
  default: ({ label, value, onValueChange, options }: {
    label: string;
    value: string;
    onValueChange: (value: string) => void;
    options: { value: string; label: string }[];
  }) => (
    <select aria-label={label} value={value} onChange={(event) => onValueChange(event.target.value)}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  ),
}));

import InventoryTab from '../InventoryTab';

const players: PlayerBalanceRow[] = [
  { playerId: 'p1', name: 'Rock', currentWrestler: 'The Rock', balance: 100, deactivated: false },
  { playerId: 'p2', name: 'Austin', currentWrestler: 'Stone Cold', balance: 50, deactivated: false },
];

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.clearAllMocks();
  mockEconomyApi.getCatalog.mockResolvedValue({ currencySymbol: '$' });
  mockFinancesApi.getPurchaseSummary.mockResolvedValue({
    items: [
      { item: 'injuryShield', bought: 3, unused: 1, applied: 1, refunded: 1, spent: 400 },
      { item: 'rehab', bought: 0, unused: 0, applied: 0, refunded: 0, spent: 0 },
    ],
    totalSpent: 400,
  });
  mockFinancesApi.getInventory.mockResolvedValue({
    items: [
      {
        playerId: 'p1', playerName: 'Rock', currentWrestler: 'The Rock', itemId: 'i2', item: 'staminaTopUp',
        status: 'applied', purchasedAt: '2026-12-01T10:00:00Z', purchaseKey: 'k2', price: 100,
        appliedAt: '2026-12-02T10:00:00Z', outcome: { item: 'staminaTopUp', previousStamina: 40, stamina: 70 },
      },
      {
        playerId: 'p2', playerName: 'Austin', currentWrestler: 'Stone Cold', itemId: 'i1', item: 'injuryShield',
        status: 'unused', purchasedAt: '2026-11-30T10:00:00Z', purchaseKey: 'k1', price: 200,
      },
      {
        playerId: 'p2', playerName: 'Austin', currentWrestler: 'Stone Cold', itemId: 'i0', item: 'rehab',
        status: 'refunded', purchasedAt: '2026-11-29T10:00:00Z', purchaseKey: 'k0', price: 150,
        refundedAt: '2026-11-29T12:00:00Z',
      },
    ],
    nextCursor: 'cursor-1',
  });
});

describe('InventoryTab', () => {
  it('renders a summary card per item and the total spent', async () => {
    render(<InventoryTab players={players} />);

    const shield = await screen.findByRole('region', { name: 'Injury shield' });
    expect(within(shield).getByText('Bought').nextElementSibling).toHaveTextContent('3');
    expect(within(shield).getByText('Refunded').nextElementSibling).toHaveTextContent('1');
    expect(within(shield).getByText('Spent').nextElementSibling).toHaveTextContent('$400');
    expect(screen.getByRole('region', { name: 'Rehab' })).toBeInTheDocument();
    expect(screen.getByText('Total spent in the shop').nextElementSibling).toHaveTextContent('$400');
  });

  it('lists unused and used items by default, hiding refunds, with a link to the player', async () => {
    render(<InventoryTab players={players} />);

    const table = await screen.findByRole('table', { name: 'Inventory' });
    expect(mockFinancesApi.getInventory).toHaveBeenCalledWith(
      expect.objectContaining({ status: undefined, limit: 50 }),
      expect.anything(),
    );
    expect(within(table).getByText('Stamina 40 → 70')).toBeInTheDocument();
    expect(within(table).getByText('Unused')).toBeInTheDocument();
    expect(within(table).queryByText('Rehab')).not.toBeInTheDocument();
    expect(within(table).getByRole('link', { name: 'Rock' })).toHaveAttribute('href', '/admin/finances?player=p1');
  });

  // NICK-05d
  it('puts the owner\'s nickname in front of their wrestler', async () => {
    mockFinancesApi.getInventory.mockResolvedValue({
      items: [{
        playerId: 'p1', playerName: 'Rock', currentWrestler: 'The Rock', nickname: 'The Great One', itemId: 'i2',
        item: 'staminaTopUp', status: 'unused', purchasedAt: '2026-12-01T10:00:00Z', purchaseKey: 'k2', price: 100,
      }],
    });
    render(<InventoryTab players={players} />);

    const table = await screen.findByRole('table', { name: 'Inventory' });
    const nickname = within(table).getByText('"The Great One"');
    expect(nickname).toHaveClass('wrestler-nickname');
    expect(nickname.parentElement).toHaveTextContent('"The Great One" The Rock');
  });

  it('shows only the owner\'s name when they have no wrestler', async () => {
    mockFinancesApi.getInventory.mockResolvedValue({
      items: [{
        playerId: 'p9', playerName: 'Rookie Ron', currentWrestler: 'Needs Wrestler', itemId: 'i2',
        item: 'staminaTopUp', status: 'unused', purchasedAt: '2026-12-01T10:00:00Z', purchaseKey: 'k2', price: 100,
      }],
    });
    render(<InventoryTab players={players} />);

    const table = await screen.findByRole('table', { name: 'Inventory' });
    expect(within(table).getByRole('link', { name: 'Rookie Ron' })).toBeInTheDocument();
    expect(table).not.toHaveTextContent('Needs Wrestler');
  });

  it('sends the filters with the request', async () => {
    const user = userEvent.setup();
    render(<InventoryTab players={players} />);
    await screen.findByRole('table', { name: 'Inventory' });

    await user.selectOptions(screen.getByLabelText('Status'), 'refunded');
    await user.selectOptions(screen.getByLabelText('Item'), 'rehab');
    await user.selectOptions(screen.getByLabelText('Player'), 'p2');
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-30' } });

    await waitFor(() => expect(mockFinancesApi.getInventory).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: 'refunded', item: 'rehab', playerId: 'p2', from: '2026-11-01', to: '2026-11-30',
      }),
      expect.anything(),
    ));
    expect(mockFinancesApi.getPurchaseSummary).toHaveBeenLastCalledWith(
      { from: '2026-11-01', to: '2026-11-30' },
      expect.anything(),
    );
    const table = await screen.findByRole('table', { name: 'Inventory' });
    expect(within(table).getByText('Rehab')).toBeInTheDocument();
  });

  it('passes the cursor when loading more', async () => {
    const user = userEvent.setup();
    render(<InventoryTab players={players} />);
    await screen.findByRole('table', { name: 'Inventory' });

    mockFinancesApi.getInventory.mockResolvedValueOnce({
      items: [{
        playerId: 'p1', playerName: 'Rock', currentWrestler: 'The Rock', itemId: 'i9', item: 'simInterference',
        status: 'unused', purchasedAt: '2026-11-20T10:00:00Z', purchaseKey: 'k9', price: 300,
      }],
    });
    await user.click(screen.getByRole('button', { name: 'Show older items' }));

    expect(mockFinancesApi.getInventory).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'cursor-1' }));
    const table = screen.getByRole('table', { name: 'Inventory' });
    expect(await within(table).findByText('Sim interference')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show older items' })).not.toBeInTheDocument();
  });
});
