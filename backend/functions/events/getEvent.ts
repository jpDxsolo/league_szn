import { APIGatewayProxyHandler } from 'aws-lambda';
import { FORMER_MEMBER } from '../../lib/needsWrestler';
import { billedDisplayName } from '../../lib/billedDisplayName';
import { getRepositories } from '../../lib/repositories';
import type { MatchSlot, Player } from '../../lib/repositories/types';
import { success, badRequest, notFound, serverError } from '../../lib/response';
import { authenticate } from '../../lib/authenticate';
import { getAuthContext, hasRole } from '../../lib/auth';
import { toPublicMatchSimulation } from '../../lib/sim/publicSimulation';
import { injuredParticipantsField, injuryFlagsEnabled } from '../../lib/injuries/scheduledMatchFlags'; // INJ-07
import { bookablePsnId } from '../../lib/disciplineGates';
import { hydrateMatchSlots } from '../matches/hydrateSlots';
import type { TagTeamIndex } from '../../lib/tagTeams/resolveTagTeams';
import { loadTagTeamIndex, sideTagTeamsField } from '../../lib/tagTeams/sideBilling';

export const handler: APIGatewayProxyHandler = async (event) => {
  try {
    const eventId = event.pathParameters?.eventId;

    if (!eventId) {
      return badRequest('Event ID is required');
    }

    const { leagueOps: { events }, roster: { players }, competition: { matches, championships, stipulations }, matchRatings } = getRepositories();

    // Get the event
    const eventItem = await events.findById(eventId);

    if (!eventItem) {
      return notFound('Event not found');
    }

    const matchCards = eventItem.matchCards || [];

    // RIV-24: batch-lookup the caller's ratings for every match in this
    // event up front so we can decorate each enriched match without making
    // per-match follow-up calls. Public endpoint — guests get false/null
    // on every row. The route has no Lambda authorizer attached so we
    // optionally verify the bearer token ourselves; a failed/missing token
    // is silently treated as anonymous.
    //
    // Defensive wrappers: an env misconfiguration that breaks JWT verification
    // or a transient MatchRatings table issue must not prevent the event
    // detail page from rendering. Failures here downgrade to the anonymous
    // view rather than serverError-ing the whole response.
    let callerUserId: string | null = null;
    // BLD-14: only staff see a simulated match's odds and audit fields.
    let callerIsStaff = false;
    try {
      if (event.headers?.Authorization || event.headers?.authorization) {
        await authenticate(event).catch(() => undefined);
      }
      if (event.requestContext) {
        const authContext = getAuthContext(event);
        callerUserId = authContext.sub || null;
        callerIsStaff = hasRole(authContext, 'Moderator');
      }
    } catch (authErr) {
      console.warn('getEvent: optional auth failed, continuing as anonymous', authErr);
    }
    let userRatingsByMatchId = new Map<string, number>();
    if (callerUserId) {
      try {
        const matchIdsForRatings = matchCards
          .map((c) => c.matchId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
        if (matchIdsForRatings.length > 0) {
          const userRatings = await matchRatings.getByMatchIdsForUser(matchIdsForRatings, callerUserId);
          userRatingsByMatchId = new Map(userRatings.map((r) => [r.matchId, r.rating]));
        }
      } catch (ratingsErr) {
        console.warn('getEvent: user-rating lookup failed, falling back to no ratings', ratingsErr);
      }
    }

    // TTB-01: the tag team index is loaded at most once per request, and only
    // when a card actually has sides to bill.
    let tagTeamIndexPromise: Promise<TagTeamIndex | null> | undefined;
    const getTagTeamIndex = (): Promise<TagTeamIndex | null> => {
      tagTeamIndexPromise ??= loadTagTeamIndex();
      return tagTeamIndexPromise;
    };

    // INJ-07: the injuries flag is read at most once, and only when a card
    // has a scheduled match to flag.
    let injuryFlagsPromise: Promise<boolean> | undefined;
    const getInjuryFlagsOn = (): Promise<boolean> => {
      injuryFlagsPromise ??= injuryFlagsEnabled();
      return injuryFlagsPromise;
    };

    // Build enrichedMatches array matching the EventWithMatches frontend type
    const enrichedMatches = await Promise.all(
      matchCards.map(async (card) => {
        if (!card.matchId) {
          return {
            position: card.position,
            matchId: card.matchId,
            designation: card.designation,
            notes: card.notes,
            matchData: null,
          };
        }

        const match = await matches.findById(card.matchId);

        if (!match) {
          return {
            position: card.position,
            matchId: card.matchId,
            designation: card.designation,
            notes: card.notes,
            matchData: null,
          };
        }

        // Build a playerId → wrestlerNameSnapshot lookup from this match's
        // slots so the participants list (used by the match-card header) shows
        // the wrestler the player actually claimed with — not their live
        // currentWrestler. Without this, a player who claimed with their
        // alternate would still display as their main in the header even
        // though the slot row below correctly shows the alternate.
        const slots = match.slots as MatchSlot[] | undefined;
        const slotSnapshotByPlayer = new Map<string, string>();
        if (slots) {
          for (const s of slots) {
            if (s.playerId && s.wrestlerNameSnapshot && !slotSnapshotByPlayer.has(s.playerId)) {
              slotSnapshotByPlayer.set(s.playerId, s.wrestlerNameSnapshot);
            }
          }
        }

        // Fetch participant player data via repository. The same lookup also
        // feeds slot hydration below, since slot playerIds are a subset of
        // participants in slot-mode matches.
        const participantData: { playerId: string; playerName: string; wrestlerName: string; psnId?: string }[] = [];
        const playerLookup = new Map<string, Player>();
        if (Array.isArray(match.participants) && match.participants.length > 0) {
          const playerPromises = (match.participants as string[]).map(async (playerId: string) => {
            const player = await players.findByIdWithDeleted(playerId);
            if (player) playerLookup.set(playerId, player);
            const snapshot = slotSnapshotByPlayer.get(playerId);
            return {
              playerId,
              playerName: player?.name || FORMER_MEMBER,
              wrestlerName: billedDisplayName(snapshot, player, FORMER_MEMBER),
              psnId: bookablePsnId(player),
            };
          });
          participantData.push(...(await Promise.all(playerPromises)));
        }

        // Slot hydration (pure read enrichment, no persistence).
        const hydratedSlots = slots && slots.length > 0
          ? hydrateMatchSlots(slots, playerLookup)
          : undefined;

        // Fetch championship name via repository
        let championshipName: string | undefined;
        if (match.isChampionship && match.championshipId) {
          const championship = await championships.findById(match.championshipId as string);
          championshipName = championship?.name;
        }

        // Fetch stipulation name via repository
        let stipulationName: string | undefined;
        if (match.stipulationId) {
          const stipulation = await stipulations.findById(match.stipulationId as string);
          stipulationName = stipulation?.name;
        }

        const userRatingForMatch = userRatingsByMatchId.get(match.matchId);
        const tagTeamIndex = match.teams && match.teams.length > 0 ? await getTagTeamIndex() : null;
        // INJ-07: participants injured on the match date (return dates only).
        const injuryLookup = match.status === 'scheduled' && (await getInjuryFlagsOn()) ? playerLookup : null;

        return {
          position: card.position,
          matchId: card.matchId,
          designation: card.designation,
          notes: card.notes,
          matchData: {
            matchId: match.matchId,
            matchFormat: match.matchFormat,
            stipulationId: match.stipulationId,
            stipulationName,
            participants: participantData,
            ...(match.teams && { teams: match.teams }),
            ...sideTagTeamsField(match, tagTeamIndex),
            winners: match.winners,
            losers: match.losers,
            isChampionship: match.isChampionship || false,
            championshipName,
            status: match.status,
            ...injuredParticipantsField(match, injuryLookup), // INJ-07
            ...(hydratedSlots && { slots: hydratedSlots, slotsRequired: match.slotsRequired }),
            ...(match.starRating != null && { starRating: match.starRating }),
            ...(match.ratingAverage != null && { ratingAverage: match.ratingAverage }),
            ratingsCount: typeof match.ratingsCount === 'number' ? match.ratingsCount : 0,
            ...(match.matchOfTheNight != null && { matchOfTheNight: match.matchOfTheNight }),
            userHasRated: userRatingForMatch !== undefined,
            userRating: userRatingForMatch ?? null,
            // ECO-14: the GM's no-show control on the card needs the marks and the result time.
            ...(match.noShows && { noShows: match.noShows }),
            ...(match.completedAt && { completedAt: match.completedAt }),
            // BLD-14: a sim-settled match shows its badge and story to everyone; odds stay with staff.
            ...(match.resultSource && { resultSource: match.resultSource }),
            ...(match.simulation && {
              simulation: callerIsStaff ? match.simulation : toPublicMatchSimulation(match.simulation),
            }),
            // INJ-11: the condition report (stamina, chance, roll) is staff only.
            ...(callerIsStaff && match.conditionReport && { conditionReport: match.conditionReport }),
          },
        };
      })
    );

    return success({
      ...eventItem,
      enrichedMatches,
    });
  } catch (err) {
    const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    console.error('Error fetching event:', detail, stack);
    return serverError('Failed to fetch event');
  }
};
