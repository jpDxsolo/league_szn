import { API_BASE_URL, fetchWithAuth } from './apiClient';
import type { LedgerEntryKind } from './contracts.api';
import type {
  InventoryItem,
  InventoryItemStatus,
  MyInventory,
  PurchasableItem,
  ShopLedgerEntry,
} from './shop.api';

/*
 * GM bonuses and the staff finances page. Types mirror
 * `backend/functions/economy/bonuses.ts`, `economy/finances.ts` and
 * `economy/inventoryAdmin.ts`.
 */

/** Mirrors BONUS_REASON_MAX_LENGTH in backend/lib/bonuses.ts. */
export const BONUS_REASON_MAX_LENGTH = 500;
/** Mirrors BONUS_MAX_AMOUNT in backend/lib/bonuses.ts. */
export const BONUS_MAX_AMOUNT = 1_000_000;

export interface IssueBonusInput {
  amount: number;
  reason: string;
  matchId?: string;
  requestId?: string;
}

export interface BonusResult {
  entry: ShopLedgerEntry;
  balance: number;
  alreadyApplied: boolean;
}

export interface RescindBonusResult {
  entry: ShopLedgerEntry;
  bonus: ShopLedgerEntry;
  balance: number;
  alreadyApplied: boolean;
}

export interface PlayerBalanceRow {
  playerId: string;
  name: string;
  currentWrestler: string;
  /** NICK-05d: left out when unset, and only sent with a real wrestler. */
  nickname?: string;
  imageUrl?: string;
  balance: number;
  deactivated: boolean;
  /** Date of the player's latest completed match; absent when they have none. */
  lastMatchDate?: string;
}

export interface BalancesResult {
  players: PlayerBalanceRow[];
  total: number;
}

export interface LedgerFeedEntry extends ShopLedgerEntry {
  playerName: string;
}

export interface LedgerFeedPage {
  items: LedgerFeedEntry[];
  nextCursor?: string;
}

export interface LedgerFeedFilters {
  kinds?: readonly LedgerEntryKind[];
  playerId?: string;
  /** Inclusive UTC date, YYYY-MM-DD. */
  from?: string;
  /** Inclusive UTC date, YYYY-MM-DD. */
  to?: string;
  cursor?: string;
  limit?: number;
}

/** FINP-01: a bought item with its owner, mirrors AdminInventoryRow. */
export interface AdminInventoryRow extends InventoryItem {
  playerName: string;
  currentWrestler: string;
  /** NICK-05d: left out when unset, and only sent with a real wrestler. */
  nickname?: string;
}

export interface AdminInventoryPage {
  items: AdminInventoryRow[];
  nextCursor?: string;
  /** Only when filtered by `playerId`. */
  activeEffects?: MyInventory['activeEffects'];
}

export interface AdminInventoryFilters {
  playerId?: string;
  status?: InventoryItemStatus;
  item?: PurchasableItem;
  /** Inclusive UTC date on purchasedAt, YYYY-MM-DD. */
  from?: string;
  /** Inclusive UTC date on purchasedAt, YYYY-MM-DD. */
  to?: string;
  cursor?: string;
  limit?: number;
}

export interface PurchaseSummaryRow {
  item: PurchasableItem;
  bought: number;
  unused: number;
  applied: number;
  refunded: number;
  /** Price of every bought item that was not refunded. */
  spent: number;
}

export interface PurchaseSummary {
  items: PurchaseSummaryRow[];
  totalSpent: number;
}

export const bonusesApi = {
  /** POST /players/{playerId}/bonuses (GM): pays the amount with a reason the player sees. */
  issue: async (playerId: string, input: IssueBonusInput): Promise<BonusResult> => {
    return fetchWithAuth(`${API_BASE_URL}/players/${encodeURIComponent(playerId)}/bonuses`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  /** POST /bonuses/{entryId}/rescind (GM): takes the bonus back once. */
  rescind: async (entryId: string, note?: string): Promise<RescindBonusResult> => {
    return fetchWithAuth(`${API_BASE_URL}/bonuses/${encodeURIComponent(entryId)}/rescind`, {
      method: 'POST',
      body: JSON.stringify(note ? { note } : {}),
    });
  },
};

export const financesApi = {
  /** GET /admin/economy/balances (GM): every player's balance, highest first. */
  getBalances: async (signal?: AbortSignal): Promise<BalancesResult> => {
    return fetchWithAuth(`${API_BASE_URL}/admin/economy/balances`, {}, signal);
  },

  /** GET /admin/economy/ledger (GM): money movements across the league, newest first. */
  getFeed: async (filters: LedgerFeedFilters = {}, signal?: AbortSignal): Promise<LedgerFeedPage> => {
    const params = new URLSearchParams();
    if (filters.kinds && filters.kinds.length > 0) params.set('kind', filters.kinds.join(','));
    if (filters.playerId) params.set('playerId', filters.playerId);
    if (filters.from) params.set('from', filters.from);
    if (filters.to) params.set('to', filters.to);
    if (filters.cursor) params.set('cursor', filters.cursor);
    if (filters.limit) params.set('limit', String(filters.limit));
    const query = params.toString();
    return fetchWithAuth(`${API_BASE_URL}/admin/economy/ledger${query ? `?${query}` : ''}`, {}, signal);
  },

  /** GET /admin/inventory (GM): bought items across the league, newest purchase first. */
  getInventory: async (filters: AdminInventoryFilters = {}, signal?: AbortSignal): Promise<AdminInventoryPage> => {
    const params = new URLSearchParams();
    if (filters.playerId) params.set('playerId', filters.playerId);
    if (filters.status) params.set('status', filters.status);
    if (filters.item) params.set('item', filters.item);
    if (filters.from) params.set('from', filters.from);
    if (filters.to) params.set('to', filters.to);
    if (filters.cursor) params.set('cursor', filters.cursor);
    if (filters.limit) params.set('limit', String(filters.limit));
    const query = params.toString();
    return fetchWithAuth(`${API_BASE_URL}/admin/inventory${query ? `?${query}` : ''}`, {}, signal);
  },

  /** GET /admin/economy/purchases/summary (GM): per item, what sold in the range. */
  getPurchaseSummary: async (
    range: { from?: string; to?: string } = {},
    signal?: AbortSignal,
  ): Promise<PurchaseSummary> => {
    const params = new URLSearchParams();
    if (range.from) params.set('from', range.from);
    if (range.to) params.set('to', range.to);
    const query = params.toString();
    return fetchWithAuth(`${API_BASE_URL}/admin/economy/purchases/summary${query ? `?${query}` : ''}`, {}, signal);
  },
};
