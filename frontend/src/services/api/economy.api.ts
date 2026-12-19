import { API_BASE_URL, fetchWithAuth } from './apiClient';

/*
 * League economy settings (ECO-01). These types mirror
 * `backend/lib/policies/economyDefaults.ts`; keep the two in step.
 */

/** Pay terms a contract offer starts from. */
export interface ContractPayTerms {
  perMatchPay: number;
  weeklySalary: number;
  winBonus: number;
}

/** A tryout runs for a fixed number of matches. */
export interface TryoutContractTerms extends ContractPayTerms {
  matches: number;
}

export const ECONOMY_CONTRACT_TYPES = ['tryout', 'matches', 'season'] as const;
export type EconomyContractType = typeof ECONOMY_CONTRACT_TYPES[number];

export interface ContractDefaults {
  tryout: TryoutContractTerms;
  matches: ContractPayTerms;
  season: ContractPayTerms;
}

/** A one-click fine a GM can hand out. */
export interface FinePreset {
  key: string;
  label: string;
  amount: number;
}

export interface InjuryShieldItem {
  enabled: boolean;
  price: number;
  /** Fraction taken off the injury chance, in [0, 1]. */
  chanceReduction: number;
  matches: number;
}

export interface RehabItem {
  enabled: boolean;
  price: number;
  weeksOff: number;
}

export interface StaminaTopUpItem {
  enabled: boolean;
  price: number;
  amount: number;
}

export interface SimInterferenceItem {
  enabled: boolean;
  price: number;
  ratingBoost: number;
}

export interface GmInterferenceItem {
  enabled: boolean;
  price: number;
}

/** An attack on another wrestler (ATK-01). Only in the shop while injuries are on. */
export interface AttackItem {
  enabled: boolean;
  price: number;
  /** Stamina the target loses, 0 to maxStamina. */
  targetStaminaDamage: number;
  /** Stamina the attacker spends, 0 to maxStamina. */
  attackerStaminaCost: number;
  /** 0 to MAX_ATTACK_INJURY_RISK. */
  targetInjuryRisk: number;
  /** 0 to MAX_ATTACK_INJURY_RISK. */
  attackerInjuryRisk: number;
  /** Chance the attack backfires, in [0, 1]. */
  backfireChance: number;
}

export interface MaskedAttackItem extends AttackItem {
  /** Chance a backfire reveals the attacker, in [0, 1]. */
  unmaskOnBackfireChance: number;
}

export interface ShopSettings {
  injuryShield: InjuryShieldItem;
  rehab: RehabItem;
  staminaTopUp: StaminaTopUpItem;
  simInterference: SimInterferenceItem;
  gmInterference: GmInterferenceItem;
  attack: AttackItem;
  maskedAttack: MaskedAttackItem;
}

export const SHOP_ITEM_KEYS = [
  'injuryShield',
  'rehab',
  'staminaTopUp',
  'simInterference',
  'gmInterference',
  'attack',
  'maskedAttack',
] as const;
export type ShopItemKey = typeof SHOP_ITEM_KEYS[number];

/** The fields a GM edits. */
export interface EconomySettingsInput {
  currencyName: string;
  currencySymbol: string;
  contractDefaults: ContractDefaults;
  freeAgentWinBonus: number;
  offerExpiryDays: number;
  /** CTR-01: counter offers allowed per negotiation; 0 turns counters off. */
  maxCounterRounds: number;
  noShowFine: number;
  finePresets: FinePreset[];
  shop: ShopSettings;
}

export interface EconomySettings extends EconomySettingsInput {
  /** 0 until a GM first saves; each save adds 1. */
  version: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

/** Highest amount the API accepts. Mirrors `MAX_ECONOMY_AMOUNT`. */
export const MAX_ECONOMY_AMOUNT = 1_000_000;
/** Mirrors `MAX_FINE_PRESETS`. */
export const MAX_FINE_PRESETS = 50;
/** Mirrors `MAX_ATTACK_INJURY_RISK`. */
export const MAX_ATTACK_INJURY_RISK = 5;
/** Mirrors `MAX_COUNTER_ROUNDS` (CTR-01). */
export const MAX_COUNTER_ROUNDS = 10;

export type CatalogItem = ShopSettings[ShopItemKey] & { key: ShopItemKey };

export interface EconomyCatalog {
  currencyName: string;
  currencySymbol: string;
  version: number;
  /** Enabled shop items only. */
  items: CatalogItem[];
}

export const economyApi = {
  /** GET /admin/economy-config (Admin and Moderator). */
  getConfig: async (signal?: AbortSignal): Promise<{ settings: EconomySettings }> => {
    return fetchWithAuth(`${API_BASE_URL}/admin/economy-config`, {}, signal);
  },

  /**
   * PUT /admin/economy-config (Admin only). `settings` may be partial;
   * `finePresets` replaces the whole list. With `expectedVersion`, a save over
   * a newer version fails with a 409.
   */
  updateConfig: async (
    settings: Partial<EconomySettingsInput>,
    expectedVersion?: number,
  ): Promise<{ settings: EconomySettings }> => {
    return fetchWithAuth(`${API_BASE_URL}/admin/economy-config`, {
      method: 'PUT',
      body: JSON.stringify({ settings, expectedVersion }),
    });
  },

  /** GET /economy/catalog (public): enabled shop items and prices. */
  getCatalog: async (signal?: AbortSignal): Promise<EconomyCatalog> => {
    return fetchWithAuth(`${API_BASE_URL}/economy/catalog`, {}, signal);
  },
};
