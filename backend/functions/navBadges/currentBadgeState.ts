import { getRepositories, type Player } from '../../lib/repositories';
import { computeStandings, defaultStandingsView } from '../../lib/standings/computeStandings';
import { contenderRanksFor } from '../../lib/contenders/rankedContenders';
import { isHiddenLivePlayer } from '../../lib/needsWrestler';
import { SHOP_ITEM_KEYS } from '../../lib/policies/economyDefaults';
import type { AwardsBadgeInput, StandingsBadgeInput } from '../../lib/policies/navBadges';
import { computeAutoAwards } from '../seasonAwards/getSeasonAwards';

/**
 * BDG-04: what a player can see right now on each page that has a menu
 * badge. GET compares these with the stored snapshots; POST seen stores them.
 */

/** How long a warm container reuses a computed standings table. */
const STANDINGS_CACHE_MS = 60_000;

interface StandingsPosition {
  divisionId: string | null;
  /** Rank in the player's division table, or the overall rank without a division. */
  rank: number;
}

const standingsCache = new Map<string, { expiresAt: number; positions: Promise<Map<string, StandingsPosition>> }>();

/** Every listed player's position in one standings table (all time when seasonId is null). */
async function loadStandingsPositions(seasonId: string | null): Promise<Map<string, StandingsPosition>> {
  const { players } = await computeStandings({ seasonId: seasonId ?? undefined, caller: null });
  return new Map(players.map((row) => {
    const divisionId = row.divisionId ?? null;
    return [row.playerId, { divisionId, rank: divisionId ? row.divisionRecord.rank : row.rank }];
  }));
}

/** The table is the same for every caller, so one scan per minute per warm container serves them all. */
function standingsPositions(seasonId: string | null): Promise<Map<string, StandingsPosition>> {
  const cacheKey = seasonId ?? '';
  const now = Date.now();
  const cached = standingsCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.positions;
  const positions = (async () => {
    try {
      return await loadStandingsPositions(seasonId);
    } catch (err) {
      // Don't keep a failure for a minute: the next call tries again.
      standingsCache.delete(cacheKey);
      throw err;
    }
  })();
  standingsCache.set(cacheKey, { expiresAt: now + STANDINGS_CACHE_MS, positions });
  return positions;
}

export function resetStandingsCacheForTesting(): void {
  standingsCache.clear();
}

/**
 * The player's place on the Standings page as it opens (active season, else
 * all time): inside their own division table, because the page is built
 * around division tables. Unlisted players get rank null.
 */
export async function currentStandings(player: Player): Promise<StandingsBadgeInput> {
  const { seasonId } = await defaultStandingsView();
  const position = (await standingsPositions(seasonId)).get(player.playerId);
  return position
    ? { seasonId, divisionId: position.divisionId, rank: position.rank }
    : { seasonId, divisionId: player.divisionId ?? null, rank: null };
}

/** The player's rank on every active title's contender list. */
export function currentContenderRanks(player: Player): Promise<Record<string, number | null>> {
  return contenderRanksFor(player.playerId);
}

/**
 * The auto award types the player leads in the active season (the same
 * awards the Season Awards page computes). Null when no season is active.
 */
export async function currentAwards(player: Player): Promise<AwardsBadgeInput | null> {
  const { season: { seasons }, competition: { matches, championships }, roster: { players } } = getRepositories();
  const activeSeason = await seasons.findActive();
  if (!activeSeason) return null;
  const [completedMatches, allPlayers, history] = await Promise.all([
    matches.listCompleted(),
    players.listWithDeleted(),
    championships.listAllHistory(),
  ]);
  type AutoAwardArgs = Parameters<typeof computeAutoAwards>;
  const hiddenIds = new Set(allPlayers.filter(isHiddenLivePlayer).map((p) => p.playerId));
  const awards = computeAutoAwards(
    activeSeason.seasonId,
    completedMatches as unknown as AutoAwardArgs[1],
    allPlayers as unknown as AutoAwardArgs[2],
    history as unknown as AutoAwardArgs[3],
    hiddenIds,
  );
  return {
    seasonId: activeSeason.seasonId,
    awardTypes: awards.filter((award) => award.playerId === player.playerId).map((award) => award.awardType),
  };
}

/** The shop items on sale, as `GET /economy/catalog` lists them. */
export async function currentShopItemKeys(): Promise<string[]> {
  const settings = await getRepositories().user.siteConfig.getEconomySettings();
  return SHOP_ITEM_KEYS.filter((key) => settings.shop[key].enabled);
}
