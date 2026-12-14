import { getRepositories } from '../repositories';
import type { Championship, ContenderRanking, Player, TagTeam } from '../repositories/types';
import { isPlayerVisible } from '../needsWrestler';
import { buildTagTeamIndex, pairKey, resolveTeamForPair } from '../tagTeams/resolveTagTeams';

export type ContenderPlayerRecord = Pick<Player, 'playerId' | 'name' | 'currentWrestler' | 'nickname' | 'imageUrl'>;

/**
 * One row of a contender list as the Contenders page shows it. `rank` is the
 * shown rank: the stored order (manual overrides are already applied when the
 * rankings are recalculated) renumbered 1..N after the champion and hidden or
 * missing entities are dropped.
 */
export type RankedContenderEntry =
  | { kind: 'player'; rank: number; ranking: ContenderRanking; player: ContenderPlayerRecord }
  | { kind: 'tagTeam'; rank: number; ranking: ContenderRanking; team: TagTeam };

export interface RankedContenders {
  championship: Championship;
  isTagTitle: boolean;
  /** The stored rows, unfiltered. */
  rankings: ContenderRanking[];
  /** The shown list, in rank order. */
  entries: RankedContenderEntry[];
  championIdList: string[];
  /** The team holding a tag title, when one can be resolved. */
  championTeam: TagTeam | null;
  /** Ranked singles contenders and the singles champion. */
  playersById: ReadonlyMap<string, ContenderPlayerRecord>;
  /** Tag titles only: members of every ranked team and the champions (soft-deleted ones included). */
  membersById: ReadonlyMap<string, ContenderPlayerRecord>;
}

export function toIdList(currentChampion: Championship['currentChampion']): string[] {
  if (!currentChampion) return [];
  return Array.isArray(currentChampion) ? currentChampion.filter(Boolean) : [currentChampion];
}

/** The registered tag team holding the title, if one is recorded. */
function readCurrentTagTeamId(championship: Championship): string | undefined {
  return championship.currentTagTeamId || undefined;
}

/**
 * Which team holds the tag title: `currentTagTeamId` when recorded, otherwise
 * the team the two champions form today.
 */
function resolveChampionTeam(
  championship: Championship,
  championIds: string[],
  teams: readonly TagTeam[],
): TagTeam | null {
  const recordedId = readCurrentTagTeamId(championship);
  if (recordedId) {
    const recorded = teams.find((t) => t.tagTeamId === recordedId);
    if (recorded) return recorded;
  }
  if (championIds.length !== 2) return null;
  return resolveTeamForPair(buildTagTeamIndex(teams), championIds[0], championIds[1], new Date().toISOString());
}

const isTagRow = (ranking: ContenderRanking): boolean => (ranking.entityType ?? 'player') === 'tagTeam';

/**
 * The contender list for one championship exactly as `GET /championships/{id}/contenders`
 * ranks it. Returns null when the championship does not exist.
 */
export async function rankedContenders(championshipId: string): Promise<RankedContenders | null> {
  const { competition: { championships, contenders }, roster: { players, tagTeams } } = getRepositories();

  const championship = await championships.findById(championshipId);
  if (!championship) return null;

  const isTagTitle = championship.type === 'tag';

  // A tag title also loads every tag team once (dissolved ones included, so
  // older rows still resolve).
  const [rankings, allTeams] = await Promise.all([
    contenders.listByChampionshipRanked(championshipId),
    isTagTitle ? tagTeams.listAll() : Promise.resolve<TagTeam[]>([]),
  ]);

  const teamsById = new Map(allTeams.map((t) => [t.tagTeamId, t]));
  const currentChampion = championship.currentChampion;
  const championIdList = toIdList(currentChampion);
  const championTeam = isTagTitle ? resolveChampionTeam(championship, championIdList, allTeams) : null;

  // Player contenders plus the singles champion. Tag members are loaded below.
  const playerIds = new Set<string>();
  for (const ranking of rankings) {
    if (!isTagRow(ranking)) playerIds.add(ranking.playerId);
  }

  if (currentChampion && !isTagTitle) {
    if (Array.isArray(currentChampion)) {
      currentChampion.forEach((id) => playerIds.add(id));
    } else {
      playerIds.add(currentChampion);
    }
  }

  const playersById = new Map<string, ContenderPlayerRecord>();
  for (const playerId of playerIds) {
    const player = await players.findById(playerId);
    if (player) {
      playersById.set(playerId, player);
    }
  }

  // Tag titles: the members of every ranked team and the champions, fetched in
  // one parallel pass. Soft-deleted players still resolve so older teams keep
  // their member names.
  const membersById = new Map<string, ContenderPlayerRecord>();
  if (isTagTitle) {
    const memberIds = new Set<string>(championIdList);
    if (championIdList.length === 0 && championTeam) {
      memberIds.add(championTeam.player1Id);
      memberIds.add(championTeam.player2Id);
    }
    for (const ranking of rankings) {
      if (!isTagRow(ranking)) continue;
      const team = teamsById.get(ranking.tagTeamId ?? ranking.playerId);
      if (team) {
        memberIds.add(team.player1Id);
        memberIds.add(team.player2Id);
      }
    }
    const loaded = await Promise.all([...memberIds].map((id) => players.findByIdWithDeleted(id)));
    for (const member of loaded) {
      if (member) membersById.set(member.playerId, member);
    }
  }

  // Exclude the current champion and hidden or deleted players. Ranks are
  // renumbered, so dropping rows leaves no gaps. A stored ranking can outlive
  // its player or team, so a missing one is dropped too. A dissolved team
  // still has its record, so its row keeps its name.
  const championIds = new Set<string>(championIdList);
  const championPair = championIdList.length === 2 ? pairKey(championIdList[0], championIdList[1]) : null;

  const isChampionTeam = (team: TagTeam): boolean =>
    (championTeam !== null && team.tagTeamId === championTeam.tagTeamId) ||
    (championPair !== null && pairKey(team.player1Id, team.player2Id) === championPair);

  type UnrankedEntry =
    | { kind: 'player'; ranking: ContenderRanking; player: ContenderPlayerRecord }
    | { kind: 'tagTeam'; ranking: ContenderRanking; team: TagTeam };

  const filtered = rankings.flatMap((ranking): UnrankedEntry[] => {
    if (isTagRow(ranking)) {
      const team = teamsById.get(ranking.tagTeamId ?? ranking.playerId);
      if (!team || isChampionTeam(team)) return [];
      return [{ kind: 'tagTeam', ranking, team }];
    }
    if (championIds.has(ranking.playerId)) return [];
    const player = playersById.get(ranking.playerId);
    return player && isPlayerVisible(player) ? [{ kind: 'player', ranking, player }] : [];
  });

  const entries = filtered.map((entry, index): RankedContenderEntry => ({ ...entry, rank: index + 1 }));

  return {
    championship,
    isTagTitle,
    rankings,
    entries,
    championIdList,
    championTeam,
    playersById,
    membersById,
  };
}

/**
 * The player's shown rank on every active championship's contender list:
 * singles titles by their own row, tag titles by the row of their active tag
 * team. Null when they are not listed (or hold the title).
 */
export async function contenderRanksFor(playerId: string): Promise<Record<string, number | null>> {
  const { competition: { championships } } = getRepositories();
  const activeChampionships = await championships.listActive();
  const lists = await Promise.all(
    activeChampionships.map((championship) => rankedContenders(championship.championshipId)),
  );

  const ranks: Record<string, number | null> = {};
  activeChampionships.forEach((championship, index) => {
    const list = lists[index];
    ranks[championship.championshipId] = list ? contenderRankOf(playerId, list.entries) : null;
  });
  return ranks;
}

/** The player's shown rank in one list: their own row, or their active tag team's. */
export function contenderRankOf(playerId: string, entries: readonly RankedContenderEntry[]): number | null {
  const found = entries.find((entry) => entry.kind === 'player'
    ? entry.ranking.playerId === playerId
    : entry.team.status === 'active' && (entry.team.player1Id === playerId || entry.team.player2Id === playerId));
  return found?.rank ?? null;
}
