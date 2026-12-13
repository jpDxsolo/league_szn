import { APIGatewayProxyHandler } from 'aws-lambda';
import { getRepositories } from '../../lib/repositories';
import { buildRecordBreakdown, buildSeasonBreakdown } from '../../lib/recordBreakdown';
import { success, notFound, serverError } from '../../lib/response';
import { getAuthContext, requireRole } from '../../lib/auth';
import { toOwnPlayer } from '../../lib/publicPlayer';

export const handler: APIGatewayProxyHandler = async (event) => {
  const denied = requireRole(event, 'Wrestler');
  if (denied) return denied;

  try {
    const { sub } = getAuthContext(event);

    const {
      roster: { players },
      season: { seasons, standings: seasonStandings },
      inventory,
    } = getRepositories();

    const player = await players.findByUserId(sub);

    if (!player) {
      return notFound('No player profile found for this user');
    }

    const playerId = player.playerId;

    const [allSeasons, playerStandings, unusedInventoryCount] = await Promise.all([
      seasons.list(),
      seasonStandings.listByPlayer(playerId),
      // SHOP-02: for the inventory badge in the nav.
      inventory.countUnused(playerId),
    ]);

    // Build a map of standings by seasonId
    const standingsMap = new Map(
      playerStandings.map((s) => [s.seasonId, s])
    );

    // Show ALL seasons - those with standings get W-L-D, others get 0-0-0
    const seasonRecords = allSeasons.map((season) => {
      const standing = standingsMap.get(season.seasonId as string);
      return {
        seasonId: season.seasonId,
        seasonName: (season.name as string) || 'Unknown Season',
        seasonStatus: (season.status as string) || 'unknown',
        wins: standing ? (standing.wins || 0) : 0,
        losses: standing ? (standing.losses || 0) : 0,
        draws: standing ? (standing.draws || 0) : 0,
        breakdown: buildSeasonBreakdown(standing),
      };
    });

    return success({
      ...toOwnPlayer(player),
      seasonRecords,
      recordBreakdown: buildRecordBreakdown(player),
      unusedInventoryCount,
    });
  } catch (err) {
    console.error('Error fetching player profile:', err);
    return serverError('Failed to fetch player profile');
  }
};
