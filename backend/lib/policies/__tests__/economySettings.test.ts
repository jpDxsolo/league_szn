import { describe, it, expect } from 'vitest';
import {
  DEFAULT_ECONOMY_SETTINGS,
  ECONOMY_SETTINGS_VERSIONS_KEPT,
  appendEconomyVersion,
  deepMergeSettings,
  mergeEconomySettings,
  toEconomySettingsInput,
  type EconomySettings,
  type EconomySettingsInput,
} from '../economyDefaults';
import { MAX_COUNTER_ROUNDS, MAX_ECONOMY_AMOUNT, validateEconomySettings } from '../economySettingsValidation';

function defaultsInput(): EconomySettingsInput {
  return toEconomySettingsInput(DEFAULT_ECONOMY_SETTINGS);
}

/** The validation error for the defaults with `patch` merged in. */
function errorFor(patch: unknown): string | undefined {
  const result = validateEconomySettings(deepMergeSettings(defaultsInput(), patch));
  return result.ok ? undefined : result.error;
}

describe('economy defaults', () => {
  it('match the ticket placeholders', () => {
    expect(DEFAULT_ECONOMY_SETTINGS.currencyName).toBe('League Dollars');
    expect(DEFAULT_ECONOMY_SETTINGS.currencySymbol).toBe('$');
    expect(DEFAULT_ECONOMY_SETTINGS.contractDefaults.tryout.matches).toBe(3);
    expect(DEFAULT_ECONOMY_SETTINGS.contractDefaults.tryout.weeklySalary).toBe(0);
    expect(DEFAULT_ECONOMY_SETTINGS.offerExpiryDays).toBe(3);
    expect(DEFAULT_ECONOMY_SETTINGS.maxCounterRounds).toBe(3);
    expect(DEFAULT_ECONOMY_SETTINGS.shop.rehab.weeksOff).toBe(1);
    expect(DEFAULT_ECONOMY_SETTINGS.version).toBe(0);
  });

  it('pass their own validation', () => {
    expect(validateEconomySettings(defaultsInput())).toEqual({ ok: true, settings: defaultsInput() });
  });

  it('have both attacks switched off with the ATK-01 values', () => {
    const shared = {
      enabled: false,
      targetStaminaDamage: 25,
      attackerStaminaCost: 10,
      targetInjuryRisk: 1.5,
      attackerInjuryRisk: 0.5,
      backfireChance: 0.2,
    };
    expect(DEFAULT_ECONOMY_SETTINGS.shop.attack).toEqual({ ...shared, price: 400 });
    expect(DEFAULT_ECONOMY_SETTINGS.shop.maskedAttack).toEqual({ ...shared, price: 700, unmaskOnBackfireChance: 0.5 });
  });
});

describe('mergeEconomySettings', () => {
  it('returns the defaults when nothing is stored', () => {
    expect(mergeEconomySettings(undefined)).toEqual(DEFAULT_ECONOMY_SETTINGS);
  });

  it('fills fields a stored row predates, key by key in nested objects', () => {
    const stored = { currencyName: 'Bucks', shop: { rehab: { price: 9 } } } as unknown as Partial<EconomySettings>;
    const merged = mergeEconomySettings(stored);
    expect(merged.currencyName).toBe('Bucks');
    expect(merged.shop.rehab).toEqual({ enabled: true, price: 9, weeksOff: 1 });
    expect(merged.shop.injuryShield).toEqual(DEFAULT_ECONOMY_SETTINGS.shop.injuryShield);
  });

  it('loads settings saved before the attacks existed, with the attack defaults filled in', () => {
    const { attack: _attack, maskedAttack: _masked, ...oldShop } = structuredClone(DEFAULT_ECONOMY_SETTINGS.shop);
    const stored = { ...structuredClone(DEFAULT_ECONOMY_SETTINGS), version: 4, shop: { ...oldShop, rehab: { ...oldShop.rehab, price: 9 } } };
    const merged = mergeEconomySettings(stored as unknown as Partial<EconomySettings>);
    expect(merged.shop.rehab.price).toBe(9);
    expect(merged.shop.attack).toEqual(DEFAULT_ECONOMY_SETTINGS.shop.attack);
    expect(merged.shop.maskedAttack).toEqual(DEFAULT_ECONOMY_SETTINGS.shop.maskedAttack);
    expect(validateEconomySettings(toEconomySettingsInput(merged)).ok).toBe(true);
  });

  it('replaces arrays rather than merging them', () => {
    const merged = mergeEconomySettings({ finePresets: [{ key: 'late', label: 'Late', amount: 5 }] });
    expect(merged.finePresets).toEqual([{ key: 'late', label: 'Late', amount: 5 }]);
  });

  it('never hands out the shared defaults object', () => {
    const merged = mergeEconomySettings(undefined);
    merged.shop.rehab.price = 1;
    merged.finePresets.push({ key: 'x', label: 'X', amount: 1 });
    expect(DEFAULT_ECONOMY_SETTINGS.shop.rehab.price).toBe(500);
    expect(DEFAULT_ECONOMY_SETTINGS.finePresets).toHaveLength(3);
  });
});

describe('validateEconomySettings', () => {
  it.each([
    ['a negative amount', { noShowFine: -1 }, 'noShowFine must be a non-negative integer'],
    ['a fractional amount', { freeAgentWinBonus: 10.5 }, 'freeAgentWinBonus must be a non-negative integer'],
    ['an amount as a string', { shop: { rehab: { price: '10' } } }, 'shop.rehab.price must be a non-negative integer'],
    ['an amount over the cap', { noShowFine: MAX_ECONOMY_AMOUNT + 1 }, `max ${MAX_ECONOMY_AMOUNT}`],
    ['negative contract pay', { contractDefaults: { season: { weeklySalary: -5 } } }, 'contractDefaults.season.weeklySalary'],
    ['a negative preset amount', { finePresets: [{ key: 'a', label: 'A', amount: -1 }] }, 'finePresets[0].amount'],
    ['a zero-match tryout', { contractDefaults: { tryout: { matches: 0 } } }, 'contractDefaults.tryout.matches must be an integer of at least 1'],
    ['a zero-day offer expiry', { offerExpiryDays: 0 }, 'offerExpiryDays must be an integer of at least 1'],
    ['negative counter rounds', { maxCounterRounds: -1 }, `maxCounterRounds must be an integer from 0 to ${MAX_COUNTER_ROUNDS}`],
    ['too many counter rounds', { maxCounterRounds: MAX_COUNTER_ROUNDS + 1 }, 'maxCounterRounds must be an integer'],
    ['fractional counter rounds', { maxCounterRounds: 1.5 }, 'maxCounterRounds must be an integer'],
  ])('rejects %s', (_label, patch, message) => {
    expect(errorFor(patch)).toContain(message);
  });

  it('accepts 0 counter rounds (counters off) up to the cap', () => {
    expect(errorFor({ maxCounterRounds: 0 })).toBeUndefined();
    expect(errorFor({ maxCounterRounds: MAX_COUNTER_ROUNDS })).toBeUndefined();
  });

  it('fills maxCounterRounds for a stored row saved before CTR-01', () => {
    const stored = { ...defaultsInput() } as Partial<EconomySettings>;
    delete stored.maxCounterRounds;
    expect(mergeEconomySettings(stored).maxCounterRounds).toBe(3);
  });

  it('accepts zero amounts', () => {
    expect(errorFor({ noShowFine: 0, shop: { gmInterference: { price: 0 } } })).toBeUndefined();
  });

  it('rejects fine presets with duplicate keys', () => {
    const presets = [
      { key: 'spam', label: 'Spam', amount: 10 },
      { key: 'spam', label: 'Spam again', amount: 20 },
    ];
    expect(errorFor({ finePresets: presets })).toContain('finePresets keys must be unique');
  });

  it('compares preset keys after trimming', () => {
    const presets = [
      { key: 'spam', label: 'Spam', amount: 10 },
      { key: ' spam ', label: 'Spam again', amount: 20 },
    ];
    expect(errorFor({ finePresets: presets })).toContain('unique');
  });

  it('rejects a preset with a blank label or a missing field', () => {
    expect(errorFor({ finePresets: [{ key: 'a', label: '  ', amount: 1 }] })).toContain('finePresets[0].label');
    expect(errorFor({ finePresets: [{ key: 'a', amount: 1 }] })).toContain('finePresets[0].label is required');
  });

  it.each([-0.1, 1.01, Number.NaN])('rejects a shield reduction of %s', (reduction) => {
    expect(errorFor({ shop: { injuryShield: { chanceReduction: reduction } } })).toContain(
      'shop.injuryShield.chanceReduction must be a number between 0 and 1',
    );
  });

  it.each([0, 0.35, 1])('accepts a shield reduction of %s', (reduction) => {
    expect(errorFor({ shop: { injuryShield: { chanceReduction: reduction } } })).toBeUndefined();
  });

  it('rejects unknown keys at any level', () => {
    expect(errorFor({ bonusPool: 5 })).toBe('Unknown setting: settings.bonusPool');
    expect(errorFor({ shop: { jetpack: { price: 1 } } })).toBe('Unknown setting: shop.jetpack');
    expect(errorFor({ shop: { rehab: { weeksOn: 1 } } })).toBe('Unknown setting: shop.rehab.weeksOn');
  });

  it('rejects a non-boolean enabled flag and a blank currency name', () => {
    expect(errorFor({ shop: { staminaTopUp: { enabled: 'yes' } } })).toContain('shop.staminaTopUp.enabled must be a boolean');
    expect(errorFor({ currencyName: '' })).toContain('currencyName must be a non-empty string');
  });

  describe('attacks (ATK-01)', () => {
    it.each([
      ['a price over the cap', { attack: { price: MAX_ECONOMY_AMOUNT + 1 } }, 'shop.attack.price'],
      ['negative stamina damage', { attack: { targetStaminaDamage: -1 } }, 'shop.attack.targetStaminaDamage must be an integer from 0 to 100'],
      ['stamina damage over maxStamina', { maskedAttack: { targetStaminaDamage: 101 } }, 'shop.maskedAttack.targetStaminaDamage'],
      ['a stamina cost over maxStamina', { attack: { attackerStaminaCost: 101 } }, 'shop.attack.attackerStaminaCost'],
      ['a target risk over 5', { attack: { targetInjuryRisk: 5.1 } }, 'shop.attack.targetInjuryRisk must be a number from 0 to 5'],
      ['a negative attacker risk', { maskedAttack: { attackerInjuryRisk: -0.5 } }, 'shop.maskedAttack.attackerInjuryRisk'],
      ['a backfire chance over 1', { attack: { backfireChance: 1.2 } }, 'shop.attack.backfireChance must be a number between 0 and 1'],
      ['a negative unmask chance', { maskedAttack: { unmaskOnBackfireChance: -0.1 } }, 'shop.maskedAttack.unmaskOnBackfireChance'],
    ])('rejects %s', (_label, shopPatch, message) => {
      expect(errorFor({ shop: shopPatch })).toContain(message);
    });

    it('accepts the edges of every range', () => {
      const edges = {
        targetStaminaDamage: 100,
        attackerStaminaCost: 0,
        targetInjuryRisk: 5,
        attackerInjuryRisk: 0,
        backfireChance: 1,
      };
      expect(errorFor({ shop: { attack: edges, maskedAttack: { ...edges, unmaskOnBackfireChance: 0 } } })).toBeUndefined();
    });

    it('checks stamina against the league maxStamina it is given', () => {
      const settings = deepMergeSettings(defaultsInput(), { shop: { attack: { targetStaminaDamage: 150 } } });
      expect(validateEconomySettings(settings).ok).toBe(false);
      expect(validateEconomySettings(settings, { maxStamina: 200 }).ok).toBe(true);
    });

    it('rejects unmaskOnBackfireChance on the plain attack', () => {
      expect(errorFor({ shop: { attack: { unmaskOnBackfireChance: 0.5 } } })).toBe(
        'Unknown setting: shop.attack.unmaskOnBackfireChance',
      );
    });
  });

  it('trims text fields in the returned settings', () => {
    const result = validateEconomySettings(deepMergeSettings(defaultsInput(), { currencyName: '  Bucks ' }));
    expect(result.ok && result.settings.currencyName).toBe('Bucks');
  });
});

describe('appendEconomyVersion', () => {
  it('starts at version 1 and stamps who saved it', () => {
    const [saved] = appendEconomyVersion([], defaultsInput(), 'gm1', '2026-11-24T00:00:00.000Z');
    expect(saved).toMatchObject({ version: 1, updatedBy: 'gm1', updatedAt: '2026-11-24T00:00:00.000Z' });
  });

  it('bumps the version on each save and keeps only the newest versions', () => {
    let versions: EconomySettings[] = [];
    for (let save = 1; save <= ECONOMY_SETTINGS_VERSIONS_KEPT + 5; save += 1) {
      versions = appendEconomyVersion(versions, { ...defaultsInput(), noShowFine: save }, 'gm', `t${save}`);
    }
    expect(versions).toHaveLength(ECONOMY_SETTINGS_VERSIONS_KEPT);
    expect(versions[0]).toMatchObject({ version: ECONOMY_SETTINGS_VERSIONS_KEPT + 5, noShowFine: ECONOMY_SETTINGS_VERSIONS_KEPT + 5 });
    expect(versions[versions.length - 1].version).toBe(6);
  });
});
