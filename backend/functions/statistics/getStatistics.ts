import { APIGatewayProxyHandler } from 'aws-lambda';
import { getRepositories } from '../../lib/repositories';
import { computeHeadToHead, pairWinnerId } from '../../lib/headToHead';
import { matchWinners } from '../../lib/matchResult';
import { isOfficialResult } from '../../lib/matchResultSource';
import type { Match, Player, Championship, ChampionshipHistoryEntry } from '../../lib/repositories';
import { success, badRequest, serverError } from '../../lib/response';
import { isPlayerVisible } from '../../lib/needsWrestler';
import { wrestlerDisplayName } from '../../lib/playerDisplayName';

/** An active-threats holder: "Player (wrestler with nickname)". */
function holderLabel(player: Player): string {
  return `${player.name} (${wrestlerDisplayName(player)})`;
}

function normalizeMatchType(value?: string): string {
  const normalized = (value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  switch (normalized) {
    case 'singles':
      return 'single';
    case 'fatal4way':
      return 'fatalfourway';
    default:
      return normalized;
  }
}

function categorizeMatch(match: Match): string {
  // Map match formats to stat types — handle legacy matchType field
  const mt = (match.matchFormat || match.matchType || 'singles').toLowerCase();
  if (mt.includes('tag')) return 'tag';
  return 'singles';
}

function computeStreaks(
  matches: Match[],
  playerId: string
): { currentWinStreak: number; longestWinStreak: number; longestLossStreak: number; longestUnbeatenStreak: number } {
  // Sort by date ascending
  const sorted = [...matches].sort(
    (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
  );

  let currentWinStreak = 0;
  let longestWinStreak = 0;
  let longestLossStreak = 0;
  let tempWinStreak = 0;
  let tempLossStreak = 0;
  let longestUnbeatenStreak = 0;
  let tempUnbeatenStreak = 0;

  for (const match of sorted) {
    const isWin = matchWinners(match).includes(playerId);
    const isLoss = match.losers?.includes(playerId);

    tempUnbeatenStreak = isLoss && !isWin ? 0 : tempUnbeatenStreak + 1;
    longestUnbeatenStreak = Math.max(longestUnbeatenStreak, tempUnbeatenStreak);

    if (isWin) {
      tempWinStreak++;
      tempLossStreak = 0;
      longestWinStreak = Math.max(longestWinStreak, tempWinStreak);
    } else if (isLoss) {
      tempLossStreak++;
      tempWinStreak = 0;
      longestLossStreak = Math.max(longestLossStreak, tempLossStreak);
    } else {
      // Draw
      tempWinStreak = 0;
      tempLossStreak = 0;
    }
  }

  currentWinStreak = tempWinStreak;

  return { currentWinStreak, longestWinStreak, longestLossStreak, longestUnbeatenStreak };
}

function computePlayerStatistics(
  matches: Match[],
  playerId: string,
  statType: string
): {
  wins: number;
  losses: number;
  draws: number;
  matchesPlayed: number;
  winPercentage: number;
  currentWinStreak: number;
  longestWinStreak: number;
  longestLossStreak: number;
  longestUnbeatenStreak: number;
  firstMatchDate?: string;
  lastMatchDate?: string;
  championshipWins: number;
  championshipLosses: number;
} {
  let filtered: Match[];

  if (statType === 'overall') {
    filtered = matches.filter((m) => m.participants.includes(playerId));
  } else {
    filtered = matches.filter(
      (m) => m.participants.includes(playerId) && categorizeMatch(m) === statType
    );
  }

  const completed = filtered.filter((m) => m.status === 'completed');

  let wins = 0;
  let losses = 0;
  let draws = 0;
  let championshipWins = 0;
  let championshipLosses = 0;

  for (const match of completed) {
    const isWin = matchWinners(match).includes(playerId);
    const isLoss = match.losers?.includes(playerId);

    if (isWin) {
      wins++;
      if (match.isChampionship) championshipWins++;
    } else if (isLoss) {
      losses++;
      if (match.isChampionship) championshipLosses++;
    } else {
      draws++;
    }
  }

  const matchesPlayed = wins + losses + draws;
  const winPercentage = matchesPlayed > 0 ? (wins / matchesPlayed) * 100 : 0;

  const streaks = computeStreaks(completed, playerId);

  const dates = completed
    .map((m) => m.date)
    .sort();

  return {
    wins,
    losses,
    draws,
    matchesPlayed,
    winPercentage: Math.round(winPercentage * 10) / 10,
    ...streaks,
    firstMatchDate: dates[0] || undefined,
    lastMatchDate: dates[dates.length - 1] || undefined,
    championshipWins,
    championshipLosses,
  };
}

export const handler: APIGatewayProxyHandler = async (event) => {
  try {
    const { competition: { matches: matchesRepo, championships: championshipsRepo, matchTypes: matchTypesRepo, stipulations: stipulationsRepo }, roster: { players: playersRepo } } = getRepositories();

    const section = event.queryStringParameters?.section;
    const seasonId = event.queryStringParameters?.seasonId;

    if (!section) {
      return badRequest('Missing required query parameter: section (player-stats, head-to-head, leaderboards, records, championship-stats, achievements, match-ratings)');
    }

    // Load common data
    const [allPlayers, allMatches] = await Promise.all([
      playersRepo.list(),
      matchesRepo.list(),
    ]);

    // Only include players who have a real wrestler name.
    const players = allPlayers.filter(isPlayerVisible);

    // A hidden player's ID in the query reads as if nobody was selected.
    const hiddenPlayerIds = new Set(
      allPlayers.filter((p) => !isPlayerVisible(p)).map((p) => p.playerId),
    );
    const selectedPlayerId = (param: string): string | undefined => {
      const requestedId = event.queryStringParameters?.[param];
      return requestedId && !hiddenPlayerIds.has(requestedId) ? requestedId : undefined;
    };
    // SREC-03: every section counts official results only, so sim-settled
    // matches never reach the stats, leaderboards, records or ratings.
    const allCompletedMatches = allMatches.filter((m) => m.status === 'completed' && isOfficialResult(m));
    const completedMatches = seasonId ? allCompletedMatches.filter((m) => m.seasonId === seasonId) : allCompletedMatches;

    switch (section) {
      case 'player-stats': {
        const playerId = selectedPlayerId('playerId');

        // Return player list for dropdowns + stats for specific player
        const playerList = players.map((p) => ({
          playerId: p.playerId,
          name: p.name,
          wrestlerName: wrestlerDisplayName(p),
        }));

        if (!playerId) {
          return success({ players: playerList });
        }

        const statTypes = ['overall', 'singles', 'tag', 'ladder', 'cage'] as const;
        const stats = statTypes.map((statType) => ({
          playerId,
          statType,
          ...computePlayerStatistics(completedMatches, playerId, statType),
          updatedAt: new Date().toISOString(),
        }));

        // Championship stats for this player
        const champHistory = await championshipsRepo.listAllHistory();

        const playerChampHistory = champHistory.filter((h) => {
          const champ = h.champion;
          if (Array.isArray(champ)) return champ.includes(playerId);
          return champ === playerId;
        });

        // Group by championship
        const champGroups: Record<string, ChampionshipHistoryEntry[]> = {};
        for (const h of playerChampHistory) {
          if (!champGroups[h.championshipId]) champGroups[h.championshipId] = [];
          champGroups[h.championshipId].push(h);
        }

        const championships = await championshipsRepo.list();

        const championshipStats = Object.entries(champGroups).map(([champId, reigns]) => {
          const now = new Date();
          const championship = championships.find((c) => c.championshipId === champId);
          const currentChamp = championship?.currentChampion;
          const isCurrentlyHolding = Array.isArray(currentChamp)
            ? currentChamp.includes(playerId)
            : currentChamp === playerId;

          const reignDays = reigns.map((r) => {
            if (r.daysHeld != null) return r.daysHeld;
            const won = new Date(r.wonDate);
            const lost = r.lostDate ? new Date(r.lostDate) : now;
            return Math.floor((lost.getTime() - won.getTime()) / (1000 * 60 * 60 * 24));
          });

          const totalDaysHeld = reignDays.reduce((a, b) => a + b, 0);
          const longestReign = Math.max(...reignDays, 0);
          const shortestReign = reignDays.length > 0 ? Math.min(...reignDays) : 0;
          const totalDefenses = reigns.reduce((sum, r) => sum + (r.defenses || 0), 0);
          const mostDefensesInReign = Math.max(...reigns.map((r) => r.defenses || 0), 0);

          const dates = reigns.map((r) => r.wonDate).sort();

          return {
            playerId,
            championshipId: champId,
            championshipName: championship?.name || champId,
            totalReigns: reigns.length,
            totalDaysHeld,
            longestReign,
            shortestReign,
            totalDefenses,
            mostDefensesInReign,
            firstWonDate: dates[0] || undefined,
            lastWonDate: dates[dates.length - 1] || undefined,
            currentlyHolding: isCurrentlyHolding,
            updatedAt: new Date().toISOString(),
          };
        });

        // Achievements for this player
        const playerAchievements = computeAchievements(
          playerId,
          stats,
          championshipStats,
          completedMatches,
          champHistory,
          championships,
          players
        );

        return success({
          players: playerList,
          statistics: stats,
          championshipStats,
          achievements: playerAchievements,
        });
      }

      case 'head-to-head': {
        const player1Id = selectedPlayerId('player1Id');
        const player2Id = selectedPlayerId('player2Id');

        const playerList = players.map((p) => ({
          playerId: p.playerId,
          name: p.name,
          wrestlerName: wrestlerDisplayName(p),
        }));

        if (!player1Id || !player2Id) {
          return success({ players: playerList });
        }

        const h2h = computeHeadToHead(completedMatches, player1Id, player2Id);
        const championshipMatches = h2h.matches.filter((m) => m.isChampionship).length;

        // Recent results (last 5). Mirrors the record above: a match neither
        // player won has no winner here, so it reads as a draw between the pair.
        const recentResults = h2h.matches.slice(0, 5).map((m) => ({
          matchId: m.matchId,
          winnerId: pairWinnerId(m, player1Id, player2Id) ?? '',
          date: m.date,
        }));

        // Also get overall stats for both players
        const p1Stats = {
          playerId: player1Id,
          statType: 'overall' as const,
          ...computePlayerStatistics(completedMatches, player1Id, 'overall'),
          updatedAt: new Date().toISOString(),
        };

        const p2Stats = {
          playerId: player2Id,
          statType: 'overall' as const,
          ...computePlayerStatistics(completedMatches, player2Id, 'overall'),
          updatedAt: new Date().toISOString(),
        };

        const headToHead = h2h.totalMatches > 0 ? {
          matchupKey: `${player1Id}-vs-${player2Id}`,
          player1Id,
          player2Id,
          player1Wins: h2h.player1Wins,
          player2Wins: h2h.player2Wins,
          draws: h2h.draws,
          totalMatches: h2h.totalMatches,
          lastMatchDate: h2h.lastMatchDate,
          lastMatchId: h2h.lastMatchId,
          championshipMatches,
          recentResults,
          updatedAt: new Date().toISOString(),
        } : null;

        return success({
          players: playerList,
          headToHead,
          player1Stats: p1Stats,
          player2Stats: p2Stats,
        });
      }

      case 'leaderboards': {
        const playerList = players.map((p) => ({
          playerId: p.playerId,
          name: p.name,
          wrestlerName: wrestlerDisplayName(p),
        }));

        // Compute overall stats for all players
        const allPlayerStats = players.map((p) => ({
          ...p,
          ...computePlayerStatistics(completedMatches, p.playerId, 'overall'),
        }));

        // Championship history for longest reign
        const champHistory = await championshipsRepo.listAllHistory();

        // Most wins
        const mostWins = [...allPlayerStats]
          .sort((a, b) => b.wins - a.wins)
          .map((p, i) => ({
            playerId: p.playerId,
            playerName: p.name,
            wrestlerName: wrestlerDisplayName(p),
            value: p.wins,
            rank: i + 1,
          }));

        // Best win percentage (min 1 match)
        const bestWinPercentage = [...allPlayerStats]
          .filter((p) => p.matchesPlayed > 0)
          .sort((a, b) => b.winPercentage - a.winPercentage)
          .map((p, i) => ({
            playerId: p.playerId,
            playerName: p.name,
            wrestlerName: wrestlerDisplayName(p),
            value: p.winPercentage,
            rank: i + 1,
          }));

        // Longest streak
        const longestStreak = [...allPlayerStats]
          .sort((a, b) => b.longestWinStreak - a.longestWinStreak)
          .map((p, i) => ({
            playerId: p.playerId,
            playerName: p.name,
            wrestlerName: wrestlerDisplayName(p),
            value: p.longestWinStreak,
            rank: i + 1,
          }));

        // Most championships
        const mostChampionships = [...allPlayerStats]
          .sort((a, b) => b.championshipWins - a.championshipWins)
          .map((p, i) => ({
            playerId: p.playerId,
            playerName: p.name,
            wrestlerName: wrestlerDisplayName(p),
            value: p.championshipWins,
            rank: i + 1,
          }));

        // Longest reign
        const playerLongestReign: { playerId: string; name: string; wrestlerName: string; longestReign: number }[] = players.map((p) => {
          const reigns = champHistory.filter((h) => {
            const champ = h.champion;
            if (Array.isArray(champ)) return champ.includes(p.playerId);
            return champ === p.playerId;
          });

          const now = new Date();
          const reignDays = reigns.map((r) => {
            if (r.daysHeld != null) return r.daysHeld;
            const won = new Date(r.wonDate);
            const lost = r.lostDate ? new Date(r.lostDate) : now;
            return Math.floor((lost.getTime() - won.getTime()) / (1000 * 60 * 60 * 24));
          });

          return {
            playerId: p.playerId,
            name: p.name,
            wrestlerName: wrestlerDisplayName(p),
            longestReign: reignDays.length > 0 ? Math.max(...reignDays) : 0,
          };
        });

        const longestReignLeaderboard = [...playerLongestReign]
          .sort((a, b) => b.longestReign - a.longestReign)
          .map((p, i) => ({
            playerId: p.playerId,
            playerName: p.name,
            wrestlerName: p.wrestlerName,
            value: p.longestReign,
            rank: i + 1,
          }));

        return success({
          players: playerList,
          leaderboards: {
            mostWins,
            bestWinPercentage,
            longestStreak,
            mostChampionships,
            longestReign: longestReignLeaderboard,
          },
        });
      }

      case 'records': {
        // Compute stats for all players
        const allPlayerStats = players.map((p) => ({
          ...p,
          ...computePlayerStatistics(completedMatches, p.playerId, 'overall'),
        }));

        const champHistory = await championshipsRepo.listAllHistory();

        const now = new Date();

        // Per-match-type stats for all players
        const matchTypes = ['singles', 'tag', 'ladder', 'cage'] as const;
        const allMatchTypeStats = players.flatMap((p) =>
          matchTypes.map((mt) => ({
            ...p,
            matchType: mt,
            ...computePlayerStatistics(completedMatches, p.playerId, mt),
          }))
        );

        // Overall records
        const mostWinsPlayer = [...allPlayerStats].sort((a, b) => b.wins - a.wins)[0];
        const highestWinPctPlayer = [...allPlayerStats].filter((p) => p.matchesPlayed >= 5).sort((a, b) => b.winPercentage - a.winPercentage)[0];
        const mostMatchesPlayer = [...allPlayerStats].sort((a, b) => b.matchesPlayed - a.matchesPlayed)[0];
        const fewestLossesPlayer = [...allPlayerStats].filter((p) => p.matchesPlayed >= 10).sort((a, b) => a.losses - b.losses)[0];

        // Championship records
        const allReignDays = champHistory.map((r) => {
          const days = r.daysHeld != null ? r.daysHeld : Math.floor((((r.lostDate ? new Date(r.lostDate) : now).getTime()) - new Date(r.wonDate).getTime()) / (1000 * 60 * 60 * 24));
          return { ...r, days };
        });

        const playerChampWins = players.map((p) => ({
          ...p,
          champWins: allPlayerStats.find((s) => s.playerId === p.playerId)?.championshipWins || 0,
        }));
        const mostChampWinsPlayer = [...playerChampWins].sort((a, b) => b.champWins - a.champWins)[0];

        const longestReignRecord = allReignDays.length > 0 ? [...allReignDays].sort((a, b) => b.days - a.days)[0] : undefined;
        const longestReignPlayer = longestReignRecord ? players.find((p) => {
          const champ = longestReignRecord.champion;
          if (Array.isArray(champ)) return champ.includes(p.playerId);
          return champ === p.playerId;
        }) : undefined;

        const totalDefensesByPlayer = players.map((p) => {
          const reigns = champHistory.filter((h) => {
            const champ = h.champion;
            if (Array.isArray(champ)) return champ.includes(p.playerId);
            return champ === p.playerId;
          });
          return { ...p, totalDefenses: reigns.reduce((sum, r) => sum + (r.defenses || 0), 0) };
        });
        const mostDefensesPlayer = [...totalDefensesByPlayer].sort((a, b) => b.totalDefenses - a.totalDefenses)[0];

        const mostDefensesInReign = allReignDays.length > 0 ? [...champHistory].sort((a, b) => (b.defenses || 0) - (a.defenses || 0))[0] : undefined;
        const mostDefensesInReignPlayer = mostDefensesInReign ? players.find((p) => {
          const champ = mostDefensesInReign.champion;
          if (Array.isArray(champ)) return champ.includes(p.playerId);
          return champ === p.playerId;
        }) : undefined;

        // Streak records
        const longestWinStreakPlayer = [...allPlayerStats].sort((a, b) => b.longestWinStreak - a.longestWinStreak)[0];
        const longestActiveStreakPlayer = [...allPlayerStats].sort((a, b) => b.currentWinStreak - a.currentWinStreak)[0];
        const longestLossStreakPlayer = [...allPlayerStats].sort((a, b) => b.longestLossStreak - a.longestLossStreak)[0];

        const longestUnbeatenPlayer = [...allPlayerStats].sort((a, b) => b.longestUnbeatenStreak - a.longestUnbeatenStreak)[0];

        // Match type records
        const mostSinglesWins = [...allMatchTypeStats].filter((s) => s.matchType === 'singles').sort((a, b) => b.wins - a.wins)[0];
        const mostTagWins = [...allMatchTypeStats].filter((s) => s.matchType === 'tag').sort((a, b) => b.wins - a.wins)[0];
        const bestCageRecord = [...allMatchTypeStats].filter((s) => s.matchType === 'cage' && s.matchesPlayed >= 3).sort((a, b) => b.winPercentage - a.winPercentage)[0];
        const mostLadderWins = [...allMatchTypeStats].filter((s) => s.matchType === 'ladder').sort((a, b) => b.wins - a.wins)[0];

        function makeRecord(name: string, player: Player | undefined, value: number | string, desc: string) {
          return {
            recordName: name,
            holderName: player?.name || 'N/A',
            wrestlerName: player ? wrestlerDisplayName(player) : 'N/A',
            value,
            date: new Date().toISOString().split('T')[0],
            description: desc,
          };
        }

        const records: Record<string, ReturnType<typeof makeRecord>[]> = {
          overall: [
            makeRecord('Most Career Wins', mostWinsPlayer, mostWinsPlayer?.wins || 0, 'All-time leader in total victories across all match types'),
            makeRecord('Highest Win Percentage', highestWinPctPlayer, highestWinPctPlayer ? `${highestWinPctPlayer.winPercentage}%` : '0%', 'Best winning percentage among players with 5+ matches'),
            makeRecord('Most Matches Played', mostMatchesPlayer, mostMatchesPlayer?.matchesPlayed || 0, 'Total matches competed in across all types'),
            makeRecord('Fewest Losses (10+ matches)', fewestLossesPlayer, fewestLossesPlayer?.losses || 0, 'Fewest losses among players with 10+ matches played'),
          ],
          championships: [
            makeRecord('Most Championship Wins', mostChampWinsPlayer, mostChampWinsPlayer?.champWins || 0, 'Most championship victories across all titles'),
            makeRecord('Longest Single Reign', longestReignPlayer, longestReignRecord ? `${longestReignRecord.days} days` : '0 days', 'Longest consecutive championship reign'),
            makeRecord('Most Title Defenses', mostDefensesPlayer, mostDefensesPlayer?.totalDefenses || 0, 'Most successful title defenses across all reigns'),
            makeRecord('Most Defenses in Single Reign', mostDefensesInReignPlayer, mostDefensesInReign?.defenses || 0, 'Most title defenses during a single championship reign'),
          ],
          streaks: [
            makeRecord('Longest Win Streak', longestWinStreakPlayer, longestWinStreakPlayer?.longestWinStreak || 0, 'Most consecutive victories without a loss or draw'),
            makeRecord('Longest Active Win Streak', longestActiveStreakPlayer, longestActiveStreakPlayer?.currentWinStreak || 0, 'Current longest active winning streak'),
            makeRecord('Longest Loss Streak', longestLossStreakPlayer, longestLossStreakPlayer?.longestLossStreak || 0, 'Most consecutive losses (a record nobody wants)'),
            makeRecord('Longest Unbeaten Streak', longestUnbeatenPlayer, longestUnbeatenPlayer?.longestUnbeatenStreak || 0, 'Most consecutive matches without a loss (wins + draws)'),
          ],
          matchTypes: [
            makeRecord('Most Singles Wins', mostSinglesWins, mostSinglesWins?.wins || 0, 'Most victories in singles competition'),
            makeRecord('Most Tag Team Wins', mostTagWins, mostTagWins?.wins || 0, 'Most victories in tag team matches'),
            makeRecord('Best Cage Match Record', bestCageRecord, bestCageRecord ? `${bestCageRecord.winPercentage}%` : '0%', 'Highest win percentage in cage matches (3+ matches)'),
            makeRecord('Most Ladder Match Wins', mostLadderWins, mostLadderWins?.wins || 0, 'Most victories in ladder matches'),
          ],
        };

        // Active threats - find runner-ups
        const activeThreats: { recordName: string; currentHolder: string; currentValue: number | string; threatPlayer: string; threatValue: number | string; gapDescription: string }[] = [];

        const sortedByWins = [...allPlayerStats].sort((a, b) => b.wins - a.wins);
        if (sortedByWins.length >= 2) {
          activeThreats.push({
            recordName: 'Most Career Wins',
            currentHolder: holderLabel(sortedByWins[0]),
            currentValue: sortedByWins[0].wins,
            threatPlayer: holderLabel(sortedByWins[1]),
            threatValue: sortedByWins[1].wins,
            gapDescription: `${sortedByWins[0].wins - sortedByWins[1].wins} wins behind`,
          });
        }

        if (longestActiveStreakPlayer && longestActiveStreakPlayer.currentWinStreak > 0) {
          activeThreats.push({
            recordName: 'Longest Win Streak',
            currentHolder: holderLabel(longestWinStreakPlayer),
            currentValue: longestWinStreakPlayer.longestWinStreak,
            threatPlayer: holderLabel(longestActiveStreakPlayer),
            threatValue: `${longestActiveStreakPlayer.currentWinStreak} active`,
            gapDescription: `Currently on a ${longestActiveStreakPlayer.currentWinStreak}-match streak`,
          });
        }

        const sortedByChampWins = [...playerChampWins].sort((a, b) => b.champWins - a.champWins);
        if (sortedByChampWins.length >= 2 && sortedByChampWins[0].champWins > 0) {
          activeThreats.push({
            recordName: 'Most Championship Wins',
            currentHolder: holderLabel(sortedByChampWins[0]),
            currentValue: sortedByChampWins[0].champWins,
            threatPlayer: holderLabel(sortedByChampWins[1]),
            threatValue: sortedByChampWins[1].champWins,
            gapDescription: `${sortedByChampWins[0].champWins - sortedByChampWins[1].champWins} title win(s) behind`,
          });
        }

        return success({ records, activeThreats });
      }

      case 'achievements': {
        const playerId = selectedPlayerId('playerId');

        const playerList = players.map((p) => ({
          playerId: p.playerId,
          name: p.name,
          wrestlerName: wrestlerDisplayName(p),
        }));

        if (!playerId) {
          return success({ players: playerList, allAchievements: getAllAchievementDefinitions() });
        }

        const statTypes = ['overall', 'singles', 'tag', 'ladder', 'cage'] as const;
        const stats = statTypes.map((statType) => ({
          playerId,
          statType,
          ...computePlayerStatistics(completedMatches, playerId, statType),
          updatedAt: new Date().toISOString(),
        }));

        const [champHistory, championships] = await Promise.all([
          championshipsRepo.listAllHistory(),
          championshipsRepo.list(),
        ]);

        const playerChampHistory = champHistory.filter((h) => {
          const champ = h.champion;
          if (Array.isArray(champ)) return champ.includes(playerId);
          return champ === playerId;
        });

        const champGroups: Record<string, ChampionshipHistoryEntry[]> = {};
        for (const h of playerChampHistory) {
          if (!champGroups[h.championshipId]) champGroups[h.championshipId] = [];
          champGroups[h.championshipId].push(h);
        }

        const now = new Date();
        const championshipStats = Object.entries(champGroups).map(([champId, reigns]) => {
          const championship = championships.find((c) => c.championshipId === champId);
          const currentChamp = championship?.currentChampion;
          const isCurrentlyHolding = Array.isArray(currentChamp)
            ? currentChamp.includes(playerId)
            : currentChamp === playerId;

          const reignDays = reigns.map((r) => {
            if (r.daysHeld != null) return r.daysHeld;
            const won = new Date(r.wonDate);
            const lost = r.lostDate ? new Date(r.lostDate) : now;
            return Math.floor((lost.getTime() - won.getTime()) / (1000 * 60 * 60 * 24));
          });

          return {
            playerId,
            championshipId: champId,
            totalReigns: reigns.length,
            totalDaysHeld: reignDays.reduce((a, b) => a + b, 0),
            longestReign: Math.max(...reignDays, 0),
            shortestReign: reignDays.length > 0 ? Math.min(...reignDays) : 0,
            totalDefenses: reigns.reduce((sum, r) => sum + (r.defenses || 0), 0),
            mostDefensesInReign: Math.max(...reigns.map((r) => r.defenses || 0), 0),
            currentlyHolding: isCurrentlyHolding,
          };
        });

        const playerAchievements = computeAchievements(
          playerId,
          stats,
          championshipStats,
          completedMatches,
          champHistory,
          championships,
          players
        );

        return success({
          players: playerList,
          allAchievements: getAllAchievementDefinitions(),
          achievements: playerAchievements,
        });
      }

      case 'match-ratings': {
        const ratedMatches = allCompletedMatches.filter(
          (m): m is Match & { starRating: number } => typeof m.starRating === 'number'
        );
        const sorted = [...ratedMatches].sort(
          (a, b) => (b.starRating ?? 0) - (a.starRating ?? 0)
        );
        const highestRatedMatches = sorted.slice(0, 20).map((m) => ({
          matchId: m.matchId,
          date: m.date,
          starRating: m.starRating,
          ratingsCount: m.ratingsCount,
          matchOfTheNight: m.matchOfTheNight ?? false,
          participants: m.participants,
          winners: m.winners,
          losers: m.losers,
        }));

        const playerRatingSums = new Map<string, { sum: number; count: number }>();
        for (const m of ratedMatches) {
          const rating = m.starRating ?? 0;
          for (const pid of m.participants) {
            const cur = playerRatingSums.get(pid) ?? { sum: 0, count: 0 };
            playerRatingSums.set(pid, { sum: cur.sum + rating, count: cur.count + 1 });
          }
        }
        const visiblePlayerIds = new Set(players.map((p) => p.playerId));
        const playerAverageRatings = Array.from(playerRatingSums.entries())
          .filter(([playerId]) => visiblePlayerIds.has(playerId))
          .map(([playerId, { sum, count }]) => ({
            playerId,
            averageRating: Math.round((sum / count) * 10) / 10,
            matchCount: count,
          }))
          .sort((a, b) => b.averageRating - a.averageRating);

        return success({
          highestRatedMatches,
          playerAverageRatings,
        });
      }

      case 'match-types': {
        const selectedMatchTypeId = event.queryStringParameters?.matchTypeId;
        const selectedStipulationId = event.queryStringParameters?.stipulationId;

        const [matchTypesList, stipulationsList] = await Promise.all([
          matchTypesRepo.list(),
          stipulationsRepo.list(),
        ]);

        const selectedMatchType = selectedMatchTypeId
          ? matchTypesList.find((mt) => mt.matchTypeId === selectedMatchTypeId)
          : undefined;
        if (selectedMatchTypeId && !selectedMatchType) {
          return badRequest(`Unknown matchTypeId: ${selectedMatchTypeId}`);
        }

        const selectedStipulation = selectedStipulationId
          ? stipulationsList.find((s) => s.stipulationId === selectedStipulationId)
          : undefined;
        if (selectedStipulationId && !selectedStipulation) {
          return badRequest(`Unknown stipulationId: ${selectedStipulationId}`);
        }

        const filteredMatches = completedMatches.filter((match) => {
          if (selectedMatchType) {
            const selectedMatchTypeName = normalizeMatchType(selectedMatchType.name);
            const matchTypeName = normalizeMatchType(match.matchFormat || match.matchType || '');
            if (!matchTypeName || matchTypeName !== selectedMatchTypeName) {
              return false;
            }
          }

          if (selectedStipulationId && match.stipulationId !== selectedStipulationId) {
            return false;
          }

          return true;
        });

        const leaderboard = players
          .map((p) => {
            const stats = computePlayerStatistics(filteredMatches, p.playerId, 'overall');
            return {
              playerId: p.playerId,
              playerName: p.name,
              wrestlerName: wrestlerDisplayName(p),
              wins: stats.wins,
              losses: stats.losses,
              draws: stats.draws,
              matchesPlayed: stats.matchesPlayed,
              winPercentage: stats.winPercentage,
            };
          })
          .filter((s) => s.matchesPlayed > 0)
          .sort((a, b) => {
            if (b.winPercentage !== a.winPercentage) return b.winPercentage - a.winPercentage;
            return b.wins - a.wins;
          })
          .map((s, i) => ({ ...s, rank: i + 1 }));

        return success({
          leaderboard,
          appliedFilters: {
            seasonId: seasonId || undefined,
            matchTypeId: selectedMatchTypeId || undefined,
            matchTypeName: selectedMatchType?.name,
            stipulationId: selectedStipulationId || undefined,
            stipulationName: selectedStipulation?.name,
          },
        });
      }

      default:
        return badRequest(`Unknown section: ${section}. Valid sections: player-stats, head-to-head, leaderboards, records, achievements, match-ratings, match-types`);
    }
  } catch (err) {
    console.error('Error computing statistics:', err);
    return serverError('Failed to compute statistics');
  }
};

function getAllAchievementDefinitions() {
  return [
    { achievementId: 'a1', achievementName: 'First Victory', achievementType: 'milestone', description: 'Win your first match', icon: '🏆' },
    { achievementId: 'a2', achievementName: 'Double Digits', achievementType: 'milestone', description: 'Reach 10 wins', icon: '🔟' },
    { achievementId: 'a3', achievementName: 'Half Century', achievementType: 'milestone', description: 'Reach 50 wins', icon: '5️⃣' },
    { achievementId: 'a4', achievementName: 'Century Mark', achievementType: 'milestone', description: 'Play 100 matches', icon: '💯' },
    { achievementId: 'a5', achievementName: 'Iron Man', achievementType: 'milestone', description: 'Play 100 matches', icon: '💯' },
    { achievementId: 'a18', achievementName: 'Best in the World', achievementType: 'milestone', description: 'Achieve a 10+ win streak', icon: '🌍' },
    { achievementId: 'a6', achievementName: 'Unstoppable Force', achievementType: 'record', description: 'Win 15 matches in a row', icon: '🔥' },
    { achievementId: 'a7', achievementName: 'Dominant Champion', achievementType: 'record', description: 'Hold a championship for 180+ days', icon: '👑' },
    { achievementId: 'a8', achievementName: 'Title Collector', achievementType: 'record', description: 'Win championships 9 or more times', icon: '🎖️' },
    { achievementId: 'a9', achievementName: 'Grand Slam', achievementType: 'record', description: 'Hold every championship at least once', icon: '🏅' },
    { achievementId: 'a10', achievementName: 'The Workhorse', achievementType: 'record', description: 'Compete in every event for a full season', icon: '🐴' },
    { achievementId: 'a11', achievementName: 'Main Eventer', achievementType: 'special', description: 'Win 5 championship matches in a row', icon: '⭐' },
    { achievementId: 'a12', achievementName: 'Cage Master', achievementType: 'special', description: 'Win 5+ cage matches', icon: '🔒' },
    { achievementId: 'a13', achievementName: 'Deadman Walking', achievementType: 'special', description: 'Win a match after losing 4 in a row', icon: '💀' },
    { achievementId: 'a14', achievementName: 'Never Give Up', achievementType: 'special', description: 'Come back from a 0-5 head-to-head deficit to tie the series', icon: '💪' },
    { achievementId: 'a15', achievementName: 'Peoples Champion', achievementType: 'special', description: 'Win 3 different championships', icon: '🎤' },
    { achievementId: 'a16', achievementName: 'The Game', achievementType: 'special', description: 'Win a championship match via submission in a cage', icon: '🎮' },
    { achievementId: 'a17', achievementName: 'Showstopper', achievementType: 'special', description: 'Win 3 ladder matches in a row', icon: '🌟' },
  ];
}

function computeAchievements(
  playerId: string,
  stats: { statType: string; wins: number; matchesPlayed: number; longestWinStreak: number; longestLossStreak: number; championshipWins: number }[],
  championshipStats: { championshipId: string; totalReigns: number; longestReign: number; totalDaysHeld: number }[],
  completedMatches: Match[],
  allChampHistory: ChampionshipHistoryEntry[],
  allChampionships: Championship[],
  _players: Player[]
) {
  const earned: { playerId: string; achievementId: string; achievementName: string; achievementType: string; description: string; earnedAt: string; icon: string; metadata?: Record<string, unknown> }[] = [];
  const overall = stats.find((s) => s.statType === 'overall');
  const cageStats = stats.find((s) => s.statType === 'cage');
  const now = new Date().toISOString().split('T')[0];

  if (!overall) return earned;

  // a1: First Victory - win >= 1
  if (overall.wins >= 1) {
    earned.push({ playerId, achievementId: 'a1', achievementName: 'First Victory', achievementType: 'milestone', description: 'Win your first match', earnedAt: now, icon: '🏆' });
  }

  // a2: Double Digits - 10 wins
  if (overall.wins >= 10) {
    earned.push({ playerId, achievementId: 'a2', achievementName: 'Double Digits', achievementType: 'milestone', description: 'Reach 10 wins', earnedAt: now, icon: '🔟' });
  }

  // a3: Half Century - 50 wins
  if (overall.wins >= 50) {
    earned.push({ playerId, achievementId: 'a3', achievementName: 'Half Century', achievementType: 'milestone', description: 'Reach 50 wins', earnedAt: now, icon: '5️⃣' });
  }

  // a4/a5: Century Mark / Iron Man - 100 matches
  if (overall.matchesPlayed >= 100) {
    earned.push({ playerId, achievementId: 'a4', achievementName: 'Century Mark', achievementType: 'milestone', description: 'Play 100 matches', earnedAt: now, icon: '💯' });
    earned.push({ playerId, achievementId: 'a5', achievementName: 'Iron Man', achievementType: 'milestone', description: 'Play 100 matches', earnedAt: now, icon: '💯' });
  }

  // a18: Best in the World - 10+ win streak
  if (overall.longestWinStreak >= 10) {
    earned.push({ playerId, achievementId: 'a18', achievementName: 'Best in the World', achievementType: 'milestone', description: 'Achieve a 10+ win streak', earnedAt: now, icon: '🌍', metadata: { streakLength: overall.longestWinStreak } });
  }

  // a6: Unstoppable Force - 15 match win streak
  if (overall.longestWinStreak >= 15) {
    earned.push({ playerId, achievementId: 'a6', achievementName: 'Unstoppable Force', achievementType: 'record', description: 'Win 15 matches in a row', earnedAt: now, icon: '🔥' });
  }

  // a7: Dominant Champion - 180+ day reign
  const hasLongReign = championshipStats.some((cs) => cs.longestReign >= 180);
  if (hasLongReign) {
    earned.push({ playerId, achievementId: 'a7', achievementName: 'Dominant Champion', achievementType: 'record', description: 'Hold a championship for 180+ days', earnedAt: now, icon: '👑' });
  }

  // a8: Title Collector - 9+ championship wins
  if (overall.championshipWins >= 9) {
    earned.push({ playerId, achievementId: 'a8', achievementName: 'Title Collector', achievementType: 'record', description: 'Win championships 9 or more times', earnedAt: now, icon: '🎖️' });
  }

  // a9: Grand Slam - hold every championship at least once
  const activeChampionships = allChampionships.filter((c) => c.isActive !== false);
  if (activeChampionships.length > 0) {
    const heldChampionships = new Set(championshipStats.filter((cs) => cs.totalReigns > 0).map((cs) => cs.championshipId));
    const hasAll = activeChampionships.every((c) => heldChampionships.has(c.championshipId));
    if (hasAll) {
      earned.push({ playerId, achievementId: 'a9', achievementName: 'Grand Slam', achievementType: 'record', description: 'Hold every championship at least once', earnedAt: now, icon: '🏅' });
    }
  }

  // a12: Cage Master - 5+ cage match wins
  if (cageStats && cageStats.wins >= 5) {
    earned.push({ playerId, achievementId: 'a12', achievementName: 'Cage Master', achievementType: 'special', description: 'Win 5+ cage matches', earnedAt: now, icon: '🔒' });
  }

  // a13: Deadman Walking - win after losing 4 in a row
  if (overall.longestLossStreak >= 4 && overall.wins > 0) {
    // Check if there's a win after a 4+ loss streak
    const playerMatches = completedMatches
      .filter((m) => m.participants.includes(playerId))
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    let lossStreak = 0;
    let hadComebackAfterFour = false;
    for (const m of playerMatches) {
      if (m.losers?.includes(playerId)) {
        lossStreak++;
      } else if (matchWinners(m).includes(playerId)) {
        if (lossStreak >= 4) hadComebackAfterFour = true;
        lossStreak = 0;
      } else {
        lossStreak = 0;
      }
    }
    if (hadComebackAfterFour) {
      earned.push({ playerId, achievementId: 'a13', achievementName: 'Deadman Walking', achievementType: 'special', description: 'Win a match after losing 4 in a row', earnedAt: now, icon: '💀' });
    }
  }

  // a15: Peoples Champion - hold 3 different championships
  const uniqueChampionships = new Set(
    allChampHistory
      .filter((h) => {
        const champ = h.champion;
        if (Array.isArray(champ)) return champ.includes(playerId);
        return champ === playerId;
      })
      .map((h) => h.championshipId)
  );
  if (uniqueChampionships.size >= 3) {
    earned.push({ playerId, achievementId: 'a15', achievementName: 'Peoples Champion', achievementType: 'special', description: 'Win 3 different championships', earnedAt: now, icon: '🎤' });
  }

  return earned;
}
