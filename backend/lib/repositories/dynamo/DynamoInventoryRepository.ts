import { dynamoDb, TableNames } from '../../dynamodb';
import {
  INVENTORY_ITEM_STATUSES,
  INVENTORY_STATUS_INDEX,
  compareInventoryNewestFirst,
  decodeInventoryCursor,
  pageInventoryItems,
  type InventoryListAllQuery,
  type InventoryListForPlayerOptions,
  type InventoryPage,
  type InventoryRepository,
} from '../inventory';
import type { InventoryItem, InventoryItemStatus } from '../types';

/** SHOP-01: reads only. Writes go through the unit of work. */
export class DynamoInventoryRepository implements InventoryRepository {
  async listForPlayer(playerId: string, options: InventoryListForPlayerOptions = {}): Promise<InventoryItem[]> {
    const items = await dynamoDb.queryAll({
      TableName: TableNames.INVENTORY,
      KeyConditionExpression: '#playerId = :playerId',
      ...(options.status !== undefined
        ? {
          FilterExpression: '#status = :status',
          ExpressionAttributeNames: { '#playerId': 'playerId', '#status': 'status' },
          ExpressionAttributeValues: { ':playerId': playerId, ':status': options.status },
        }
        : {
          ExpressionAttributeNames: { '#playerId': 'playerId' },
          ExpressionAttributeValues: { ':playerId': playerId },
        }),
      ConsistentRead: true,
    });
    return (items as unknown as InventoryItem[]).sort(compareInventoryNewestFirst);
  }

  async listAll(query: InventoryListAllQuery = {}): Promise<InventoryPage> {
    // Fail on a bad cursor before reading anything.
    const after = query.cursor !== undefined ? decodeInventoryCursor(query.cursor) : undefined;
    const statuses = query.status !== undefined ? [query.status] : [...INVENTORY_ITEM_STATUSES];
    const lower = query.from ?? '0';
    // BETWEEN is inclusive; `to` and the cursor's own row are cut by pageInventoryItems.
    const uppers = [query.to, after?.purchasedAt].filter((value): value is string => Boolean(value));
    const upper = uppers.length > 0 ? uppers.sort()[0] : '9';

    const perStatus = await Promise.all(statuses.map((status) => this.queryStatus(status, lower, upper, query)));
    return pageInventoryItems(perStatus.flat(), query);
  }

  private async queryStatus(
    status: InventoryItemStatus,
    lower: string,
    upper: string,
    query: InventoryListAllQuery,
  ): Promise<InventoryItem[]> {
    const items = await dynamoDb.queryAll({
      TableName: TableNames.INVENTORY,
      IndexName: INVENTORY_STATUS_INDEX,
      KeyConditionExpression: '#status = :status AND #purchasedAt BETWEEN :lower AND :upper',
      ...(query.item !== undefined && { FilterExpression: '#item = :item' }),
      ExpressionAttributeNames: {
        '#status': 'status',
        '#purchasedAt': 'purchasedAt',
        ...(query.item !== undefined && { '#item': 'item' }),
      },
      ExpressionAttributeValues: {
        ':status': status,
        ':lower': lower,
        ':upper': upper,
        ...(query.item !== undefined && { ':item': query.item }),
      },
      ScanIndexForward: false,
    });
    return items as unknown as InventoryItem[];
  }

  async get(playerId: string, itemId: string): Promise<InventoryItem | null> {
    const result = await dynamoDb.get({
      TableName: TableNames.INVENTORY,
      Key: { playerId, itemId },
      ConsistentRead: true,
    });
    return (result.Item as InventoryItem | undefined) ?? null;
  }

  async countUnused(playerId: string): Promise<number> {
    let count = 0;
    let lastKey: Record<string, unknown> | undefined;
    do {
      const result = await dynamoDb.query({
        TableName: TableNames.INVENTORY,
        KeyConditionExpression: '#playerId = :playerId',
        FilterExpression: '#status = :unused',
        ExpressionAttributeNames: { '#playerId': 'playerId', '#status': 'status' },
        ExpressionAttributeValues: { ':playerId': playerId, ':unused': 'unused' },
        Select: 'COUNT',
        ConsistentRead: true,
        ExclusiveStartKey: lastKey,
      });
      count += result.Count ?? 0;
      lastKey = result.LastEvaluatedKey;
    } while (lastKey);
    return count;
  }
}
