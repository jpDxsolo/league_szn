import { API_BASE_URL, fetchWithAuth } from './apiClient';
import type { ShopItemKey } from './economy.api';

/*
 * Shop and GM interference (ECO-08, ECO-09). Types mirror
 * `backend/functions/shop/purchase.ts`, `gmInterference.ts` and
 * `backend/lib/repositories/gmInterference.ts`; keep them in step.
 */

/** Items bought through POST /shop/purchase. GM interference has its own route. */
export type PurchasableItem = Exclude<ShopItemKey, 'gmInterference'>;

/** Why the server refused a purchase or a GM interference request (409 `code`). */
export const SHOP_REFUSAL_CODES = [
  'ITEM_DISABLED',
  'IN_DEBT',
  'INSUFFICIENT_FUNDS',
  'SHIELD_ACTIVE',
  'NO_ACTIVE_INJURY',
  'INJURY_TOO_SHORT',
  'MATCH_NOT_SCHEDULED',
  'NOT_IN_MATCH',
  'BOOST_ALREADY_BOUGHT',
  'REQUEST_PENDING',
  'ALREADY_RESOLVED',
  'OWN_REQUEST',
  // SHOP-03: refusals when using an inventory item
  'STAMINA_FULL',
  'ITEM_ALREADY_USED',
] as const;
export type ShopRefusalCode = typeof SHOP_REFUSAL_CODES[number];

export function isShopRefusalCode(value: unknown): value is ShopRefusalCode {
  return typeof value === 'string' && (SHOP_REFUSAL_CODES as readonly string[]).includes(value);
}

/** Ledger entry as the API returns it (ECO-02). */
export interface ShopLedgerEntry {
  playerId: string;
  entryId: string;
  createdAt: string;
  kind: string;
  amount: number;
  balanceAfter: number;
  refType?: string;
  refId?: string;
  note?: string;
}

interface PlayerEffectBase {
  effectId: string;
  purchasedAt: string;
  purchaseKey: string;
}

export interface InjuryShieldEffect extends PlayerEffectBase {
  kind: 'injuryShield';
  reduction: number;
  matchesLeft: number;
}

export interface RehabEffect extends PlayerEffectBase {
  kind: 'rehab';
  weeksOff: number;
}

export interface StaminaTopUpEffect extends PlayerEffectBase {
  kind: 'staminaTopUp';
  amount: number;
}

export type PlayerEffect = InjuryShieldEffect | RehabEffect | StaminaTopUpEffect;

/** Money fields `GET /players/me` adds for the player themselves. */
export interface OwnEconomyFields {
  balance?: number;
  effects?: PlayerEffect[];
  /** SHOP-02: items waiting in the inventory, for the nav badge. */
  unusedInventoryCount?: number;
}

/*
 * Inventory (SHOP-01, SHOP-02). Mirrors `InventoryItem` in
 * `backend/lib/repositories/types.ts` and `backend/functions/shop/getMyInventory.ts`.
 */
export type InventoryItemStatus = 'unused' | 'applied' | 'refunded';

/** What using an item did, keyed by `item`. */
export type PurchaseOutcome =
  | { item: 'rehab'; previousReturnsAt: string; returnsAt: string; healed: boolean }
  | { item: 'staminaTopUp'; previousStamina: number; stamina: number }
  | { item: 'injuryShield'; matchesLeft: number; reduction: number }
  | { item: 'simInterference'; matchId: string; ratingBoost: number };

export interface InventoryItem {
  playerId: string;
  itemId: string;
  item: PurchasableItem;
  status: InventoryItemStatus;
  purchasedAt: string;
  purchaseKey: string;
  price: number;
  appliedAt?: string;
  appliedTarget?: string;
  outcome?: PurchaseOutcome;
  refundedAt?: string;
}

/** A sim boost the player has on an upcoming match. */
export interface ActiveSimBoost {
  playerId: string;
  boost: number;
  purchasedAt: string;
  purchaseKey: string;
  matchId: string;
  matchDate: string;
}

export interface MyInventory {
  /** Waiting to be used, newest purchase first. */
  unused: InventoryItem[];
  /** Used, newest use first (latest 50). */
  applied: InventoryItem[];
  activeEffects: {
    injuryShields: InjuryShieldEffect[];
    simBoosts: ActiveSimBoost[];
  };
}

/** SHOP-03: `POST /inventory/{itemId}/apply`. Mirrors `ApplyInventoryItemResult` in `applyInventoryItem.ts`. */
export interface ApplyInventoryItemResult {
  /** The item, now `applied`. */
  item: InventoryItem;
  outcome: PurchaseOutcome;
}

/** SHOP-02: a purchase adds an unused inventory item; nothing applies yet. */
export interface PurchaseResult {
  balance: number;
  item: InventoryItem;
  unusedCount: number;
  entry: ShopLedgerEntry;
  alreadyApplied: boolean;
}

export type GmInterferenceOutcome = 'delivered' | 'partial' | 'taken' | 'refunded';
export type GmInterferenceStatus = 'pending' | GmInterferenceOutcome;
export const GM_INTERFERENCE_OUTCOMES: readonly GmInterferenceOutcome[] = ['delivered', 'partial', 'taken', 'refunded'];

/** Mirrors GM_INTERFERENCE_REQUEST_MAX_LENGTH. */
export const GM_INTERFERENCE_REQUEST_MAX_LENGTH = 500;
/** Mirrors GM_INTERFERENCE_NOTE_MAX_LENGTH. */
export const GM_INTERFERENCE_NOTE_MAX_LENGTH = 1000;

/** What the player sees of their own request: outcome and public note only. */
export interface PlayerGmInterferenceRequest {
  requestId: string;
  request: string;
  matchId?: string;
  status: GmInterferenceStatus;
  price: number;
  createdAt: string;
  resolvedAt?: string;
  publicNote?: string;
}

/** The GM's view: everything, with the private note and the player's name. */
export interface StaffGmInterferenceRequest extends PlayerGmInterferenceRequest {
  playerId: string;
  playerName?: string;
  privateNote?: string;
  resolvedBy?: string;
  refundEntryId?: string;
  updatedAt: string;
}

export interface GmInterferenceRequestResult {
  request: PlayerGmInterferenceRequest;
  entry: ShopLedgerEntry;
  balance: number;
}

export interface ResolveGmInterferenceInput {
  outcome: GmInterferenceOutcome;
  publicNote?: string;
  privateNote?: string;
}

export const shopApi = {
  /**
   * POST /shop/purchase (the player themselves). The item goes into the
   * inventory as unused (SHOP-02). `target` is no longer read by the server
   * (sim interference picks its match when used). A resent `requestId` never
   * charges twice. Refusals are 409s with a `code` (see SHOP_REFUSAL_CODES).
   */
  purchase: async (input: { item: PurchasableItem; target?: string; requestId?: string }): Promise<PurchaseResult> => {
    return fetchWithAuth(`${API_BASE_URL}/shop/purchase`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  /** GET /inventory/me (SHOP-02): unused and applied items plus active effects. */
  getMyInventory: async (signal?: AbortSignal): Promise<MyInventory> => {
    return fetchWithAuth(`${API_BASE_URL}/inventory/me`, {}, signal);
  },

  /** POST /shop/gm-interference: pays up front and files the request. */
  requestGmInterference: async (input: { request: string; matchId?: string }): Promise<GmInterferenceRequestResult> => {
    return fetchWithAuth(`${API_BASE_URL}/shop/gm-interference`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  /** GET /shop/gm-interference: the caller's own requests, newest first. */
  listMyGmInterference: async (signal?: AbortSignal): Promise<{ requests: PlayerGmInterferenceRequest[] }> => {
    return fetchWithAuth(`${API_BASE_URL}/shop/gm-interference`, {}, signal);
  },
};

/** The player's own inventory (SHOP-02, SHOP-03). */
export const inventoryApi = {
  /** GET /inventory/me: unused and applied items plus the effects running now. */
  getMine: async (signal?: AbortSignal): Promise<MyInventory> => {
    return fetchWithAuth(`${API_BASE_URL}/inventory/me`, {}, signal);
  },

  /**
   * POST /inventory/{itemId}/apply: uses one unused item now. `target` (a
   * matchId) is required for sim interference and refused for every other
   * item. Refusals are 409s with a `code` and leave the item unused.
   */
  apply: async (itemId: string, target?: string): Promise<ApplyInventoryItemResult> => {
    return fetchWithAuth(`${API_BASE_URL}/inventory/${encodeURIComponent(itemId)}/apply`, {
      method: 'POST',
      body: JSON.stringify(target === undefined ? {} : { target }),
    });
  },
};

export const gmInterferenceApi = {
  /** GET /gm-interference?status= (Admin and Moderator), newest first. */
  list: async (status?: GmInterferenceStatus, signal?: AbortSignal): Promise<{ requests: StaffGmInterferenceRequest[] }> => {
    const query = status ? `?status=${encodeURIComponent(status)}` : '';
    return fetchWithAuth(`${API_BASE_URL}/gm-interference${query}`, {}, signal);
  },

  /** POST /gm-interference/{requestId}/resolve. Only `refunded` returns the money. */
  resolve: async (requestId: string, input: ResolveGmInterferenceInput): Promise<{ request: StaffGmInterferenceRequest }> => {
    return fetchWithAuth(`${API_BASE_URL}/gm-interference/${encodeURIComponent(requestId)}/resolve`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
};
