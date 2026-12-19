import { APIGatewayProxyHandler } from 'aws-lambda';
import { getRepositories } from '../../lib/repositories';
import { success, badRequest, forbidden, notFound, serverError } from '../../lib/response';
import { getAuthContext, hasRole } from '../../lib/auth';
import { checkInRoster } from './checkInRoster';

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

    // TODO: optimize with role-based GSI for larger leagues
    const playerItems = await players.list();
    const roster = checkInRoster(playerItems, checkInItems);

    const toSummary = (player: (typeof playerItems)[number]): PlayerSummary => {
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
      return summary;
    };

    const response: CheckInsResponse = {
      available: roster.available.map(toSummary),
      tentative: roster.tentative.map(toSummary),
      unavailable: roster.unavailable.map(toSummary),
      noResponse: roster.noResponse.map(toSummary),
    };

    return success(response);
  } catch (err) {
    console.error('Error fetching event check-ins:', err);
    return serverError('Failed to fetch event check-ins');
  }
};
