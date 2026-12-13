import { getRepositories } from '../../lib/repositories';
import {
  computeRecentFormAndStreak,
  type FormResult as SharedFormResult,
} from '../../lib/stats/recentFormAndStreak';
import { tallyResults, type WinLossDrawRecord } from '../../lib/stats/record';
import { FORMER_MEMBER, resolveBilledName } from '../../lib/needsWrestler';
import { isWithinLifetime } from '../../lib/stats/lifetime';
import { compareMatchesNewestFirst } from '../../lib/recentForm';
import { isOfficialResult } from '../../lib/matchResultSource';

export type FormResult = SharedFormResult;

export interface MatchRecord {
  matchId: string;
  date: string;
  matchFormat?: string;
  matchType?: string;
  participants: string[];
  teams?: string[][];
  winners?: string[];
  losers?: string[];
  isDraw?: boolean;
  isChampionship: boolean;
  championshipId?: string;
  status: string;
  seasonId?: string;
  updatedAt?: string;
  resultSource?: 'manual' | 'simulation';
}

export interface TagTeamRecord {
  [key: string]: unknown;
  tagTeamId: string;
  name: string;
  player1Id: string;
  player2Id: string;
  imageUrl?: string;
  status: string;
  wins: number;
  losses: number;
  draws: number;
  createdAt: string;
  updatedAt: string;
  dissolvedAt?: string;
}

/** The parts of a team that decide which matches belong to it. */
export type TagTeamLifetime = Pick<
  TagTeamRecord,
  'player1Id' | 'player2Id' | 'createdAt' | 'dissolvedAt'
>;

export interface TagTeamMatchResult {
  match: MatchRecord;
  result: FormResult;
  opponentTeamPlayerIds: string[];
}

/**
 * Checks if both members of a tag team are in the same team sub-array.
 * Returns the index of the team sub-array they share, or -1 if not found.
 */
function findTeamIndex(teams: string[][], player1Id: string, player2Id: string): number {
  for (let i = 0; i < teams.length; i++) {
    if (teams[i].includes(player1Id) && teams[i].includes(player2Id)) {
      return i;
    }
  }
  return -1;
}

/**
 * Determines the result of a match for a tag team based on winners/losers/isDraw.
 */
function getTagTeamResult(
  match: MatchRecord,
  player1Id: string,
  player2Id: string
): FormResult {
  if (match.isDraw) return 'D';
  const winners = match.winners || [];
  if (winners.includes(player1Id) || winners.includes(player2Id)) return 'W';
  const losers = match.losers || [];
  if (losers.includes(player1Id) || losers.includes(player2Id)) return 'L';
  return 'D';
}

/**
 * Scans all completed matches and finds those where a given tag team's
 * members competed together on the same team while that team existed.
 */
export function findTagTeamMatches(
  completedMatches: MatchRecord[],
  team: TagTeamLifetime
): TagTeamMatchResult[] {
  const { player1Id, player2Id } = team;
  const results: TagTeamMatchResult[] = [];

  for (const match of completedMatches) {
    if (!match.teams || match.teams.length === 0) continue;
    if (!isWithinLifetime(match.date, { createdAt: team.createdAt, endedAt: team.dissolvedAt })) continue;

    const teamIdx = findTeamIndex(match.teams, player1Id, player2Id);
    if (teamIdx === -1) continue;

    const result = getTagTeamResult(match, player1Id, player2Id);

    // Collect opponent player IDs from other teams
    const opponentTeamPlayerIds: string[] = [];
    for (let i = 0; i < match.teams.length; i++) {
      if (i !== teamIdx) {
        opponentTeamPlayerIds.push(...match.teams[i]);
      }
    }

    results.push({ match, result, opponentTeamPlayerIds });
  }

  return results;
}

/**
 * Computes recent form (last N results) and current streak.
 */
export function computeFormAndStreak(
  matchResults: TagTeamMatchResult[],
  limit: number
): { recentForm: FormResult[]; currentStreak: { type: FormResult; count: number } } {
  const sorted = [...matchResults].sort((a, b) => compareMatchesNewestFirst(a.match, b.match));

  return computeRecentFormAndStreak(sorted.map((r) => r.result), limit);
}

/**
 * A team's record from the matches its members fought together. Every tag team
 * response uses this, so the record agrees with the streak and match breakdown
 * shown beside it. The stored wins/losses/draws counters are not read for display.
 */
export function computeTagTeamRecord(
  matchResults: ReadonlyArray<TagTeamMatchResult>,
): WinLossDrawRecord {
  return tallyResults(matchResults.map((r) => r.result));
}

/**
 * Name of a team member for lists: the player's name, then the wrestler name
 * stored on the team, which outlives a deleted player row.
 */
export function resolveMemberName(
  player: { name?: string | null } | undefined,
  storedWrestlerName: string | undefined,
): string {
  return player?.name?.trim() || resolveBilledName(storedWrestlerName, null, FORMER_MEMBER);
}

/**
 * Fetches all completed matches via the matches repository.
 */
export async function fetchCompletedMatches(): Promise<MatchRecord[]> {
  const { competition: { matches } } = getRepositories();
  const items = await matches.listCompleted();
  return items as unknown as MatchRecord[];
}

/**
 * The results that count towards a team's record, form, head-to-head and
 * match-type stats: official results only, never sim-settled ones (SREC-03).
 * Match lists keep every result.
 */
export function officialTagTeamResults(matchResults: TagTeamMatchResult[]): TagTeamMatchResult[] {
  return matchResults.filter((r) => isOfficialResult(r.match));
}

/**
 * Builds a map of tagTeamId -> TagTeamMatchResult[] for all provided tag teams.
 * Only official results are included, since every caller uses the map for stats.
 */
export function buildTagTeamMatchMap(
  tagTeams: TagTeamRecord[],
  completedMatches: MatchRecord[]
): Map<string, TagTeamMatchResult[]> {
  const map = new Map<string, TagTeamMatchResult[]>();

  // Pre-filter official matches that have teams
  const teamMatches = completedMatches.filter(
    (m) => m.teams && m.teams.length > 0 && isOfficialResult(m)
  );

  for (const team of tagTeams) {
    const results = findTagTeamMatches(teamMatches, team);
    map.set(team.tagTeamId, results);
  }

  return map;
}
