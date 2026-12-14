import { dynamoDb, TableNames } from '../../dynamodb';
import type { NavBadgeSectionKey, NavBadgeSections, NavBadgeState, NavBadgesRepository } from '../navBadges';

/** BDG-01: one row per user; each badge is its own attribute, set with its own update. */
export class DynamoNavBadgesRepository implements NavBadgesRepository {
  async get(userId: string): Promise<NavBadgeState | null> {
    const result = await dynamoDb.get({ TableName: TableNames.NAV_BADGE_STATE, Key: { userId }, ConsistentRead: true });
    return (result.Item as NavBadgeState | undefined) ?? null;
  }

  async putSection<K extends NavBadgeSectionKey>(userId: string, key: K, value: NonNullable<NavBadgeSections[K]>, now: string): Promise<void> {
    await dynamoDb.update({
      TableName: TableNames.NAV_BADGE_STATE,
      Key: { userId },
      UpdateExpression: 'SET #section = :value, #updatedAt = :now',
      ExpressionAttributeNames: { '#section': key, '#updatedAt': 'updatedAt' },
      ExpressionAttributeValues: { ':value': value, ':now': now },
    });
  }
}
