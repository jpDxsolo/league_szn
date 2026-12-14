import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  overallsListAll: vi.fn(),
  matchesListCompleted: vi.fn(),
  playersList: vi.fn(),
  seasonStandingsListBySeason: vi.fn(),
  listAllHistory: vi.fn(),
  findActiveSeason: vi.fn(),
}));

vi.mock('../../repositories', () => ({
  getRepositories: () => ({
    roster: {
      overalls: { listAll: mocks.overallsListAll },
      players: { list: mocks.playersList },
    },
    competition: {
      matches: { listCompleted: mocks.matchesListCompleted },
      championships: { listAllHistory: mocks.listAllHistory },
    },
    season: {
      seasons: { findActive: mocks.findActiveSeason },
      standings: { listBySeason: mocks.seasonStandingsListBySeason },
    },
  }),
}));

import { computeStandings, defaultStandingsView, rankOf, standingsRankFor } from '../computeStandings';

function win(matchId: string, winner: string, loser: string, date: string, seasonId?: string) {
  return {
    matchId, date, updatedAt: date, participants: [winner, loser], winners: [winner], losers: [loser],
    status: 'completed', ...(seasonId ? { seasonId } : {}),
  };
}

const players = [
  { playerId: 'p1', name: 'Alice', currentWrestler: 'W1', wins: 0, losses: 0, draws: 0, userId: 'u1', balance: 500 },
  { playerId: 'p2', name: 'Bob', currentWrestler: 'W2', wins: 0, losses: 0, draws: 0 },
  { playerId: 'p3', name: 'Carol', currentWrestler: 'W3', wins: 0, losses: 0, draws: 0 },
  { playerId: 'hidden', name: 'Hidden', currentWrestler: '', wins: 0, losses: 0, draws: 0 },
];

describe('rankOf', () => {
  const rows = [{ playerId: 'a', rank: 1 }, { playerId: 'b', rank: 2 }, { playerId: 'c', rank: 2 }];

  it('returns the listed rank, ties included', () => {
    expect(rankOf('a', rows)).toBe(1);
    expect(rankOf('c', rows)).toBe(2);
  });

  it('returns null for a player not in the table', () => {
    expect(rankOf('missing', rows)).toBeNull();
    expect(rankOf('a', [])).toBeNull();
  });
});

describe('computeStandings / standingsRankFor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.overallsListAll.mockResolvedValue([]);
    mocks.listAllHistory.mockResolvedValue([]);
    mocks.seasonStandingsListBySeason.mockResolvedValue([]);
    mocks.playersList.mockResolvedValue(players);
    mocks.matchesListCompleted.mockResolvedValue([
      // All time: Carol 2 wins, Bob 1 (m3), Alice 0.
      win('m1', 'p3', 'p1', '2026-01-01T00:00:00.000Z', 'old'),
      win('m2', 'p3', 'p2', '2026-01-02T00:00:00.000Z', 'old'),
      // Season s1: only Bob beats Alice.
      win('m3', 'p2', 'p1', '2026-02-01T00:00:00.000Z', 's1'),
    ]);
  });

  it('serves the public view when no caller is given', async () => {
    const result = await computeStandings();
    const alice = result.players.find((row) => row.playerId === 'p1');
    expect(alice).toBeDefined();
    expect(alice).not.toHaveProperty('balance');
    expect(result).not.toHaveProperty('seasonId');
  });

  it('opens on the active season when there is one', async () => {
    mocks.findActiveSeason.mockResolvedValue({ seasonId: 's1', status: 'active' });
    await expect(defaultStandingsView()).resolves.toEqual({ seasonId: 's1' });
    await expect(standingsRankFor('p2')).resolves.toEqual({ seasonId: 's1', rank: 1 });
    expect(mocks.seasonStandingsListBySeason).toHaveBeenCalledWith('s1');
  });

  it('falls back to all time when no season is active', async () => {
    mocks.findActiveSeason.mockResolvedValue(null);
    await expect(defaultStandingsView()).resolves.toEqual({ seasonId: null });
    await expect(standingsRankFor('p3')).resolves.toEqual({ seasonId: null, rank: 1 });
    await expect(standingsRankFor('p1')).resolves.toEqual({ seasonId: null, rank: 3 });
    expect(mocks.seasonStandingsListBySeason).not.toHaveBeenCalled();
  });

  it('gives a null rank to a player missing from the table', async () => {
    mocks.findActiveSeason.mockResolvedValue(null);
    await expect(standingsRankFor('hidden')).resolves.toEqual({ seasonId: null, rank: null });
    await expect(standingsRankFor('nobody')).resolves.toEqual({ seasonId: null, rank: null });
  });
});
