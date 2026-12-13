import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockTransactWrite } = vi.hoisted(() => ({
  mockTransactWrite: vi.fn(),
}));

vi.mock('../../../dynamodb', () => ({
  dynamoDb: { transactWrite: mockTransactWrite },
  TableNames: { INVENTORY: 'InventoryItems' },
}));

import { DynamoUnitOfWork } from '../DynamoUnitOfWork';
import { ConcurrencyError } from '../../errors';
import { InvalidInventoryWriteError } from '../../inventory';
import type { InventoryItem } from '../../types';

interface TransactItem {
  Put?: { TableName: string; Item: Record<string, unknown>; ConditionExpression?: string };
  Update?: {
    TableName: string;
    Key: Record<string, unknown>;
    UpdateExpression: string;
    ConditionExpression?: string;
    ExpressionAttributeNames?: Record<string, string>;
    ExpressionAttributeValues?: Record<string, unknown>;
  };
}

const transactItems = (): TransactItem[] =>
  (mockTransactWrite.mock.calls[0][0] as { TransactItems: TransactItem[] }).TransactItems;

const item: InventoryItem = {
  playerId: 'p1',
  itemId: 'item-1',
  item: 'rehab',
  status: 'unused',
  purchasedAt: '2026-12-01T10:00:00.000Z',
  purchaseKey: 'shop#rehab#p1#req-1',
  price: 300,
};

const conditionFailed = () => Object.assign(new Error('Transaction cancelled'), {
  name: 'TransactionCanceledException',
  CancellationReasons: [{ Code: 'ConditionalCheckFailed' }],
});

beforeEach(() => {
  mockTransactWrite.mockReset();
  mockTransactWrite.mockResolvedValue({});
});

// SHOP-01
describe('DynamoUnitOfWork inventory', () => {
  it('puts a new item guarded on the key not existing', async () => {
    const uow = new DynamoUnitOfWork();
    uow.addInventoryItem(item);
    await uow.commit();

    expect(transactItems()).toEqual([{
      Put: { TableName: 'InventoryItems', Item: item, ConditionExpression: 'attribute_not_exists(playerId)' },
    }]);
  });

  it('marks an item applied only while it is still unused', async () => {
    const uow = new DynamoUnitOfWork();
    uow.markInventoryItemApplied('p1', 'item-1', {
      appliedAt: '2026-12-02T10:00:00.000Z',
      outcome: { item: 'rehab', previousReturnsAt: '2026-12-20', returnsAt: '2026-12-13', healed: false },
    });
    await uow.commit();

    const update = transactItems()[0].Update!;
    expect(update.TableName).toBe('InventoryItems');
    expect(update.Key).toEqual({ playerId: 'p1', itemId: 'item-1' });
    expect(update.UpdateExpression).toBe('SET #status = :applied, #appliedAt = :appliedAt, #outcome = :outcome');
    expect(update.ConditionExpression).toBe('attribute_exists(#playerId) AND #status = :unused');
    expect(update.ExpressionAttributeValues).toMatchObject({ ':applied': 'applied', ':unused': 'unused' });
  });

  it('writes appliedTarget when given', async () => {
    const uow = new DynamoUnitOfWork();
    uow.markInventoryItemApplied('p1', 'item-1', {
      appliedAt: '2026-12-02T10:00:00.000Z',
      appliedTarget: 'm1',
      outcome: { item: 'simInterference', matchId: 'm1', ratingBoost: 5 },
    });
    await uow.commit();

    const update = transactItems()[0].Update!;
    expect(update.UpdateExpression).toContain('#appliedTarget = :appliedTarget');
    expect(update.ExpressionAttributeValues).toMatchObject({ ':appliedTarget': 'm1' });
  });

  it('turns a failed guard into ConcurrencyError for the row', async () => {
    mockTransactWrite.mockRejectedValue(conditionFailed());
    const uow = new DynamoUnitOfWork();
    uow.markInventoryItemApplied('p1', 'item-1', {
      appliedAt: '2026-12-02T10:00:00.000Z',
      outcome: { item: 'injuryShield', matchesLeft: 2, reduction: 0.5 },
    });

    const err = await uow.commit().catch((caught: unknown) => caught);
    expect(err).toBeInstanceOf(ConcurrencyError);
    expect((err as ConcurrencyError).message).toContain('p1/item-1');
  });

  // SHOP-03
  it('returns an item to unused only while it is applied to that match', async () => {
    const uow = new DynamoUnitOfWork();
    uow.returnInventoryItem('p1', 'item-1', 'm1');
    await uow.commit();

    const update = transactItems()[0].Update!;
    expect(update.Key).toEqual({ playerId: 'p1', itemId: 'item-1' });
    expect(update.UpdateExpression).toBe('SET #status = :unused REMOVE #appliedAt, #appliedTarget, #outcome');
    expect(update.ConditionExpression)
      .toBe('attribute_exists(#playerId) AND #status = :applied AND #appliedTarget = :appliedTarget');
    expect(update.ExpressionAttributeValues).toEqual({ ':unused': 'unused', ':applied': 'applied', ':appliedTarget': 'm1' });
  });

  it('marks an item refunded unless it already is', async () => {
    const uow = new DynamoUnitOfWork();
    uow.markInventoryItemRefunded('p1', 'item-1', '2026-12-03T10:00:00.000Z');
    await uow.commit();

    const update = transactItems()[0].Update!;
    expect(update.UpdateExpression).toBe('SET #status = :refunded, #refundedAt = :refundedAt');
    expect(update.ConditionExpression).toBe('attribute_exists(#playerId) AND #status <> :refunded');
    expect(update.ExpressionAttributeValues).toEqual({ ':refunded': 'refunded', ':refundedAt': '2026-12-03T10:00:00.000Z' });
  });

  it('refuses a second write to the same row before committing', () => {
    const uow = new DynamoUnitOfWork();
    uow.addInventoryItem(item);
    expect(() => uow.markInventoryItemApplied('p1', 'item-1', {
      appliedAt: '2026-12-02T10:00:00.000Z',
      outcome: { item: 'staminaTopUp', previousStamina: 40, stamina: 60 },
    })).toThrow(InvalidInventoryWriteError);
  });
});
