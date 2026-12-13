import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('uuid', async () => {
  const { randomUUID } = await import('node:crypto');
  return { v4: () => randomUUID() };
});

import { buildInMemoryRepositories } from '../index';
import type { Repositories } from '../../registry';
import { ConcurrencyError } from '../../errors';
import { InvalidInventoryWriteError, inventoryRowId, type InventoryItemApplication } from '../../inventory';
import type { InventoryItem } from '../../types';

let repos: Repositories;

const itemFor = (overrides: Partial<InventoryItem> = {}): InventoryItem => ({
  playerId: 'p1',
  itemId: 'item-1',
  item: 'staminaTopUp',
  status: 'unused',
  purchasedAt: '2026-12-01T10:00:00.000Z',
  purchaseKey: 'shop#staminaTopUp#p1#req-1',
  price: 150,
  ...overrides,
});

const topUpApplied: InventoryItemApplication = {
  appliedAt: '2026-12-02T10:00:00.000Z',
  outcome: { item: 'staminaTopUp', previousStamina: 40, stamina: 60 },
};

beforeEach(() => {
  repos = buildInMemoryRepositories();
});

// SHOP-01
describe('in-memory inventory', () => {
  it('adds an item and reads it back', async () => {
    const item = itemFor();
    await repos.runInTransaction(async (tx) => tx.addInventoryItem(item));

    expect(await repos.inventory.get('p1', 'item-1')).toEqual(item);
    expect(await repos.inventory.get('p1', 'missing')).toBeNull();
    expect(await repos.inventory.listForPlayer('p1')).toEqual([item]);
  });

  it('refuses a second row with the same key', async () => {
    await repos.runInTransaction(async (tx) => tx.addInventoryItem(itemFor()));
    const err = await repos.runInTransaction(async (tx) => tx.addInventoryItem(itemFor({ price: 1 })))
      .catch((caught: unknown) => caught);
    expect(err).toBeInstanceOf(ConcurrencyError);
    expect((err as ConcurrencyError).message).toContain(inventoryRowId('p1', 'item-1'));
    expect((await repos.inventory.get('p1', 'item-1'))?.price).toBe(150);
  });

  it('rejects a bad row before staging it', async () => {
    await expect(repos.runInTransaction(async (tx) => tx.addInventoryItem(itemFor({ price: 1.5 }))))
      .rejects.toThrow(InvalidInventoryWriteError);
    await expect(repos.runInTransaction(async (tx) => tx.addInventoryItem(itemFor({ purchaseKey: '' }))))
      .rejects.toThrow(InvalidInventoryWriteError);
    await expect(repos.runInTransaction(async (tx) => tx.addInventoryItem(
      itemFor({ item: 'gmInterference' as InventoryItem['item'] }),
    ))).rejects.toThrow(InvalidInventoryWriteError);
  });

  it('lists a player newest first, filtered by status', async () => {
    await repos.runInTransaction(async (tx) => {
      tx.addInventoryItem(itemFor({ itemId: 'old', purchasedAt: '2026-11-01T00:00:00.000Z' }));
      tx.addInventoryItem(itemFor({ itemId: 'new', purchasedAt: '2026-12-05T00:00:00.000Z' }));
      tx.addInventoryItem(itemFor({ itemId: 'used', status: 'applied', purchasedAt: '2026-11-15T00:00:00.000Z' }));
      tx.addInventoryItem(itemFor({ playerId: 'p2', itemId: 'theirs' }));
    });

    expect((await repos.inventory.listForPlayer('p1')).map((row) => row.itemId)).toEqual(['new', 'used', 'old']);
    expect((await repos.inventory.listForPlayer('p1', { status: 'unused' })).map((row) => row.itemId))
      .toEqual(['new', 'old']);
    expect((await repos.inventory.listForPlayer('p1', { status: 'applied' })).map((row) => row.itemId))
      .toEqual(['used']);
    expect(await repos.inventory.listForPlayer('p1', { status: 'refunded' })).toEqual([]);
  });

  it('marks an item applied with when, on what and what it did', async () => {
    await repos.runInTransaction(async (tx) => tx.addInventoryItem(itemFor({ item: 'simInterference' })));
    await repos.runInTransaction(async (tx) => tx.markInventoryItemApplied('p1', 'item-1', {
      appliedAt: '2026-12-02T10:00:00.000Z',
      appliedTarget: 'm1',
      outcome: { item: 'simInterference', matchId: 'm1', ratingBoost: 5 },
    }));

    expect(await repos.inventory.get('p1', 'item-1')).toMatchObject({
      status: 'applied',
      appliedAt: '2026-12-02T10:00:00.000Z',
      appliedTarget: 'm1',
      outcome: { item: 'simInterference', matchId: 'm1', ratingBoost: 5 },
    });
  });

  it('rejects a second apply, leaving the first outcome in place', async () => {
    await repos.runInTransaction(async (tx) => tx.addInventoryItem(itemFor()));
    await repos.runInTransaction(async (tx) => tx.markInventoryItemApplied('p1', 'item-1', topUpApplied));

    await expect(repos.runInTransaction(async (tx) => tx.markInventoryItemApplied('p1', 'item-1', {
      appliedAt: '2026-12-03T10:00:00.000Z',
      outcome: { item: 'staminaTopUp', previousStamina: 60, stamina: 80 },
    }))).rejects.toThrow(ConcurrencyError);

    const stored = await repos.inventory.get('p1', 'item-1');
    expect(stored?.appliedAt).toBe(topUpApplied.appliedAt);
    expect(stored?.outcome).toEqual(topUpApplied.outcome);
  });

  it('rejects applying a missing or refunded item', async () => {
    await repos.runInTransaction(async (tx) => tx.addInventoryItem(itemFor({ status: 'refunded' })));
    await expect(repos.runInTransaction(async (tx) => tx.markInventoryItemApplied('p1', 'item-1', topUpApplied)))
      .rejects.toThrow(ConcurrencyError);
    await expect(repos.runInTransaction(async (tx) => tx.markInventoryItemApplied('p1', 'nope', topUpApplied)))
      .rejects.toThrow(ConcurrencyError);
  });

  it('refuses two writes to the same row in one unit of work', async () => {
    await repos.runInTransaction(async (tx) => tx.addInventoryItem(itemFor()));
    await expect(repos.runInTransaction(async (tx) => {
      tx.markInventoryItemApplied('p1', 'item-1', topUpApplied);
      tx.markInventoryItemApplied('p1', 'item-1', topUpApplied);
    })).rejects.toThrow(InvalidInventoryWriteError);
    expect((await repos.inventory.get('p1', 'item-1'))?.status).toBe('unused');
  });

  it('rolls the item back with the rest of a failed unit of work', async () => {
    await repos.runInTransaction(async (tx) => tx.addInventoryItem(itemFor()));
    await expect(repos.runInTransaction(async (tx) => {
      tx.addInventoryItem(itemFor({ itemId: 'item-2' }));
      tx.markInventoryItemApplied('p1', 'missing', topUpApplied);
    })).rejects.toThrow(ConcurrencyError);
    expect(await repos.inventory.get('p1', 'item-2')).toBeNull();
  });

  it('counts only unused items for the player', async () => {
    expect(await repos.inventory.countUnused('p1')).toBe(0);
    await repos.runInTransaction(async (tx) => {
      tx.addInventoryItem(itemFor({ itemId: 'a' }));
      tx.addInventoryItem(itemFor({ itemId: 'b' }));
      tx.addInventoryItem(itemFor({ itemId: 'c', status: 'refunded' }));
      tx.addInventoryItem(itemFor({ playerId: 'p2', itemId: 'd' }));
    });
    expect(await repos.inventory.countUnused('p1')).toBe(2);

    await repos.runInTransaction(async (tx) => tx.markInventoryItemApplied('p1', 'a', topUpApplied));
    expect(await repos.inventory.countUnused('p1')).toBe(1);
  });

  describe('listAll', () => {
    beforeEach(async () => {
      await repos.runInTransaction(async (tx) => {
        tx.addInventoryItem(itemFor({ playerId: 'p1', itemId: 'a', item: 'rehab', purchasedAt: '2026-12-01T00:00:00.000Z' }));
        tx.addInventoryItem(itemFor({ playerId: 'p2', itemId: 'b', purchasedAt: '2026-12-02T00:00:00.000Z' }));
        tx.addInventoryItem(itemFor({ playerId: 'p3', itemId: 'c', purchasedAt: '2026-12-02T00:00:00.000Z' }));
        tx.addInventoryItem(itemFor({
          playerId: 'p1', itemId: 'd', status: 'applied', purchasedAt: '2026-11-20T00:00:00.000Z',
        }));
      });
    });

    it('lists everyone newest first, by status, item and date', async () => {
      expect((await repos.inventory.listAll()).items.map((row) => row.itemId)).toEqual(['c', 'b', 'a', 'd']);
      expect((await repos.inventory.listAll({ status: 'unused' })).items.map((row) => row.itemId))
        .toEqual(['c', 'b', 'a']);
      expect((await repos.inventory.listAll({ item: 'rehab' })).items.map((row) => row.itemId)).toEqual(['a']);
      expect((await repos.inventory.listAll({ from: '2026-12-01', to: '2026-12-02' })).items.map((row) => row.itemId))
        .toEqual(['a']);
    });

    it('pages with a cursor, including across rows bought at the same time', async () => {
      const first = await repos.inventory.listAll({ limit: 1 });
      expect(first.items.map((row) => row.itemId)).toEqual(['c']);
      const second = await repos.inventory.listAll({ limit: 2, cursor: first.nextCursor });
      expect(second.items.map((row) => row.itemId)).toEqual(['b', 'a']);
      const last = await repos.inventory.listAll({ limit: 2, cursor: second.nextCursor });
      expect(last.items.map((row) => row.itemId)).toEqual(['d']);
      expect(last.nextCursor).toBeUndefined();
    });

    it('throws on a malformed cursor', async () => {
      await expect(repos.inventory.listAll({ cursor: 'not-a-cursor' })).rejects.toThrow('Invalid pagination cursor');
    });
  });
});

// SHOP-03
describe('in-memory inventory returns and refunds', () => {
  const boostApplied: InventoryItemApplication = {
    appliedAt: '2026-12-02T10:00:00.000Z',
    appliedTarget: 'm1',
    outcome: { item: 'simInterference', matchId: 'm1', ratingBoost: 5 },
  };

  it('returns an applied item to unused, clearing the application, only once', async () => {
    await repos.runInTransaction(async (tx) => tx.addInventoryItem(itemFor({ item: 'simInterference' })));
    await repos.runInTransaction(async (tx) => tx.markInventoryItemApplied('p1', 'item-1', boostApplied));

    await repos.runInTransaction(async (tx) => tx.returnInventoryItem('p1', 'item-1', 'm1'));

    const stored = await repos.inventory.get('p1', 'item-1');
    expect(stored).toEqual(itemFor({ item: 'simInterference' }));
    await expect(repos.runInTransaction(async (tx) => tx.returnInventoryItem('p1', 'item-1', 'm1')))
      .rejects.toBeInstanceOf(ConcurrencyError);
  });

  it('does not return an item applied to another match', async () => {
    await repos.runInTransaction(async (tx) => tx.addInventoryItem(itemFor({ item: 'simInterference' })));
    await repos.runInTransaction(async (tx) => tx.markInventoryItemApplied('p1', 'item-1', boostApplied));
    await expect(repos.runInTransaction(async (tx) => tx.returnInventoryItem('p1', 'item-1', 'm2')))
      .rejects.toBeInstanceOf(ConcurrencyError);
    expect((await repos.inventory.get('p1', 'item-1'))?.status).toBe('applied');
  });

  it('marks an item refunded once', async () => {
    await repos.runInTransaction(async (tx) => tx.addInventoryItem(itemFor()));
    await repos.runInTransaction(async (tx) => tx.markInventoryItemRefunded('p1', 'item-1', '2026-12-03T00:00:00.000Z'));
    expect(await repos.inventory.get('p1', 'item-1'))
      .toMatchObject({ status: 'refunded', refundedAt: '2026-12-03T00:00:00.000Z' });
    await expect(repos.runInTransaction(async (tx) => tx.markInventoryItemRefunded('p1', 'item-1', '2026-12-04T00:00:00.000Z')))
      .rejects.toBeInstanceOf(ConcurrencyError);
    await expect(repos.runInTransaction(async (tx) => tx.markInventoryItemRefunded('p1', 'missing', '2026-12-04T00:00:00.000Z')))
      .rejects.toBeInstanceOf(ConcurrencyError);
  });
});
