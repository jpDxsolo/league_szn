import type { APIGatewayProxyHandler } from 'aws-lambda';
import { getRepositories } from '../../lib/repositories';
import type { Player, Championship, ChampionshipHistoryEntry } from '../../lib/repositories';
import { success, serverError } from '../../lib/response';
import { hasWrestlerRole } from '../../lib/wrestlerRole';
import { FORMER_MEMBER, isNeedsWrestler, isPlayerVisible } from '../../lib/needsWrestler';
import { authenticate } from '../../lib/authenticate';
import { getAuthContext } from '../../lib/auth';
import { matchWinners } from '../../lib/matchResult';
import { anyMatchHasTeams, loadTagTeamIndex, resolveSideTagTeams, type SideTagTeam } from '../../lib/tagTeams/sideBilling';
import {
  eventCardMatches,
  eventInjuredParticipantsField,
  loadInjuryLookup,
  type EventInjuredParticipant,
} from '../../lib/injuries/scheduledMatchFlags'; // INJ-07

const RECENT_RESULTS_LIMIT = 5;

interface DashboardChampion {
  championshipId: string;
  championshipName: string;
  championName: string;
  championImageUrl?: string;
  /** The title's own picture, usually the belt. */
  championshipImageUrl?: string;
  playerId: string;
  wonDate?: string;
  defenses?: number;
}

interface DashboardEvent {
  eventId: string;
  name: string;
  date: string;
  eventType: string;
  venue?: string;
  matchCount?: number;
  /** INJ-07: injured participants on the card's scheduled matches. Only set when someone is. */
  injuredParticipants?: EventInjuredParticipant[];
}

interface DashboardMatch {
  matchId: string;
  date: string;
  matchType: string;
  stipulation?: string;
  isChampionship?: boolean;
  championshipName?: string;
  championshipImageUrl?: string;
  starRating?: number;
  ratingAverage?: number;
  ratingsCount?: number;
  matchOfTheNight?: boolean;
  winnerName: string;
  winnerImageUrl?: string;
  loserName: string;
  loserImageUrl?: string;
  isDraw: boolean;
  /** Everyone in a drawn match, as "A vs B". Only set when `isDraw` is true. */
  participantsName?: string;
  eventId?: string;
  /** Player ids per side, as booked. Only set when the match has sides. */
  teams?: string[][];
  /** Winning player ids, so a client can tell which side in `teams` won. Only set with `teams` (TTB-02). */
  winners?: string[];
  /** The tag team each side in `teams` was on the match date, aligned with `teams` (TTB-01). */
  sideTagTeams?: (SideTagTeam | null)[];
  /** True iff the calling user has rated this match. False for guests (RIV-24). */
  userHasRated: boolean;
  /** This user's rating for the match, or null if unrated / unauthenticated (RIV-24). */
  userRating: number | null;
  /** How the result was settled, so the UI can badge sim results (SREC-03). Absent on legacy rows. */
  resultSource?: 'manual' | 'simulation';
}

interface DashboardSeason {
  seasonId: string;
  name: string;
  startDate?: string;
  endDate?: string;
  status: string;
  matchesPlayed?: number;
}

interface DashboardQuickStats {
  totalPlayers: number;
  totalMatches: number;
  activeChampionships: number;
  mostWinsPlayer?: { name: string; wins: number };
}

interface DashboardResponse {
  currentChampions: DashboardChampion[];
  upcomingEvents: DashboardEvent[];
  inProgressEvents: DashboardEvent[];
  recentResults: DashboardMatch[];
  seasonInfo: DashboardSeason | null;
  quickStats: DashboardQuickStats;
  activeChallengesCount: number;
}

/** A player without a real wrestler name is shown by their own name. */
function resultDisplayName(player: Player | undefined): string {
  if (!player) return FORMER_MEMBER;
  return isNeedsWrestler(player.currentWrestler) ? player.name : player.currentWrestler;
}

export const handler: APIGatewayProxyHandler = async (event) => {
  try {
    const { competition: { championships, matches, stipulations }, roster: { players }, season: { seasons, standings: seasonStandings }, leagueOps: { events }, user: { challenges }, matchRatings } = getRepositories();

    // Fetch data with allSettled so a single bad data source doesn't blank
    // the whole dashboard — each list defaults to [] on failure and the
    // dashboard renders with whatever was reachable. The actual error gets
    // logged for the next pass to triage.
    const results = await Promise.allSettled([
      championships.list(),
      players.listWithDeleted(),
      seasons.list(),
      matches.list(),
      stipulations.list(),
      events.listByStatus('upcoming'),
      events.listByStatus('in-progress'),
      challenges.listByStatus('pending'),
    ]);
    const labels = [
      'championships', 'players', 'seasons', 'matches', 'stipulations',
      'upcoming events', 'in-progress events', 'pending challenges',
    ];
    const unwrap = <T>(idx: number, fallback: T): T => {
      const r = results[idx];
      if (r.status === 'fulfilled') return r.value as T;
      console.error(`Dashboard: ${labels[idx]} fetch failed:`, r.reason);
      return fallback;
    };
    const championshipList = unwrap<Championship[]>(0, []);
    const allPlayerRows = unwrap<Player[]>(1, []);
    const playerList = allPlayerRows.filter((p) => !p.deletedAt);
    const seasonList = unwrap<Awaited<ReturnType<typeof seasons.list>>>(2, []);
    const matchList = unwrap<Awaited<ReturnType<typeof matches.list>>>(3, []);
    const stipulationList = unwrap<Awaited<ReturnType<typeof stipulations.list>>>(4, []);
    const upcomingEventsList = unwrap<Awaited<ReturnType<typeof events.listByStatus>>>(5, []);
    const inProgressEventsList = unwrap<Awaited<ReturnType<typeof events.listByStatus>>>(6, []);
    const pendingChallengeList = unwrap<Awaited<ReturnType<typeof challenges.listByStatus>>>(7, []);

    // Only include players who have a wrestler assigned (exclude Fantasy-only users)
    const wrestlerPlayers = playerList.filter((p) => p.currentWrestler);

    // Roster-facing subset: players with a real wrestler name whose Cognito
    // user still holds the Wrestler role. Used for counts and leaderboards.
    // `resultPlayerMap` below deliberately keeps every player, deleted ones
    // included, so historical recent-results rows still resolve their names.
    const rosterPlayers = wrestlerPlayers.filter(hasWrestlerRole).filter(isPlayerVisible);

    const playerMap = new Map<string, Player>();
    for (const p of wrestlerPlayers) {
      if (p.playerId) playerMap.set(p.playerId, p);
    }

    const resultPlayerMap = new Map<string, Player>();
    for (const p of allPlayerRows) {
      if (p.playerId) resultPlayerMap.set(p.playerId, p);
    }

    const championshipMap = new Map<string, Championship>();
    for (const c of championshipList) {
      if (c.championshipId) championshipMap.set(c.championshipId, c);
    }

    const stipulationMap = new Map<string, string>();
    for (const s of stipulationList ?? []) {
      if (s.stipulationId && s.name) stipulationMap.set(s.stipulationId, s.name);
    }

    // Current champions: active championships with currentChampion.
    // wonDate is read from the open reign in ChampionshipHistory (the row
    // where lostDate is absent), NOT from Championships.updatedAt — that
    // field bumps on any championship edit (e.g. image upload) and is not
    // a reliable source of reign length.
    interface ChampionCandidate {
      championship: Championship;
      playerIds: string[];
      names: string[];
      imageUrl?: string;
    }
    const championCandidates: ChampionCandidate[] = [];
    for (const c of championshipList) {
      if (c.isActive === false) continue;
      const champ = c.currentChampion;
      if (!champ) continue;
      const playerIds = Array.isArray(champ) ? champ : [champ];
      const names: string[] = [];
      let imageUrl: string | undefined;
      for (const pid of playerIds) {
        // A hidden champion still holds the title, so it stays on the page
        // under their own name, as it does on the Championships page.
        const player = resultPlayerMap.get(pid);
        if (player) {
          names.push(resultDisplayName(player));
          if (player.imageUrl) imageUrl = player.imageUrl;
        }
      }
      if (names.length > 0) {
        championCandidates.push({ championship: c, playerIds, names, imageUrl });
      }
    }

    const currentReigns: (ChampionshipHistoryEntry | null)[] = await Promise.all(
      championCandidates.map((cand) =>
        championships.findCurrentReign(cand.championship.championshipId)
      )
    );

    const currentChampions: DashboardChampion[] = championCandidates.map(
      (cand, i) => {
        const reign = currentReigns[i];
        return {
          championshipId: cand.championship.championshipId,
          championshipName: cand.championship.name,
          championName: cand.names.join(' & '),
          championImageUrl: cand.imageUrl,
          championshipImageUrl: cand.championship.imageUrl,
          playerId: cand.playerIds[0] ?? '',
          wonDate: reign?.wonDate ?? undefined,
          defenses: reign?.defenses ?? cand.championship.defenses,
        };
      }
    );

    // Upcoming events (slice to 3 client-side)
    const upcomingEvents: DashboardEvent[] = upcomingEventsList
      .sort(
        (a, b) =>
          new Date(a.date).getTime() - new Date(b.date).getTime()
      )
      .slice(0, 3)
      .map((e) => ({
        eventId: e.eventId,
        name: e.name ?? 'Event',
        date: e.date,
        eventType: e.eventType ?? 'event',
        venue: e.venue,
        matchCount: e.matchCards?.length,
      }));

    // In-progress events
    const inProgressEvents: DashboardEvent[] = inProgressEventsList
      .sort(
        (a, b) =>
          new Date(a.date).getTime() - new Date(b.date).getTime()
      )
      .map((e) => ({
        eventId: e.eventId,
        name: e.name ?? 'Event',
        date: e.date,
        eventType: e.eventType ?? 'event',
        venue: e.venue,
        matchCount: e.matchCards?.length,
      }));

    // INJ-07: flag injured participants on the open events' scheduled
    // matches. Every player row is already loaded, so this adds at most the
    // injuries flag read.
    const openEventSources = [...upcomingEventsList, ...inProgressEventsList];
    const dashboardMatchesById = new Map(matchList.map((m) => [m.matchId, m]));
    const injuryLookup = await loadInjuryLookup(eventCardMatches(openEventSources, dashboardMatchesById), resultPlayerMap);
    if (injuryLookup) {
      const sourceEventsById = new Map(openEventSources.map((e) => [e.eventId, e]));
      for (const dashboardEvent of [...upcomingEvents, ...inProgressEvents]) {
        const source = sourceEventsById.get(dashboardEvent.eventId);
        if (source) Object.assign(dashboardEvent, eventInjuredParticipantsField(source, dashboardMatchesById, injuryLookup));
      }
    }

    // Recent results: the latest completed matches by match date, however old.
    // Older rows have no updatedAt, so it only breaks ties within a date.
    // Sim results stay in this list and carry `resultSource` for a badge.
    const completedMatches = matchList.filter(
      (m) =>
        m.status === 'completed' &&
        m.winners &&
        m.losers &&
        m.date
    );
    completedMatches.sort(
      (a, b) =>
        new Date(b.date).getTime() - new Date(a.date).getTime() ||
        (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')
    );
    const recentResultMatches = completedMatches.slice(0, RECENT_RESULTS_LIMIT);

    // RIV-24: batch-lookup the caller's ratings for the matches we're about
    // to project, so the FE rating widget renders in the right state without
    // N+1 follow-up calls. Public endpoint — guests get false/null for every
    // row. Wrapped defensively because getAuthContext reads requestContext,
    // which may be undefined for synthetic test events. Optionally verifies
    // the bearer token so authenticated callers actually get their state.
    if (event?.headers && (event.headers.Authorization || event.headers.authorization)) {
      await authenticate(event).catch(() => undefined);
    }
    const callerUserId = event?.requestContext
      ? (getAuthContext(event).sub || null)
      : null;
    let userRatingsByMatchId = new Map<string, number>();
    if (callerUserId && recentResultMatches.length > 0) {
      const matchIds = recentResultMatches.map((m) => m.matchId);
      const userRatings = await matchRatings.getByMatchIdsForUser(matchIds, callerUserId);
      userRatingsByMatchId = new Map(userRatings.map((r) => [r.matchId, r.rating]));
    }

    // TTB-01: bill tag sides by team name; one index load, only when needed.
    const tagTeamIndex = anyMatchHasTeams(recentResultMatches) ? await loadTagTeamIndex() : null;

    const recentResults: DashboardMatch[] = recentResultMatches.map((m) => {
      const winnerIds = matchWinners(m);
      const isDraw = Boolean(m.isDraw);
      const loserIds = m.losers!;
      const winnerName = (winnerIds || [])
        .map((id) => resultDisplayName(resultPlayerMap.get(id)))
        .filter(Boolean)
        .join(' & ');
      // Use " vs " for losers so triple threat / fatal four way read as "A vs B vs C" not "A vs B & C"
      const loserName = (loserIds || [])
        .map((id) => resultDisplayName(resultPlayerMap.get(id)))
        .filter(Boolean)
        .join(' vs ');
      const drawnSides = isDraw ? m.teams ?? m.participants.map((id) => [id]) : [];
      const participantsName = drawnSides
        .map((side) => side.map((id) => resultDisplayName(resultPlayerMap.get(id))).filter(Boolean).join(' & '))
        .filter(Boolean)
        .join(' vs ');
      const firstWinner = winnerIds?.[0];
      const firstLoser = loserIds?.[0];
      const champId = m.championshipId;
      const champ = champId ? championshipMap.get(champId) : undefined;
      const stipulationId = m.stipulationId;
      const stipulationName = stipulationId ? stipulationMap.get(stipulationId) : undefined;
      const matchType = m.matchFormat ?? m.matchType ?? 'singles';
      const isChampionship = Boolean(m.isChampionship && champId);
      const userRatingForMatch = userRatingsByMatchId.get(m.matchId);
      const hasSides = Boolean(m.teams && m.teams.length > 0);
      const sideTagTeams = hasSides && tagTeamIndex ? resolveSideTagTeams(m, tagTeamIndex) : undefined;
      return {
        matchId: m.matchId,
        date: m.date,
        matchType,
        stipulation: stipulationName,
        isChampionship,
        championshipName: champ ? champ.name : undefined,
        championshipImageUrl: champ?.imageUrl,
        starRating: m.starRating,
        ratingAverage: m.ratingAverage,
        ratingsCount: m.ratingsCount,
        matchOfTheNight: Boolean(m.matchOfTheNight),
        winnerName: winnerName || '\u2014',
        winnerImageUrl: firstWinner
          ? resultPlayerMap.get(firstWinner)?.imageUrl
          : undefined,
        loserName: loserName || '\u2014',
        loserImageUrl: firstLoser
          ? resultPlayerMap.get(firstLoser)?.imageUrl
          : undefined,
        isDraw,
        participantsName: participantsName || undefined,
        eventId: m.eventId,
        ...(hasSides && { teams: m.teams, winners: winnerIds }),
        ...(sideTagTeams && { sideTagTeams }),
        userHasRated: userRatingForMatch !== undefined,
        userRating: userRatingForMatch ?? null,
        ...(m.resultSource && { resultSource: m.resultSource }),
      };
    });

    // Active season
    const activeSeason = seasonList.find(
      (s) => s.status === 'active'
    );
    let seasonInfo: DashboardSeason | null = null;
    if (activeSeason) {
      const seasonMatches = matchList.filter(
        (m) => m.seasonId === activeSeason.seasonId && m.status === 'completed'
      );
      seasonInfo = {
        seasonId: activeSeason.seasonId,
        name: activeSeason.name,
        startDate: activeSeason.startDate,
        endDate: activeSeason.endDate,
        status: activeSeason.status,
        matchesPlayed: seasonMatches.length,
      };
    }

    // Quick stats
    const totalMatches = matchList.filter(
      (m) => m.status === 'completed'
    ).length;
    // Most wins counts official results only (SREC-03). The stored `wins`
    // counters already exclude sims, which go to `simWins` (SREC-01).
    let mostWinsPlayer: { name: string; wins: number } | undefined;
    if (activeSeason) {
      const standings = await seasonStandings.listBySeason(activeSeason.seasonId);
      let maxWins = 0;
      for (const s of standings) {
        const w = s.wins ?? 0;
        if (w > maxWins) {
          // Resolve before raising the bar: a hidden player must not claim
          // the slot *or* block a lower-scoring wrestler from taking it.
          const p = playerMap.get(s.playerId);
          if (!p || !hasWrestlerRole(p) || !isPlayerVisible(p)) continue;
          maxWins = w;
          mostWinsPlayer = {
            name: p.currentWrestler || p.name || '\u2014',
            wins: w,
          };
        }
      }
    } else {
      let maxWins = 0;
      for (const p of rosterPlayers) {
        const w = p.wins ?? 0;
        if (w > maxWins) {
          maxWins = w;
          mostWinsPlayer = {
            name: p.currentWrestler || p.name || '\u2014',
            wins: w,
          };
        }
      }
    }

    const quickStats: DashboardQuickStats = {
      totalPlayers: rosterPlayers.length,
      totalMatches,
      activeChampionships: championshipList.filter(
        (c) => c.isActive !== false
      ).length,
      mostWinsPlayer,
    };

    const response: DashboardResponse = {
      currentChampions,
      upcomingEvents,
      inProgressEvents,
      recentResults,
      seasonInfo,
      quickStats,
      activeChallengesCount: pendingChallengeList.length,
    };

    return success(response);
  } catch (err) {
    const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    console.error('Dashboard error:', detail, stack);
    return serverError('Failed to load dashboard data');
  }
};
