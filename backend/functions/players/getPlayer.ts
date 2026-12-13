import { APIGatewayProxyHandler } from 'aws-lambda';
import { getRepositories } from '../../lib/repositories';
import { buildRecordBreakdown, buildSeasonBreakdown } from '../../lib/recordBreakdown';
import { success, badRequest, notFound, serverError } from '../../lib/response';
import { isPlayerVisible } from '../../lib/needsWrestler';
import { canViewHiddenPlayer, getVerifiedCaller } from '../../lib/optionalCaller';
import { toPublicPlayer } from '../../lib/publicPlayer';

export const handler: APIGatewayProxyHandler = async (event) => {
  try {
    const playerId = event.pathParameters?.playerId;
    if (!playerId) {
      return badRequest('Player ID is required');
    }

    const { roster: { players }, season: { seasons, standings: seasonStandings } } = getRepositories();

    // Get the player
    const player = await players.findById(playerId);

    if (!player) {
      return notFound('Player not found');
    }

    // Hidden players read as missing to everyone but themselves and staff.
    if (!isPlayerVisible(player) && !(await canViewHiddenPlayer(event, player))) {
      return notFound('Player not found');
    }

    const [allSeasons, playerStandings] = await Promise.all([
      seasons.list(),
      seasonStandings.listByPlayer(playerId),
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
      ...toPublicPlayer(player, await getVerifiedCaller(event)),
      seasonRecords,
      recordBreakdown: buildRecordBreakdown(player),
    });
  } catch (err) {
    console.error('Error fetching player:', err);
    return serverError('Failed to fetch player');
  }
};
