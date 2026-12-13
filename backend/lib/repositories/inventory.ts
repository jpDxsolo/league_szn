/**
 * Player inventory (SHOP-01).
 *
 * A bought item goes into the InventoryItems table (PK `playerId`, SK
 * `itemId`) and stays `unused` until the player uses it. Using it marks the
 * row `applied` with when, on what and what it did (`outcome`), so the row is
 * also the item's history for admins.
 *
 * Indexes:
 * - `StatusIndex` (`status`, `purchasedAt`): the admin list across players.
 * - `ItemIdIndex` (`itemId`): find a row by item id alone.
 *
 * This is a table rather than more entries on `Player.effects`: effects hold
 * only what is active right now (a running shield).
 *
 * Writes go through the unit of work (`tx.addInventoryItem`,
 * `tx.markInventoryItemApplied`, and SHOP-03's `tx.returnInventoryItem` and
 * `tx.markInventoryItemRefunded`); the repository below only reads.
 */
import { PURCHASABLE_ITEMS, type PurchasableItem } from '../economy/effects';
import { RepositoryError } from './errors';
import type { InventoryItem, InventoryItemStatus, PurchaseOutcome } from './types';

export const INVENTORY_ITEM_STATUSES: readonly InventoryItemStatus[] = ['unused', 'applied', 'refunded'];
export const INVENTORY_STATUS_INDEX = 'StatusIndex';
export const INVENTORY_ITEM_ID_INDEX = 'ItemIdIndex';

export const INVENTORY_DEFAULT_PAGE_SIZE = 50;
export const INVENTORY_MAX_PAGE_SIZE = 200;

export function isInventoryItemStatus(value: unknown): value is InventoryItemStatus {
  return typeof value === 'string' && (INVENTORY_ITEM_STATUSES as readonly string[]).includes(value);
}

/** The id `ConcurrencyError('InventoryItem', ...)` carries for a row. */
export const inventoryRowId = (playerId: string, itemId: string): string => `${playerId}/${itemId}`;

/** Fields `tx.markInventoryItemApplied` writes. */
export interface InventoryItemApplication {
  appliedAt: string;
  /** The match it was used on, for items used on a match. */
  appliedTarget?: string;
  outcome: PurchaseOutcome;
}

export interface InventoryListForPlayerOptions {
  status?: InventoryItemStatus;
}

export interface InventoryListAllQuery {
  status?: InventoryItemStatus;
  item?: PurchasableItem;
  /** Inclusive lower bound on `purchasedAt`, e.g. `2026-12-01`. */
  from?: string;
  /** Exclusive upper bound on `purchasedAt`, e.g. `2027-01-01`. */
  to?: string;
  /** `nextCursor` of the previous page. */
  cursor?: string;
  limit?: number;
}

export interface InventoryPage {
  items: InventoryItem[];
  /** Opaque; pass back to get the next (older) page. Absent on the last page. */
  nextCursor?: string;
}

/** Thrown at staging time for a write no store should accept. */
export class InvalidInventoryWriteError extends RepositoryError {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidInventoryWriteError';
  }
}

/** Throws for an inventory row no store should accept. */
export function validateInventoryItem(row: InventoryItem): void {
  if (!row.playerId || !row.itemId || !row.purchasedAt || !row.purchaseKey) {
    throw new InvalidInventoryWriteError('An inventory item needs playerId, itemId, purchasedAt and purchaseKey');
  }
  if (!(PURCHASABLE_ITEMS as readonly string[]).includes(row.item)) {
    throw new InvalidInventoryWriteError(`Unknown item: ${String(row.item)}`);
  }
  if (!isInventoryItemStatus(row.status)) {
    throw new InvalidInventoryWriteError(`Unknown inventory status: ${String(row.status)}`);
  }
  if (!Number.isSafeInteger(row.price) || row.price < 0) {
    throw new InvalidInventoryWriteError('price must be a whole number of at least 0');
  }
}

/** Throws for an application no store should accept. */
export function validateInventoryItemApplication(application: InventoryItemApplication): void {
  if (!application.appliedAt) throw new InvalidInventoryWriteError('appliedAt is required');
  if (!application.outcome || !(PURCHASABLE_ITEMS as readonly string[]).includes(application.outcome.item)) {
    throw new InvalidInventoryWriteError('outcome must name a purchasable item');
  }
}

/** Applies an application to a row (shared by the in-memory store and tests). */
export function applyInventoryItemApplication(
  row: InventoryItem,
  application: InventoryItemApplication,
): InventoryItem {
  return {
    ...row,
    status: 'applied',
    appliedAt: application.appliedAt,
    ...(application.appliedTarget !== undefined && { appliedTarget: application.appliedTarget }),
    outcome: structuredClone(application.outcome),
  };
}

// SHOP-03
/**
 * An applied item made usable again (its sim boost was refunded): back to
 * `unused`, with the application fields removed.
 */
export function returnInventoryItemToUnused(row: InventoryItem): InventoryItem {
  const { appliedAt: _appliedAt, appliedTarget: _appliedTarget, outcome: _outcome, ...rest } = row;
  return { ...rest, status: 'unused' };
}

/** An item whose money went back: `refunded` at `refundedAt`. */
export function refundInventoryItemRow(row: InventoryItem, refundedAt: string): InventoryItem {
  return { ...row, status: 'refunded', refundedAt };
}

export const clampInventoryPageSize = (limit: number | undefined): number => {
  if (!limit || limit <= 0) return INVENTORY_DEFAULT_PAGE_SIZE;
  return Math.min(Math.floor(limit), INVENTORY_MAX_PAGE_SIZE);
};

// ── Ordering and cursors ──────────────────────────────────────────────

type InventoryPosition = Pick<InventoryItem, 'purchasedAt' | 'playerId' | 'itemId'>;

/** Newest purchase first; ties broken by player then item so the order is total. */
export function compareInventoryNewestFirst(a: InventoryPosition, b: InventoryPosition): number {
  return b.purchasedAt.localeCompare(a.purchasedAt)
    || b.playerId.localeCompare(a.playerId)
    || b.itemId.localeCompare(a.itemId);
}

export function encodeInventoryCursor(row: InventoryPosition): string {
  const position: InventoryPosition = { purchasedAt: row.purchasedAt, playerId: row.playerId, itemId: row.itemId };
  return Buffer.from(JSON.stringify(position)).toString('base64');
}

/** Throws `Invalid pagination cursor` for anything `encodeInventoryCursor` did not make. */
export function decodeInventoryCursor(cursor: string): InventoryPosition {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64').toString('utf-8'));
  } catch {
    throw new Error('Invalid pagination cursor');
  }
  const candidate = parsed as Partial<Record<keyof InventoryPosition, unknown>> | null;
  if (
    !candidate
    || typeof candidate.purchasedAt !== 'string'
    || typeof candidate.playerId !== 'string'
    || typeof candidate.itemId !== 'string'
  ) {
    throw new Error('Invalid pagination cursor');
  }
  return { purchasedAt: candidate.purchasedAt, playerId: candidate.playerId, itemId: candidate.itemId };
}

/**
 * One `listAll` page from candidate rows: applies every filter, orders newest
 * first and cuts the page after the cursor. Shared by both stores so they
 * page identically; the DynamoDB store narrows the candidates with
 * StatusIndex first.
 */
export function pageInventoryItems(rows: readonly InventoryItem[], query: InventoryListAllQuery): InventoryPage {
  const after = query.cursor !== undefined ? decodeInventoryCursor(query.cursor) : undefined;
  const limit = clampInventoryPageSize(query.limit);
  const matching = rows
    .filter((row) => (
      (query.status === undefined || row.status === query.status)
      && (query.item === undefined || row.item === query.item)
      && (query.from === undefined || row.purchasedAt >= query.from)
      && (query.to === undefined || row.purchasedAt < query.to)
      && (after === undefined || compareInventoryNewestFirst(after, row) < 0)
    ))
    .sort(compareInventoryNewestFirst);
  const items = matching.slice(0, limit);
  return {
    items,
    ...(matching.length > limit && { nextCursor: encodeInventoryCursor(items[items.length - 1]) }),
  };
}

export interface InventoryRepository {
  /** One player's items (optionally one status), newest purchase first. */
  listForPlayer(playerId: string, options?: InventoryListForPlayerOptions): Promise<InventoryItem[]>;
  /**
   * Items across every player, newest purchase first, filtered by status,
   * item and purchase date. Throws on a malformed cursor. Reads the whole
   * filtered window for each page: fine at league size.
   */
  listAll(query?: InventoryListAllQuery): Promise<InventoryPage>;
  /** One row by its key, or null. */
  get(playerId: string, itemId: string): Promise<InventoryItem | null>;
  /** How many items the player has waiting to be used. */
  countUnused(playerId: string): Promise<number>;
}
