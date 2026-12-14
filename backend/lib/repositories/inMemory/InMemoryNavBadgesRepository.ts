import type { NavBadgeSectionKey, NavBadgeSections, NavBadgeState, NavBadgesRepository } from '../navBadges';

/** BDG-01: in-memory twin of DynamoNavBadgesRepository. */
export class InMemoryNavBadgesRepository implements NavBadgesRepository {
  readonly store = new Map<string, NavBadgeState>();

  async get(userId: string): Promise<NavBadgeState | null> {
    const row = this.store.get(userId);
    return row ? structuredClone(row) : null;
  }

  async putSection<K extends NavBadgeSectionKey>(userId: string, key: K, value: NonNullable<NavBadgeSections[K]>, now: string): Promise<void> {
    const row: NavBadgeState = this.store.get(userId) ?? { userId, updatedAt: now };
    this.store.set(userId, { ...row, [key]: structuredClone(value), updatedAt: now });
  }
}
