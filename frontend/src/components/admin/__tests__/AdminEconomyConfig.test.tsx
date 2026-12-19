import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EconomySettings } from '../../../services/api/economy.api';

const { mockEconomyApi, mockUseAuth, mockUseSiteConfig } = vi.hoisted(() => ({
  mockEconomyApi: { getConfig: vi.fn(), updateConfig: vi.fn() },
  mockUseAuth: vi.fn(),
  mockUseSiteConfig: vi.fn(),
}));

vi.mock('../../../services/api/economy.api', async () => {
  const actual = await vi.importActual<typeof import('../../../services/api/economy.api')>('../../../services/api/economy.api');
  return { ...actual, economyApi: mockEconomyApi };
});
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: mockUseAuth }));
vi.mock('../../../contexts/SiteConfigContext', () => ({ useSiteConfig: mockUseSiteConfig }));

import AdminEconomyConfig from '../AdminEconomyConfig';
import { ApiError } from '../../../services/api/apiClient';

function makeSettings(overrides: Partial<EconomySettings> = {}): EconomySettings {
  return {
    currencyName: 'League Dollars',
    currencySymbol: '$',
    contractDefaults: {
      tryout: { matches: 3, perMatchPay: 100, weeklySalary: 0, winBonus: 50 },
      matches: { perMatchPay: 150, weeklySalary: 0, winBonus: 75 },
      season: { perMatchPay: 100, weeklySalary: 250, winBonus: 100 },
    },
    freeAgentWinBonus: 50,
    offerExpiryDays: 3,
    maxCounterRounds: 3,
    noShowFine: 250,
    finePresets: [{ key: 'pause-abuse', label: 'Pause abuse', amount: 100 }],
    shop: {
      injuryShield: { enabled: true, price: 300, chanceReduction: 0.5, matches: 3 },
      rehab: { enabled: true, price: 500, weeksOff: 1 },
      staminaTopUp: { enabled: true, price: 150, amount: 20 },
      simInterference: { enabled: true, price: 250, ratingBoost: 5 },
      gmInterference: { enabled: true, price: 1000 },
      attack: {
        enabled: false,
        price: 400,
        targetStaminaDamage: 25,
        attackerStaminaCost: 10,
        targetInjuryRisk: 1.5,
        attackerInjuryRisk: 0.5,
        backfireChance: 0.2,
      },
      maskedAttack: {
        enabled: false,
        price: 700,
        targetStaminaDamage: 25,
        attackerStaminaCost: 10,
        targetInjuryRisk: 1.5,
        attackerInjuryRisk: 0.5,
        backfireChance: 0.2,
        unmaskOnBackfireChance: 0.5,
      },
    },
    version: 2,
    updatedAt: '2026-11-20T10:00:00.000Z',
    updatedBy: 'gm',
    ...overrides,
  };
}

describe('AdminEconomyConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAuth.mockReturnValue({ isSuperAdmin: true });
    mockUseSiteConfig.mockReturnValue({ features: { economy: true } });
    mockEconomyApi.getConfig.mockResolvedValue({ settings: makeSettings() });
  });

  it('shows the saved settings with the shield reduction as a percentage', async () => {
    render(<AdminEconomyConfig />);

    expect(await screen.findByLabelText('Currency name')).toHaveValue('League Dollars');
    expect(screen.getByLabelText('Tryout length (matches)')).toHaveValue(3);
    expect(screen.getByLabelText('Injury chance cut (%)')).toHaveValue(50);
    expect(screen.getByLabelText('Weeks taken off the injury')).toHaveValue(1);
    expect(screen.getByLabelText('Label')).toHaveValue('Pause abuse');
  });

  it('saves the whole form with the loaded version', async () => {
    const user = userEvent.setup();
    mockEconomyApi.updateConfig.mockResolvedValue({ settings: makeSettings({ noShowFine: 400, version: 3 }) });
    render(<AdminEconomyConfig />);

    const noShow = await screen.findByLabelText('No-show fine');
    await user.clear(noShow);
    await user.type(noShow, '400');
    const shield = screen.getByLabelText('Injury chance cut (%)');
    await user.clear(shield);
    await user.type(shield, '25');
    await user.click(screen.getByRole('button', { name: 'Add fine preset' }));
    const labels = screen.getAllByLabelText('Label');
    await user.type(labels[labels.length - 1], 'Rope-break abuse');
    await user.click(screen.getByRole('button', { name: 'Save Economy Settings' }));

    await waitFor(() => expect(mockEconomyApi.updateConfig).toHaveBeenCalledTimes(1));
    const [settings, expectedVersion] = mockEconomyApi.updateConfig.mock.calls[0];
    expect(expectedVersion).toBe(2);
    expect(settings.noShowFine).toBe(400);
    expect(settings.shop.injuryShield.chanceReduction).toBe(0.25);
    expect(settings.finePresets).toEqual([
      { key: 'pause-abuse', label: 'Pause abuse', amount: 100 },
      { key: 'rope-break-abuse', label: 'Rope-break abuse', amount: 0 },
    ]);
    expect(settings).not.toHaveProperty('version');
    expect(await screen.findByText('Economy settings saved.')).toBeInTheDocument();
  });

  it('shows and saves the counter offer rounds (CTR-01)', async () => {
    const user = userEvent.setup();
    mockEconomyApi.updateConfig.mockResolvedValue({ settings: makeSettings({ maxCounterRounds: 0, version: 3 }) });
    render(<AdminEconomyConfig />);

    const rounds = await screen.findByLabelText('Counter offer rounds');
    expect(rounds).toHaveValue(3);
    await user.clear(rounds);
    await user.type(rounds, '0');
    await user.click(screen.getByRole('button', { name: 'Save Economy Settings' }));

    await waitFor(() => expect(mockEconomyApi.updateConfig).toHaveBeenCalledTimes(1));
    expect(mockEconomyApi.updateConfig.mock.calls[0][0].maxCounterRounds).toBe(0);
  });

  it('does not save while an amount is empty', async () => {
    const user = userEvent.setup();
    render(<AdminEconomyConfig />);

    await user.clear(await screen.findByLabelText('No-show fine'));
    await user.click(screen.getByRole('button', { name: 'Save Economy Settings' }));

    expect(screen.getByRole('alert')).toHaveTextContent(/whole number of 0 or more/);
    expect(mockEconomyApi.updateConfig).not.toHaveBeenCalled();
  });

  it('removes a fine preset', async () => {
    const user = userEvent.setup();
    mockEconomyApi.updateConfig.mockResolvedValue({ settings: makeSettings({ finePresets: [], version: 3 }) });
    render(<AdminEconomyConfig />);

    await user.click(await screen.findByRole('button', { name: 'Remove fine preset {{number}}' }));
    expect(screen.getByText('No fine presets yet.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save Economy Settings' }));

    await waitFor(() => expect(mockEconomyApi.updateConfig).toHaveBeenCalled());
    expect(mockEconomyApi.updateConfig.mock.calls[0][0].finePresets).toEqual([]);
  });

  it('offers a reload when someone else saved first', async () => {
    const user = userEvent.setup();
    mockEconomyApi.updateConfig.mockRejectedValue(new ApiError('Economy settings changed', 409));
    render(<AdminEconomyConfig />);

    await user.click(await screen.findByRole('button', { name: 'Save Economy Settings' }));
    expect(await screen.findByText(/Someone else saved these settings/)).toBeInTheDocument();

    mockEconomyApi.getConfig.mockResolvedValue({ settings: makeSettings({ currencyName: 'Bucks', version: 3 }) });
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(await screen.findByLabelText('Currency name')).toHaveValue('Bucks');
  });

  it('works out a season contract budget from the current terms', async () => {
    const user = userEvent.setup();
    render(<AdminEconomyConfig />);

    const budget = await screen.findByTestId('economy-budget');
    // 10 weeks x 250 + 10 matches x 100 + 5 wins x 100
    expect(within(budget).getByText('$4,000')).toBeInTheDocument();

    const salary = screen.getByLabelText('Weekly salary', { selector: '#economy-season-weeklySalary' });
    await user.clear(salary);
    await user.type(salary, '0');
    // Clearing the box removes the summary, so look it up again.
    expect(within(screen.getByTestId('economy-budget')).getByText('$1,500')).toBeInTheDocument();
  });

  it('is read-only for Moderators', async () => {
    mockUseAuth.mockReturnValue({ isSuperAdmin: false });
    render(<AdminEconomyConfig />);

    expect(await screen.findByLabelText('Currency name')).toBeDisabled();
    expect(screen.getByLabelText('No-show fine')).toBeDisabled();
    expect(screen.getByText('You can view these settings. Only Admins can change them.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save Economy Settings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add fine preset' })).not.toBeInTheDocument();
    // The budget check is not a setting, so Moderators can still use it.
    expect(screen.getByLabelText('Weeks')).toBeEnabled();
  });

  describe('attack cards (ATK-01)', () => {
    it('shows a card for each attack with its values, chances as percentages', async () => {
      render(<AdminEconomyConfig />);

      const attack = await screen.findByTestId('economy-shop-attack');
      expect(within(attack).getByText('Attack')).toBeInTheDocument();
      expect(within(attack).getByLabelText('In the shop')).not.toBeChecked();
      expect(within(attack).getByLabelText('Price')).toHaveValue(400);
      expect(within(attack).getByLabelText('Target stamina lost')).toHaveValue(25);
      expect(within(attack).getByLabelText('Attacker stamina cost')).toHaveValue(10);
      expect(within(attack).getByLabelText('Target injury risk (0-5)')).toHaveValue(1.5);
      expect(within(attack).getByLabelText('Attacker injury risk (0-5)')).toHaveValue(0.5);
      expect(within(attack).getByLabelText('Backfire chance (%)')).toHaveValue(20);
      expect(within(attack).queryByLabelText('Unmask on backfire (%)')).not.toBeInTheDocument();

      const masked = screen.getByTestId('economy-shop-maskedAttack');
      expect(within(masked).getByText('Masked attack')).toBeInTheDocument();
      expect(within(masked).getByLabelText('Price')).toHaveValue(700);
      expect(within(masked).getByLabelText('Unmask on backfire (%)')).toHaveValue(50);
    });

    it('lets an Admin switch on and tune an attack and saves it', async () => {
      const user = userEvent.setup();
      mockEconomyApi.updateConfig.mockResolvedValue({ settings: makeSettings({ version: 3 }) });
      render(<AdminEconomyConfig />);

      const masked = await screen.findByTestId('economy-shop-maskedAttack');
      await user.click(within(masked).getByLabelText('In the shop'));
      const risk = within(masked).getByLabelText('Target injury risk (0-5)');
      await user.clear(risk);
      await user.type(risk, '2.5');
      const unmask = within(masked).getByLabelText('Unmask on backfire (%)');
      await user.clear(unmask);
      await user.type(unmask, '30');
      await user.click(screen.getByRole('button', { name: 'Save Economy Settings' }));

      await waitFor(() => expect(mockEconomyApi.updateConfig).toHaveBeenCalledTimes(1));
      const [settings] = mockEconomyApi.updateConfig.mock.calls[0];
      expect(settings.shop.maskedAttack).toEqual({
        enabled: true,
        price: 700,
        targetStaminaDamage: 25,
        attackerStaminaCost: 10,
        targetInjuryRisk: 2.5,
        attackerInjuryRisk: 0.5,
        backfireChance: 0.2,
        unmaskOnBackfireChance: 0.3,
      });
      expect(settings.shop.attack.enabled).toBe(false);
    });

    it('does not save an injury risk over 5', async () => {
      const user = userEvent.setup();
      render(<AdminEconomyConfig />);

      const attack = await screen.findByTestId('economy-shop-attack');
      const risk = within(attack).getByLabelText('Attacker injury risk (0-5)');
      await user.clear(risk);
      await user.type(risk, '6');
      await user.click(screen.getByRole('button', { name: 'Save Economy Settings' }));

      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(mockEconomyApi.updateConfig).not.toHaveBeenCalled();
    });

    it('shows Moderators the attack cards read-only', async () => {
      mockUseAuth.mockReturnValue({ isSuperAdmin: false });
      render(<AdminEconomyConfig />);

      for (const key of ['attack', 'maskedAttack']) {
        const card = await screen.findByTestId(`economy-shop-${key}`);
        expect(within(card).getByLabelText('In the shop')).toBeDisabled();
        expect(within(card).getByLabelText('Price')).toBeDisabled();
        expect(within(card).getByLabelText('Backfire chance (%)')).toBeDisabled();
      }
    });
  });

  it('says when the economy feature is off', async () => {
    mockUseSiteConfig.mockReturnValue({ features: { economy: false } });
    render(<AdminEconomyConfig />);

    expect(await screen.findByText(/The economy is turned off/)).toBeInTheDocument();
  });

  it('shows a retry when the settings fail to load', async () => {
    const user = userEvent.setup();
    mockEconomyApi.getConfig.mockRejectedValueOnce(new Error('boom'));
    render(<AdminEconomyConfig />);

    expect(await screen.findByText('Could not load the economy settings.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Currency name')).toHaveValue('League Dollars');
  });
});
