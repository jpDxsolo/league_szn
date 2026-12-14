import { APIGatewayProxyHandler } from 'aws-lambda';
import type { ContenderRanking, TagTeam } from '../../lib/repositories/types';
import { success, badRequest, notFound, serverError } from '../../lib/response';
import { FORMER_MEMBER } from '../../lib/needsWrestler';
import { wrestlerDisplayName } from '../../lib/playerDisplayName';
import { rankedContenders, type ContenderPlayerRecord } from '../../lib/contenders/rankedContenders';

// ─── Response shapes ────────────────────────────────────────────────
//
// Singles rows and the singles champion block carry no `entityType` / `type`
// field, so singles responses stay exactly as they were. Tag rows carry
// `entityType: 'tagTeam'` and the tag champion block `type: 'tagTeam'`.

/** One member of a tag team, on a contender row or the champion block. */
export interface ContenderMember {
  playerId: string;
  playerName: string;
  wrestlerName: string;
  imageUrl: string | null;
}

interface ContenderRowStats {
  rank: number;
  rankingScore: number;
  winPercentage: number;
  currentStreak: number;
  matchesInPeriod: number;
  winsInPeriod: number;
  previousRank: number | null;
  movement: number;
  isNew: boolean;
  isOverridden: boolean;
  overrideType: string | null;
  organicRank: number | null;
}

/**
 * A tag-team contender row. `playerId` is the tagTeamId (the rankings table
 * key). `playerName` / `wrestlerName` / `imageUrl` are display fallbacks for
 * clients that don't know about tag rows yet: the team name, the members'
 * player names joined with " & ", and the team image.
 */
export interface TagTeamContenderRow extends ContenderRowStats {
  entityType: 'tagTeam';
  playerId: string;
  tagTeamId: string;
  tagTeamName: string;
  tagTeamImageUrl: string | null;
  /** The team's status today. A dissolved team can still have a stored row. */
  tagTeamStatus: TagTeam['status'];
  members: [ContenderMember, ContenderMember];
  playerName: string;
  wrestlerName: string;
  imageUrl: string | null;
}

/**
 * The champion block for a tag title, built from the full `currentChampion`
 * array. `tagTeamId` / `tagTeamName` are null when the holders are not a
 * known tag team. The display fallbacks follow the contender row rules.
 */
export interface TagTeamChampion {
  type: 'tagTeam';
  tagTeamId: string | null;
  tagTeamName: string | null;
  tagTeamImageUrl: string | null;
  members: ContenderMember[];
  playerName: string;
  wrestlerName: string;
  imageUrl: string | null;
}

type PlayerRecord = ContenderPlayerRecord;

// ─── Helpers ────────────────────────────────────────────────────────

function rowStats(ranking: ContenderRanking, adjustedRank: number): ContenderRowStats {
  const previousRank = ranking.previousRank ?? null;
  const isNew = previousRank === null || previousRank === undefined;
  const movement = isNew ? 0 : (previousRank as number) - adjustedRank;
  return {
    rank: adjustedRank,
    rankingScore: ranking.rankingScore,
    winPercentage: ranking.winPercentage,
    currentStreak: ranking.currentStreak,
    matchesInPeriod: ranking.matchesInPeriod,
    winsInPeriod: ranking.winsInPeriod,
    previousRank,
    movement,
    isNew,
    isOverridden: ranking.isOverridden || false,
    overrideType: ranking.overrideType || null,
    organicRank: ranking.organicRank || null,
  };
}

function toMember(playerId: string, player: PlayerRecord | undefined, fallbackWrestler?: string): ContenderMember {
  if (!player) {
    return { playerId, playerName: FORMER_MEMBER, wrestlerName: fallbackWrestler || FORMER_MEMBER, imageUrl: null };
  }
  return {
    playerId: player.playerId,
    playerName: player.name,
    wrestlerName: wrestlerDisplayName(player),
    imageUrl: player.imageUrl || null,
  };
}

function teamMembers(team: TagTeam, membersById: ReadonlyMap<string, PlayerRecord>): [ContenderMember, ContenderMember] {
  return [
    toMember(team.player1Id, membersById.get(team.player1Id), team.player1WrestlerName),
    toMember(team.player2Id, membersById.get(team.player2Id), team.player2WrestlerName),
  ];
}

function joinNames(names: string[]): string {
  return names.join(' & ');
}

// ─── Handler ────────────────────────────────────────────────────────

export const handler: APIGatewayProxyHandler = async (event) => {
  try {
    const championshipId = event.pathParameters?.championshipId;

    if (!championshipId) {
      return badRequest('Championship ID is required');
    }

    // ------------------------------------------------------------------
    // 1-4. Validate the championship and load its shown contender list
    // ------------------------------------------------------------------
    const ranked = await rankedContenders(championshipId);

    if (!ranked) {
      return notFound('Championship not found');
    }

    const {
      championship, isTagTitle, rankings, entries: filteredRankings,
      championIdList, championTeam, playersById: playersMap, membersById,
    } = ranked;
    const currentChampion = championship.currentChampion;

    // ------------------------------------------------------------------
    // 5. Build the current champion object
    // ------------------------------------------------------------------
    let currentChampionData: Record<string, unknown> | TagTeamChampion | null = null;

    if (isTagTitle) {
      const holderIds = championIdList.length > 0
        ? championIdList
        : championTeam ? [championTeam.player1Id, championTeam.player2Id] : [];
      if (holderIds.length > 0) {
        const members = holderIds.map((id) => {
          const fallback = championTeam?.player1Id === id
            ? championTeam.player1WrestlerName
            : championTeam?.player2Id === id ? championTeam.player2WrestlerName : undefined;
          return toMember(id, membersById.get(id), fallback);
        });
        const tagTeamImageUrl = championTeam?.imageUrl || null;
        currentChampionData = {
          type: 'tagTeam',
          tagTeamId: championTeam?.tagTeamId ?? null,
          tagTeamName: championTeam?.name ?? null,
          tagTeamImageUrl,
          members,
          playerName: joinNames(members.map((m) => m.playerName)),
          wrestlerName: championTeam?.name ?? joinNames(members.map((m) => m.wrestlerName)),
          imageUrl: tagTeamImageUrl,
        };
      }
    } else if (currentChampion) {
      const championId = Array.isArray(currentChampion) ? currentChampion[0] : currentChampion;
      const championPlayer = playersMap.get(championId);

      if (championPlayer) {
        currentChampionData = {
          playerId: championPlayer.playerId,
          playerName: championPlayer.name,
          wrestlerName: wrestlerDisplayName(championPlayer),
          imageUrl: championPlayer.imageUrl || null,
        };
      }
    }

    // ------------------------------------------------------------------
    // 6. Build the enriched contender list (champion and hidden players
    //    already dropped, ranks renumbered)
    // ------------------------------------------------------------------
    const contendersList = filteredRankings.map((entry) => {
      const adjustedRank = entry.rank;

      if (entry.kind === 'tagTeam') {
        const { ranking, team } = entry;
        const { rank, ...stats } = rowStats(ranking, adjustedRank);
        const members = teamMembers(team, membersById);
        const tagTeamImageUrl = team.imageUrl || null;
        const tagRow: TagTeamContenderRow = {
          rank,
          entityType: 'tagTeam',
          playerId: ranking.playerId,
          tagTeamId: team.tagTeamId,
          tagTeamName: team.name,
          tagTeamImageUrl,
          tagTeamStatus: team.status,
          members,
          playerName: joinNames(members.map((m) => m.playerName)),
          wrestlerName: team.name,
          imageUrl: tagTeamImageUrl,
          ...stats,
        };
        return tagRow;
      }

      const { ranking, player } = entry;
      const previousRank = ranking.previousRank ?? null;
      const isNew = previousRank === null || previousRank === undefined;
      const movement = isNew ? 0 : (previousRank as number) - adjustedRank;

      return {
        rank: adjustedRank,
        playerId: ranking.playerId,
        playerName: player.name,
        wrestlerName: wrestlerDisplayName(player),
        imageUrl: player.imageUrl || null,
        rankingScore: ranking.rankingScore,
        winPercentage: ranking.winPercentage,
        currentStreak: ranking.currentStreak,
        matchesInPeriod: ranking.matchesInPeriod,
        winsInPeriod: ranking.winsInPeriod,
        previousRank: previousRank,
        movement,
        isNew,
        isOverridden: ranking.isOverridden || false,
        overrideType: ranking.overrideType || null,
        organicRank: ranking.organicRank || null,
      };
    });

    // ------------------------------------------------------------------
    // 7. Determine the most recent calculatedAt timestamp
    // ------------------------------------------------------------------
    const calculatedAt =
      rankings.length > 0
        ? rankings.reduce<string>(
            (latest, r) => (r.calculatedAt > latest ? r.calculatedAt : latest),
            rankings[0].calculatedAt
          )
        : null;

    return success({
      championshipId,
      championshipName: championship.name || championshipId,
      divisionId: (championship as unknown as Record<string, unknown>).divisionId || null,
      currentChampion: currentChampionData,
      contenders: contendersList,
      calculatedAt,
    });
  } catch (err) {
    console.error('Error fetching contenders:', err);
    return serverError('Failed to fetch contenders');
  }
};
