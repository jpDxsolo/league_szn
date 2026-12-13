import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../i18n';
import type { EconomyCatalog } from '../../../services/api/economy.api';
import type { InventoryItem, MyInventory, PurchasableItem, PurchaseOutcome } from '../../../services/api/shop.api';
import type { Match } from '../../../types';

const { mockEconomyApi, mockInventoryApi, mockMatchesApi, mockPlayersApi, mockProfileApi, mockInjuriesApi } = vi.hoisted(() => ({
  mockEconomyApi: { getCatalog: vi.fn() },
  mockInventoryApi: { getMine: vi.fn(), apply: vi.fn() },
  mockMatchesApi: { getAll: vi.fn() },
  mockPlayersApi: { getDirectory: vi.fn() },
  mockProfileApi: { getMyProfile: vi.fn() },
  mockInjuriesApi: { getPlayerCondition: vi.fn() },
}));

vi.mock('../../../services/api/economy.api', async () => {
  const actual = await vi.importActual<typeof import('../../../services/api/economy.api')>('../../../services/api/economy.api');
  return { ...actual, economyApi: mockEconomyApi };
});
vi.mock('../../../services/api/shop.api', async () => {
  const actual = await vi.importActual<typeof import('../../../services/api/shop.api')>('../../../services/api/shop.api');
  return { ...actual, inventoryApi: mockInventoryApi };
});
vi.mock('../../../services/api', async () => {
  const actual = await vi.importActual<typeof import('../../../services/api')>('../../../services/api');
  return {
    ...actual,
    matchesApi: mockMatchesApi,
    playersApi: mockPlayersApi,
    profileApi: mockProfileApi,
    injuriesApi: mockInjuriesApi,
  };
});

vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: null }) }));

import Inventory from '../Inventory';
import NavCountBadge from '../../shell/NavCountBadge';
import { setInventoryCount } from '../../../hooks/useInventoryCount';
import { ApiError } from '../../../services/api/apiClient';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const catalog: EconomyCatalog = {
  currencyName: 'League Dollars',
  currencySymbol: '$',
  version: 1,
  items: [
    { key: 'injuryShield', enabled: true, price: 300, chanceReduction: 0.5, matches: 3 },
    { key: 'rehab', enabled: true, price: 500, weeksOff: 1 },
    { key: 'staminaTopUp', enabled: true, price: 150, amount: 20 },
    { key: 'simInterference', enabled: true, price: 250, ratingBoost: 5 },
    { key: 'gmInterference', enabled: true, price: 1000 },
  ],
};

const scheduled: Match = {
  matchId: 'm1',
  date: '2026-12-01T20:00:00Z',
  matchFormat: 'singles',
  participants: ['me', 'rival'],
  isChampionship: false,
  status: 'scheduled',
  createdAt: '2026-11-01T00:00:00Z',
  userHasRated: false,
  userRating: null,
};

const unusedItem = (item: PurchasableItem): InventoryItem => ({
  playerId: 'me',
  itemId: `i-${item}`,
  item,
  status: 'unused',
  purchasedAt: '2026-11-20T12:00:00Z',
  purchaseKey: `shop#${item}#me#r1`,
  price: 100,
});

const appliedItem = (item: PurchasableItem, outcome: PurchaseOutcome): InventoryItem => ({
  ...unusedItem(item),
  status: 'applied',
  appliedAt: '2026-11-25T12:00:00Z',
  outcome,
});

const inventory = (overrides: Partial<MyInventory> = {}): MyInventory => ({
  unused: [],
  applied: [],
  activeEffects: { injuryShields: [], simBoosts: [] },
  ...overrides,
});

interface ProfileSetup {
  stamina?: number;
  injuredWeeks?: number;
}

function setProfile({ stamina = 55, injuredWeeks }: ProfileSetup = {}) {
  mockProfileApi.getMyProfile.mockResolvedValue({
    playerId: 'me',
    name: 'Me',
    effects: [],
    stamina,
    currentInjury: injuredWeeks === undefined ? undefined : {
      injuryId: 'inj1',
      startedAt: '2026-11-01T00:00:00Z',
      returnsAt: new Date(Date.now() + injuredWeeks * WEEK_MS - 60_000).toISOString(),
      severity: 'major',
      weeks: injuredWeeks,
    },
  });
}

const unusedCard = (name: string) =>
  within(screen.getByRole('list', { name: 'Unused' })).getByRole('heading', { name }).closest('li') as HTMLElement;

describe('Inventory', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    vi.clearAllMocks();
    setInventoryCount(0);
    mockEconomyApi.getCatalog.mockResolvedValue(catalog);
    mockMatchesApi.getAll.mockResolvedValue([scheduled]);
    mockPlayersApi.getDirectory.mockResolvedValue([
      { playerId: 'me', name: 'Me', currentWrestler: null },
      { playerId: 'rival', name: 'Rival', currentWrestler: null },
    ]);
    mockInjuriesApi.getPlayerCondition.mockResolvedValue({ playerId: 'me', stamina: 55, maxStamina: 100 });
    mockInventoryApi.getMine.mockResolvedValue(inventory());
    setProfile();
  });

  it('shows the empty state with nothing bought and nothing used', async () => {
    render(<Inventory />);

    expect(await screen.findByRole('status', { name: 'Nothing waiting to be used.' })).toBeInTheDocument();
    expect(screen.getByText('Items you buy in the shop land here.')).toBeInTheDocument();
    expect(screen.getByText('You haven\'t used any items yet.')).toBeInTheDocument();
    expect(screen.getByText('Not injured')).toBeInTheDocument();
    expect(screen.getByText('55 / 100')).toBeInTheDocument();
  });

  it('lists unused items with what they do and when they were bought', async () => {
    mockInventoryApi.getMine.mockResolvedValue(inventory({ unused: [unusedItem('injuryShield')] }));
    render(<Inventory />);

    await screen.findByRole('list', { name: 'Unused' });
    const shield = unusedCard('Injury shield');
    expect(within(shield).getByText('Cuts your injury chance by 50% for your next 3 matches.')).toBeInTheDocument();
    expect(within(shield).getByText(/^Bought /)).toBeInTheDocument();
    expect(within(shield).getByRole('button', { name: 'Use Injury shield' })).toBeEnabled();
  });

  it('disables Use and says why when an item can\'t be used now', async () => {
    setProfile({ stamina: 100 });
    mockInventoryApi.getMine.mockResolvedValue(inventory({
      unused: [unusedItem('rehab'), unusedItem('staminaTopUp'), unusedItem('injuryShield')],
    }));
    mockInjuriesApi.getPlayerCondition.mockResolvedValue({ playerId: 'me', stamina: 100, maxStamina: 100 });
    render(<Inventory />);

    await screen.findByRole('list', { name: 'Unused' });
    expect(within(unusedCard('Rehab')).getByText('You\'re not injured.')).toBeInTheDocument();
    expect(within(unusedCard('Rehab')).getByRole('button', { name: 'Use Rehab' })).toBeDisabled();
    expect(within(unusedCard('Stamina top-up')).getByText('Stamina is full.')).toBeInTheDocument();
    expect(within(unusedCard('Stamina top-up')).getByRole('button', { name: 'Use Stamina top-up' })).toBeDisabled();
    expect(within(unusedCard('Injury shield')).getByRole('button', { name: 'Use Injury shield' })).toBeEnabled();
  });

  it('treats a player with no stored stamina as full when the condition can\'t load', async () => {
    mockProfileApi.getMyProfile.mockResolvedValue({ playerId: 'me', name: 'Me', effects: [] });
    mockInjuriesApi.getPlayerCondition.mockRejectedValue(new Error('off'));
    mockInventoryApi.getMine.mockResolvedValue(inventory({ unused: [unusedItem('staminaTopUp')] }));
    render(<Inventory />);

    await screen.findByRole('list', { name: 'Unused' });
    expect(within(unusedCard('Stamina top-up')).getByRole('button', { name: 'Use Stamina top-up' })).toBeDisabled();
  });

  describe('use flow', () => {
    async function useItem(item: PurchasableItem, name: string, outcome: PurchaseOutcome) {
      const user = userEvent.setup();
      mockInventoryApi.getMine.mockResolvedValue(inventory({ unused: [unusedItem(item)] }));
      mockInventoryApi.apply.mockResolvedValue({ item: appliedItem(item, outcome), outcome });
      render(<Inventory />);

      await user.click(await screen.findByRole('button', { name: `Use ${name}` }));
      const confirm = await screen.findByRole('dialog', { name: `Use ${name}?` });
      await user.click(within(confirm).getByRole('button', { name: 'Use it' }));
      return screen.findByRole('dialog', { name: `${name} used` });
    }

    it('uses an injury shield', async () => {
      const result = await useItem('injuryShield', 'Injury shield', { item: 'injuryShield', matchesLeft: 3, reduction: 0.5 });

      expect(mockInventoryApi.apply).toHaveBeenCalledWith('i-injuryShield', undefined);
      expect(within(result).getByText('Active for your next 3 matches')).toBeInTheDocument();
      expect(within(result).getByText('Your injury chance is 50% lower while it lasts.')).toBeInTheDocument();
    });

    it('uses rehab and shows the new and old return dates', async () => {
      setProfile({ injuredWeeks: 3 });
      const result = await useItem('rehab', 'Rehab', {
        item: 'rehab',
        previousReturnsAt: '2027-01-11T12:00:00Z',
        returnsAt: '2027-01-04T12:00:00Z',
        healed: false,
      });

      expect(mockInventoryApi.apply).toHaveBeenCalledWith('i-rehab', undefined);
      expect(within(result).getByText('Back Jan 4, was Jan 11')).toBeInTheDocument();
    });

    it('says fully healed when rehab ends the injury', async () => {
      setProfile({ injuredWeeks: 2 });
      const result = await useItem('rehab', 'Rehab', {
        item: 'rehab',
        previousReturnsAt: '2027-01-11T12:00:00Z',
        returnsAt: '2026-12-13T12:00:00Z',
        healed: true,
      });

      expect(within(result).getByText('Fully healed')).toBeInTheDocument();
    });

    it('uses a stamina top-up and shows before, after and a bar', async () => {
      const result = await useItem('staminaTopUp', 'Stamina top-up', { item: 'staminaTopUp', previousStamina: 55, stamina: 75 });

      expect(mockInventoryApi.apply).toHaveBeenCalledWith('i-staminaTopUp', undefined);
      expect(within(result).getByText('55 → 75')).toBeInTheDocument();
      expect(within(result).getByRole('progressbar', { name: 'Stamina 75 of 100' })).toHaveAttribute('value', '75');
    });

    it('uses sim interference on the picked upcoming match', async () => {
      const user = userEvent.setup();
      const outcome: PurchaseOutcome = { item: 'simInterference', matchId: 'm1', ratingBoost: 5 };
      mockInventoryApi.getMine.mockResolvedValue(inventory({ unused: [unusedItem('simInterference')] }));
      mockInventoryApi.apply.mockResolvedValue({ item: appliedItem('simInterference', outcome), outcome });
      render(<Inventory />);

      await user.click(await screen.findByRole('button', { name: 'Use Sim interference' }));
      const confirm = await screen.findByRole('dialog', { name: 'Use Sim interference?' });
      expect(within(confirm).getByRole('combobox', { name: 'Match' })).toHaveTextContent('vs Rival');
      await user.click(within(confirm).getByRole('button', { name: 'Use it' }));

      expect(mockInventoryApi.apply).toHaveBeenCalledWith('i-simInterference', 'm1');
      const result = await screen.findByRole('dialog', { name: 'Sim interference used' });
      expect(within(result).getByText(/^\+5% rating for .+ vs Rival$/)).toBeInTheDocument();
    });

    it('shows a server refusal in the confirm dialog and keeps the item', async () => {
      const user = userEvent.setup();
      mockInventoryApi.getMine.mockResolvedValue(inventory({ unused: [unusedItem('staminaTopUp')] }));
      mockInventoryApi.apply.mockRejectedValue(new ApiError('server text', 409, { code: 'STAMINA_FULL' }));
      render(<Inventory />);

      await user.click(await screen.findByRole('button', { name: 'Use Stamina top-up' }));
      const confirm = await screen.findByRole('dialog', { name: 'Use Stamina top-up?' });
      await user.click(within(confirm).getByRole('button', { name: 'Use it' }));

      expect(await within(confirm).findByRole('alert')).toHaveTextContent('Your stamina is already full.');
      expect(screen.queryByRole('dialog', { name: 'Stamina top-up used' })).not.toBeInTheDocument();
    });
  });

  it('moves a used shield to Active now and History', async () => {
    const user = userEvent.setup();
    const outcome: PurchaseOutcome = { item: 'injuryShield', matchesLeft: 3, reduction: 0.5 };
    mockInventoryApi.getMine.mockResolvedValueOnce(inventory({ unused: [unusedItem('injuryShield')] }));
    mockInventoryApi.apply.mockResolvedValue({ item: appliedItem('injuryShield', outcome), outcome });
    render(<Inventory />);

    await user.click(await screen.findByRole('button', { name: 'Use Injury shield' }));
    mockInventoryApi.getMine.mockResolvedValue(inventory({
      applied: [appliedItem('injuryShield', outcome)],
      activeEffects: {
        injuryShields: [{
          effectId: 'e1', kind: 'injuryShield', reduction: 0.5, matchesLeft: 3,
          purchasedAt: '2026-11-20T12:00:00Z', purchaseKey: 'shop#injuryShield#me#r1',
        }],
        simBoosts: [],
      },
    }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Use Injury shield?' })).getByRole('button', { name: 'Use it' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Injury shield used' })).getByRole('button', { name: 'Done' }));

    const history = await screen.findByRole('list', { name: 'History' });
    const row = within(history).getByText('Injury shield').closest('li') as HTMLElement;
    expect(within(row).getByText(/^Used /)).toBeInTheDocument();
    expect(within(row).getByText('Active for your next 3 matches')).toBeInTheDocument();
    const active = screen.getByRole('list', { name: 'Active now' });
    expect(within(active).getByText('3 matches left, 50% lower injury chance')).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Nothing waiting to be used.' })).toBeInTheDocument();
  });

  it('brings the nav badge down after a use, and hides it at 0', async () => {
    const user = userEvent.setup();
    const outcome: PurchaseOutcome = { item: 'injuryShield', matchesLeft: 3, reduction: 0.5 };
    mockProfileApi.getMyProfile.mockResolvedValue({ playerId: 'me', name: 'Me', effects: [], stamina: 55, unusedInventoryCount: 1 });
    mockInventoryApi.getMine.mockResolvedValue(inventory({ unused: [unusedItem('injuryShield')] }));
    mockInventoryApi.apply.mockResolvedValue({ item: appliedItem('injuryShield', outcome), outcome });
    render(<><Inventory /><NavCountBadge badgeKey="unusedInventory" /></>);

    expect(await screen.findByTestId('nav-count-badge')).toHaveTextContent('1');
    await user.click(screen.getByRole('button', { name: 'Use Injury shield' }));
    mockProfileApi.getMyProfile.mockResolvedValue({ playerId: 'me', name: 'Me', effects: [], stamina: 55, unusedInventoryCount: 0 });
    await user.click(within(await screen.findByRole('dialog', { name: 'Use Injury shield?' })).getByRole('button', { name: 'Use it' }));

    await screen.findByRole('dialog', { name: 'Injury shield used' });
    await waitFor(() => expect(screen.queryByTestId('nav-count-badge')).not.toBeInTheDocument());
  });

  it('shows sim boosts on upcoming matches under Active now', async () => {
    mockInventoryApi.getMine.mockResolvedValue(inventory({
      activeEffects: {
        injuryShields: [],
        simBoosts: [{ playerId: 'me', boost: 5, purchasedAt: '2026-11-20T12:00:00Z', purchaseKey: 'k', matchId: 'm1', matchDate: scheduled.date }],
      },
    }));
    setProfile({ injuredWeeks: 3 });
    render(<Inventory />);

    const active = await screen.findByRole('list', { name: 'Active now' });
    expect(within(active).getByText(/^\+5% rating for .+ vs Rival$/)).toBeInTheDocument();
    expect(within(active).getByText(/^Out until /)).toBeInTheDocument();
  });
});
