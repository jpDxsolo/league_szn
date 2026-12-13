import {
  compareInventoryNewestFirst,
  inventoryRowId,
  pageInventoryItems,
  type InventoryListAllQuery,
  type InventoryListForPlayerOptions,
  type InventoryPage,
  type InventoryRepository,
} from '../inventory';
import type { InventoryItem } from '../types';

/** SHOP-01: reads only; the unit of work writes `store`, keyed by `inventoryRowId`. */
export class InMemoryInventoryRepository implements InventoryRepository {
  readonly store = new Map<string, InventoryItem>();

  async listForPlayer(playerId: string, options: InventoryListForPlayerOptions = {}): Promise<InventoryItem[]> {
    return Array.from(this.store.values())
      .filter((row) => row.playerId === playerId && (options.status === undefined || row.status === options.status))
      .sort(compareInventoryNewestFirst)
      .map((row) => structuredClone(row));
  }

  async listAll(query: InventoryListAllQuery = {}): Promise<InventoryPage> {
    const page = pageInventoryItems(Array.from(this.store.values()), query);
    return { ...page, items: page.items.map((row) => structuredClone(row)) };
  }

  async get(playerId: string, itemId: string): Promise<InventoryItem | null> {
    const row = this.store.get(inventoryRowId(playerId, itemId));
    return row ? structuredClone(row) : null;
  }

  async countUnused(playerId: string): Promise<number> {
    let count = 0;
    for (const row of this.store.values()) {
      if (row.playerId === playerId && row.status === 'unused') count += 1;
    }
    return count;
  }
}
