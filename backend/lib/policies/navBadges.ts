/**
 * Nav badge policy (BDG-02).
 *
 * Pure functions that compare what a player can see now with what they saw
 * last time (the snapshots stored by BDG-01) and return:
 *   - the badge value (`movement` or `count`),
 *   - `snapshot`: the current state, ready to store as the new "seen",
 *   - `baseline`: true when there was nothing to compare, so the caller should
 *     store `snapshot` silently and show no badge.
 *
 * No repositories and no clock: callers pass `now` for `seenAt`.
 */
import type {
  AwardsSnapshot,
  ContendersSnapshot,
  ShopSnapshot,
  StandingsSnapshot,
} from '../repositories/navBadges';

export interface BadgeResult<Snapshot> {
  snapshot: Snapshot;
  baseline: boolean;
}

export interface StandingsBadgeInput {
  seasonId: string | null;
  /** The division whose table `rank` is in; null = no division (overall rank). */
  divisionId: string | null;
  /** 1 = top of the table; null when the player isn't ranked. */
  rank: number | null;
}

export interface StandingsBadge extends BadgeResult<StandingsSnapshot> {
  /** Places gained since last seen: positive = moved up, negative = moved down. */
  movement: number;
}

/**
 * Standings movement. Re-baselines on first sight, on a new season, on a
 * division move (a different table, so the ranks don't compare; a snapshot
 * stored without a division counts as a move), and when the player wasn't
 * ranked last time. Unranked now gives no badge but keeps
 * the old snapshot as the comparison point (baseline false).
 */
export function standingsBadge(
  current: StandingsBadgeInput,
  seen: StandingsSnapshot | undefined,
  now: string,
): StandingsBadge {
  const snapshot: StandingsSnapshot = {
    seasonId: current.seasonId,
    divisionId: current.divisionId,
    rank: current.rank,
    seenAt: now,
  };
  if (!seen || seen.seasonId !== current.seasonId || seen.divisionId !== current.divisionId || seen.rank === null) {
    return { movement: 0, snapshot, baseline: true };
  }
  if (current.rank === null) {
    return { movement: 0, snapshot, baseline: false };
  }
  return { movement: seen.rank - current.rank, snapshot, baseline: false };
}

export interface CountBadge<Snapshot> extends BadgeResult<Snapshot> {
  count: number;
}

/**
 * Contender lists where the player's rank changed, including entering or
 * leaving a list. A title that wasn't there last time counts only if the
 * player is on it now. Titles no longer in `current` are dropped and don't count.
 */
export function contendersBadge(
  current: Record<string, number | null>,
  seen: ContendersSnapshot | undefined,
  now: string,
): CountBadge<ContendersSnapshot> {
  const snapshot: ContendersSnapshot = { ranks: { ...current }, seenAt: now };
  if (!seen) {
    return { count: 0, snapshot, baseline: true };
  }
  let count = 0;
  for (const [championshipId, rank] of Object.entries(current)) {
    const seenRank = Object.prototype.hasOwnProperty.call(seen.ranks, championshipId)
      ? seen.ranks[championshipId]
      : undefined;
    if (seenRank === undefined) {
      if (rank !== null) count += 1;
    } else if (seenRank !== rank) {
      count += 1;
    }
  }
  return { count, snapshot, baseline: false };
}

export interface AwardsBadgeInput {
  seasonId: string;
  awardTypes: string[];
}

/** Award types the player leads now and didn't at last seen. Losing a lead doesn't badge; a new season re-baselines. */
export function awardsBadge(
  current: AwardsBadgeInput,
  seen: AwardsSnapshot | undefined,
  now: string,
): CountBadge<AwardsSnapshot> {
  const awardTypes = [...new Set(current.awardTypes)];
  const snapshot: AwardsSnapshot = { seasonId: current.seasonId, awardTypes, seenAt: now };
  if (!seen || seen.seasonId !== current.seasonId) {
    return { count: 0, snapshot, baseline: true };
  }
  const seenTypes = new Set(seen.awardTypes);
  const count = awardTypes.filter((awardType) => !seenTypes.has(awardType)).length;
  return { count, snapshot, baseline: false };
}

/**
 * Shop items on sale now that weren't on sale at last seen. The seen set is
 * what was enabled then, so an item switched off and back on counts as new.
 */
export function shopBadge(
  enabledKeys: string[],
  seen: ShopSnapshot | undefined,
  now: string,
): CountBadge<ShopSnapshot> {
  const itemKeys = [...new Set(enabledKeys)];
  const snapshot: ShopSnapshot = { itemKeys, seenAt: now };
  if (!seen) {
    return { count: 0, snapshot, baseline: true };
  }
  const seenKeys = new Set(seen.itemKeys);
  const count = itemKeys.filter((itemKey) => !seenKeys.has(itemKey)).length;
  return { count, snapshot, baseline: false };
}
