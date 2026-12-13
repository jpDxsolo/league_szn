import { APIGatewayProxyHandler } from 'aws-lambda';
import { getRepositories } from '../../lib/repositories';
import type { Match, Player } from '../../lib/repositories';
import { success, serverError } from '../../lib/response';
import { isPlayerVisible } from '../../lib/needsWrestler';
import { wrestlerDisplayName } from '../../lib/playerDisplayName';
import { matchWinners } from '../../lib/matchResult';

const MIN_MATCHES_FOR_RIVALRY = 3;
const MAX_RIVALRIES_RETURNED = 20;

interface RivalryAgg {
  player1Id: string;
  player2Id: string;
  player1Wins: number;
  player2Wins: number;
  draws: number;
  matchCount: number;
  lastMatchDate: string;
  championshipMatches: number;
  recentMatchIds: string[];
}

function pairKey(id1: string, id2: string): string {
  return [id1, id2].sort().join('|');
}

function intensityBadge(matchCount: number): 'heatingUp' | 'intense' | 'historic' {
  if (matchCount >= 8) return 'historic';
  if (matchCount >= 5) return 'intense';
  return 'heatingUp';
}

export const handler: APIGatewayProxyHandler = async (event) => {
  try {
    const { competition: { matches }, roster: { players } } = getRepositories();
    const seasonId = event.queryStringParameters?.seasonId;

    const [allPlayers, allMatches] = await Promise.all([
      players.list(),
      matches.list(),
    ]);

    // Only include players who have a real wrestler name (exclude Fantasy-only users)
    const filteredPlayers = allPlayers.filter((p: Player) => isPlayerVisible(p));
    let completed = allMatches.filter((m: Match) => m.status === 'completed');
    if (seasonId) {
      completed = completed.filter((m: Match) => m.seasonId === seasonId);
    }

    const playerMap = new Map(filteredPlayers.map((p: Player) => [p.playerId, p]));

    const aggMap = new Map<string, RivalryAgg>();

    for (const match of completed) {
      const participants = match.participants || [];
      if (participants.length !== 2) continue;
      const [a, b] = participants;
      const key = pairKey(a, b);
      const existing = aggMap.get(key);
      const winners = matchWinners(match);
      const isDraw = !winners.includes(a) && !winners.includes(b);

      if (!existing) {
        aggMap.set(key, {
          player1Id: a,
          player2Id: b,
          player1Wins: winners.includes(a) ? 1 : 0,
          player2Wins: winners.includes(b) ? 1 : 0,
          draws: isDraw ? 1 : 0,
          matchCount: 1,
          lastMatchDate: match.date,
          championshipMatches: match.isChampionship ? 1 : 0,
          recentMatchIds: [match.matchId],
        });
      } else {
        // Participant order varies between matches, so credit by player id.
        existing.player1Wins += winners.includes(existing.player1Id) ? 1 : 0;
        existing.player2Wins += winners.includes(existing.player2Id) ? 1 : 0;
        existing.draws += isDraw ? 1 : 0;
        existing.matchCount += 1;
        if (new Date(match.date) > new Date(existing.lastMatchDate)) {
          existing.lastMatchDate = match.date;
        }
        if (match.isChampionship) existing.championshipMatches += 1;
        existing.recentMatchIds.push(match.matchId);
      }
    }

    const rivalries = Array.from(aggMap.values())
      .filter((r) => r.matchCount >= MIN_MATCHES_FOR_RIVALRY)
      // Before the slice, so a dropped pair doesn't cost a visible rivalry its place.
      .filter((r) => playerMap.has(r.player1Id) && playerMap.has(r.player2Id))
      .map((r) => {
        const sorted = [...r.recentMatchIds].sort(
          (id1, id2) => {
            const m1 = completed.find((m) => m.matchId === id1);
            const m2 = completed.find((m) => m.matchId === id2);
            const d1 = m1 ? new Date(m1.date).getTime() : 0;
            const d2 = m2 ? new Date(m2.date).getTime() : 0;
            return d2 - d1;
          }
        );
        return {
          ...r,
          recentMatchIds: sorted.slice(0, 5),
        };
      })
      .sort((a, b) => {
        const scoreA = a.matchCount * 2 + (a.championshipMatches > 0 ? 3 : 0) + new Date(a.lastMatchDate).getTime() / 1e12;
        const scoreB = b.matchCount * 2 + (b.championshipMatches > 0 ? 3 : 0) + new Date(b.lastMatchDate).getTime() / 1e12;
        return scoreB - scoreA;
      })
      .slice(0, MAX_RIVALRIES_RETURNED)
      .map((r) => {
        const p1 = playerMap.get(r.player1Id);
        const p2 = playerMap.get(r.player2Id);
        return {
          player1Id: r.player1Id,
          player2Id: r.player2Id,
          player1: p1 ? { playerId: p1.playerId, name: p1.name, wrestlerName: wrestlerDisplayName(p1), imageUrl: p1.imageUrl } : undefined,
          player2: p2 ? { playerId: p2.playerId, name: p2.name, wrestlerName: wrestlerDisplayName(p2), imageUrl: p2.imageUrl } : undefined,
          player1Wins: r.player1Wins,
          player2Wins: r.player2Wins,
          draws: r.draws,
          matchCount: r.matchCount,
          lastMatchDate: r.lastMatchDate,
          championshipMatches: r.championshipMatches,
          recentMatchIds: r.recentMatchIds,
          intensityBadge: intensityBadge(r.matchCount),
        };
      });

    return success({ rivalries });
  } catch (err) {
    console.error('Error computing rivalries:', err);
    return serverError('Failed to load rivalries');
  }
};
