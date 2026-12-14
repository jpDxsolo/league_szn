import type { AuthContext } from '../../lib/auth';
import { isStaff } from '../../lib/optionalCaller';
import {
  getRepositories,
  type FeatureFlags,
  type NavBadgeSectionKey,
  type NavBadgeSections,
  type NavBadgeState,
  type Player,
} from '../../lib/repositories';
import {
  awardsBadge,
  contendersBadge,
  shopBadge,
  standingsBadge,
  type BadgeResult,
} from '../../lib/policies/navBadges';
import { currentAwards, currentContenderRanks, currentShopItemKeys, currentStandings } from './currentBadgeState';
import { toNavBadgesResponse, type NavBadgeSeenKey, type NavBadgesResponse } from './navBadgesView';

/** The seen keys that belong to a player (everything but `patchNotes`). */
export type PlayerSeenKey = Exclude<NavBadgeSeenKey, 'patchNotes'>;

/** One badge failing to load leaves it out instead of failing the whole menu. */
async function settle<T>(label: string, work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (err) {
    console.error(`Nav badges: failed to load ${label}:`, err);
    return undefined;
  }
}

const withoutSeenAt = (snapshot: { seenAt: string }): string => JSON.stringify({ ...snapshot, seenAt: '' });

/**
 * Store the policy's snapshot when there was nothing to compare with, so the
 * next call has a baseline. Skipped when it would only bump `seenAt`.
 */
async function storeBaseline<K extends NavBadgeSectionKey>(
  userId: string,
  key: K,
  result: BadgeResult<NonNullable<NavBadgeSections[K]>>,
  seen: NavBadgeSections[K] | undefined,
  now: string,
): Promise<void> {
  if (!result.baseline) return;
  if (seen && withoutSeenAt(seen) === withoutSeenAt(result.snapshot)) return;
  await getRepositories().navBadges.putSection(userId, key, result.snapshot, now);
}

/** The player blocks of the response, writing a baseline for any section that had none. */
async function playerBadges(
  userId: string,
  player: Player,
  features: FeatureFlags,
  state: NavBadgeState | null,
): Promise<NavBadgesResponse> {
  const now = new Date().toISOString();
  const [standings, contenders, awards, shop, unusedInventory] = await Promise.all([
    settle('standings', async () => {
      const result = standingsBadge(await currentStandings(player), state?.standings, now);
      await storeBaseline(userId, 'standings', result, state?.standings, now);
      return { movement: result.movement };
    }),
    features.contenders
      ? settle('contenders', async () => {
        const result = contendersBadge(await currentContenderRanks(player), state?.contenders, now);
        await storeBaseline(userId, 'contenders', result, state?.contenders, now);
        return { count: result.count };
      })
      : undefined,
    settle('awards', async () => {
      const current = await currentAwards(player);
      if (!current) return undefined;
      const result = awardsBadge(current, state?.awards, now);
      await storeBaseline(userId, 'awards', result, state?.awards, now);
      return { count: result.count };
    }),
    features.economy
      ? settle('shop', async () => {
        const result = shopBadge(await currentShopItemKeys(), state?.shop, now);
        await storeBaseline(userId, 'shop', result, state?.shop, now);
        return { count: result.count };
      })
      : undefined,
    features.economy
      ? settle('unused inventory', () => getRepositories().inventory.countUnused(player.playerId))
      : undefined,
  ]);
  return {
    ...(standings && { standings }),
    ...(contenders && { contenders }),
    ...(awards && { awards }),
    ...(shop && { shop }),
    ...(unusedInventory !== undefined && { unusedInventory }),
  };
}

/**
 * BDG-05: the approval queues an Admin or Moderator works through. Live
 * counts with no "seen" state: factions awaiting approval, and tag teams
 * the partner accepted (`pending_admin`; `pending_partner` isn't staff's yet).
 */
async function staffBadges(): Promise<NonNullable<NavBadgesResponse['staff']>> {
  const { roster: { stables, tagTeams } } = getRepositories();
  const [pendingStables, pendingTagTeams] = await Promise.all([
    stables.listByStatus('pending'),
    tagTeams.listByStatus('pending_admin'),
  ]);
  return { factions: pendingStables.length, tagTeams: pendingTagTeams.length };
}

/** The caller's player, the stored badge state and the feature flags, loaded together. */
async function loadCaller(userId: string) {
  const { navBadges, roster: { players }, user: { siteConfig } } = getRepositories();
  const [state, player, features] = await Promise.all([
    navBadges.get(userId),
    players.findByUserId(userId),
    siteConfig.getFeatures(),
  ]);
  return { state, player, features };
}

/**
 * The full `/me/nav-badges` body: patch notes for everyone, player blocks
 * (BDG-04) only when the caller has a player and the feature is on, and
 * `staff` (BDG-05) for Admins and Moderators while factions and tag teams are on.
 */
export async function buildNavBadges(caller: AuthContext): Promise<NavBadgesResponse> {
  const { state, player, features } = await loadCaller(caller.sub);
  const [playerBlocks, staff] = await Promise.all([
    player ? playerBadges(caller.sub, player, features, state) : {},
    isStaff(caller) && features.stables ? settle('staff approvals', staffBadges) : undefined,
  ]);
  return {
    ...toNavBadgesResponse(state),
    ...playerBlocks,
    ...(staff && { staff }),
  };
}

/**
 * Store what the player sees now in one section, which clears its badge.
 * A no-op when the caller has no player, the feature is off, or (awards)
 * no season is active.
 */
export async function markPlayerSectionSeen(caller: AuthContext, key: PlayerSeenKey): Promise<void> {
  const { player, features } = await loadCaller(caller.sub);
  if (!player) return;
  const { navBadges } = getRepositories();
  const now = new Date().toISOString();
  switch (key) {
    case 'standings':
      await navBadges.putSection(caller.sub, key, standingsBadge(await currentStandings(player), undefined, now).snapshot, now);
      return;
    case 'contenders':
      if (!features.contenders) return;
      await navBadges.putSection(caller.sub, key, contendersBadge(await currentContenderRanks(player), undefined, now).snapshot, now);
      return;
    case 'awards': {
      const current = await currentAwards(player);
      if (!current) return;
      await navBadges.putSection(caller.sub, key, awardsBadge(current, undefined, now).snapshot, now);
      return;
    }
    case 'shop':
      if (!features.economy) return;
      await navBadges.putSection(caller.sub, key, shopBadge(await currentShopItemKeys(), undefined, now).snapshot, now);
      return;
  }
}
