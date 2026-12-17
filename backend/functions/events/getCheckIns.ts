import { APIGatewayProxyHandler } from 'aws-lambda';
import { getRepositories } from '../../lib/repositories';
import { success, badRequest, forbidden, notFound, serverError } from '../../lib/response';
import { getAuthContext, hasRole } from '../../lib/auth';
import type { EventCheckInStatus } from '../../lib/repositories/types';
import { isNeedsWrestler } from '../../lib/needsWrestler';
import { isDeactivated } from '../../lib/discipline';

type RosterBucket = EventCheckInStatus | 'noResponse';

interface PlayerSummary {
  playerId: string;
  name: string;
  currentWrestler: string;
  /** NICK-05: the primary wrestler's nickname, for the roster chips. */
  nickname?: string;
  imageUrl?: string;
  divisionId?: string;
}

interface CheckInsResponse {
  available: PlayerSummary[];
  tentative: PlayerSummary[];
  unavailable: PlayerSummary[];
  noResponse: PlayerSummary[];
}

export const handler: APIGatewayProxyHandler = async (event) => {
  try {
    const auth = getAuthContext(event);
    if (!hasRole(auth, 'Admin', 'Moderator')) {
      return forbidden('Only admins and moderators can view event check-ins');
    }

    const eventId = event.pathParameters?.eventId;
    if (!eventId) {
      return badRequest('eventId is required');
    }

    const { leagueOps: { events }, roster: { players } } = getRepositories();

    const eventItem = await events.findById(eventId);
    if (!eventItem) {
      return notFound('Event not found');
    }

    // Fetch all check-in rows for this event.
    const checkInItems = await events.listCheckIns(eventId);

    const statusByPlayerId = new Map<string, EventCheckInStatus>();
    for (const item of checkInItems) {
      if (item.playerId && item.status) {
        statusByPlayerId.set(item.playerId, item.status);
      }
    }

    // TODO: optimize with role-based GSI for larger leagues
    const playerItems = await players.list();

    const response: CheckInsResponse = {
      available: [],
      tentative: [],
      unavailable: [],
      noResponse: [],
    };

    for (const player of playerItems) {
      if (!player.playerId) continue;
      // Staff book from this list. The row is kept, so it returns on reactivation.
      if (isDeactivated(player)) continue;
      // List players with a wrestler assigned (not Fantasy-only users), plus
      // anyone who answered: a hidden player's real check-in still counts.
      const status = statusByPlayerId.get(player.playerId);
      if (!status && isNeedsWrestler(player.currentWrestler)) continue;

      const summary: PlayerSummary = {
        playerId: player.playerId,
        name: player.name || '',
        currentWrestler: player.currentWrestler || '',
      };
      if (player.nickname) {
        summary.nickname = player.nickname;
      }
      if (player.imageUrl) {
        summary.imageUrl = player.imageUrl;
      }
      if (player.divisionId) {
        summary.divisionId = player.divisionId;
      }

      const bucket: RosterBucket = status ?? 'noResponse';
      response[bucket].push(summary);
    }

    return success(response);
  } catch (err) {
    console.error('Error fetching event check-ins:', err);
    return serverError('Failed to fetch event check-ins');
  }
};
