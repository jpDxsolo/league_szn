/**
 * BDG-01: what a signed-in user last saw for each menu badge. One row per
 * user, keyed by their Cognito sub so staff accounts without a player have
 * one too. Each section is written on its own, so two tabs clearing
 * different badges never overwrite each other.
 */

export interface SeenVersion {
  /** MAJOR.MINOR.PATCH of the newest release the user has seen. */
  version: string;
  seenAt: string;
}

/** BDG-01: the standings view the player last saw. `rank` is null when they weren't ranked. */
export interface StandingsSnapshot {
  seasonId: string | null;
  /**
   * BDG-04: the division whose table `rank` is in (null = no division, so the
   * overall rank). Missing on snapshots stored before BDG-04; those re-baseline.
   */
  divisionId?: string | null;
  rank: number | null;
  seenAt: string;
}

/** BDG-01: the player's rank on each championship's contender list (null = not on it). */
export interface ContendersSnapshot {
  ranks: Record<string, number | null>;
  seenAt: string;
}

/** BDG-01: the award types the player led in a season. */
export interface AwardsSnapshot {
  seasonId: string;
  awardTypes: string[];
  seenAt: string;
}

/** BDG-01: the shop item keys that were on sale. */
export interface ShopSnapshot {
  itemKeys: string[];
  seenAt: string;
}

export interface NavBadgeState {
  userId: string;
  /** BDG-11: the newest patch notes release the user has opened. */
  patchNotes?: SeenVersion;
  standings?: StandingsSnapshot;
  contenders?: ContendersSnapshot;
  awards?: AwardsSnapshot;
  shop?: ShopSnapshot;
  updatedAt: string;
}

export type NavBadgeSections = Omit<NavBadgeState, 'userId' | 'updatedAt'>;
export type NavBadgeSectionKey = keyof NavBadgeSections;

export interface NavBadgesRepository {
  get(userId: string): Promise<NavBadgeState | null>;
  /** Write one section, leaving the others as they are. Creates the row if needed. */
  putSection<K extends NavBadgeSectionKey>(userId: string, key: K, value: NonNullable<NavBadgeSections[K]>, now: string): Promise<void>;
}

const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

export function isReleaseVersion(value: unknown): value is string {
  return typeof value === 'string' && VERSION.test(value);
}

/** Negative when a is older than b, 0 when equal, positive when newer. Both must pass isReleaseVersion. */
export function compareReleaseVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let part = 0; part < 3; part += 1) {
    const diff = (left[part] ?? 0) - (right[part] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
