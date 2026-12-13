import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Context, Callback } from 'aws-lambda';

const {
  mockChampionshipsList,
  mockPlayersList,
  mockSeasonsList,
  mockMatchesList,
  mockStipulationsList,
  mockEventsListByStatus,
  mockChallengesListByStatus,
  mockChampionshipsFindCurrentReign,
  mockSeasonStandingsListBySeason,
  mockGetByMatchIdsForUser,
  mockTagTeamsListAll,
} = vi.hoisted(() => ({
  mockChampionshipsList: vi.fn(),
  mockPlayersList: vi.fn(),
  mockSeasonsList: vi.fn(),
  mockMatchesList: vi.fn(),
  mockStipulationsList: vi.fn(),
  mockEventsListByStatus: vi.fn(),
  mockChallengesListByStatus: vi.fn(),
  mockChampionshipsFindCurrentReign: vi.fn(),
  mockSeasonStandingsListBySeason: vi.fn(),
  mockGetByMatchIdsForUser: vi.fn(),
  mockTagTeamsListAll: vi.fn(),
}));

vi.mock('../../../lib/repositories', () => ({
  getRepositories: () => ({
    competition: {
      championships: { list: mockChampionshipsList, findCurrentReign: mockChampionshipsFindCurrentReign },
      matches: { list: mockMatchesList },
      stipulations: { list: mockStipulationsList },
    },
    roster: {
      players: { listWithDeleted: mockPlayersList },
      tagTeams: { listAll: mockTagTeamsListAll },
    },
    season: {
      seasons: { list: mockSeasonsList },
      standings: { listBySeason: mockSeasonStandingsListBySeason },
    },
    leagueOps: {
      events: { listByStatus: mockEventsListByStatus },
    },
    user: {
      challenges: { listByStatus: mockChallengesListByStatus },
    },
    matchRatings: {
      getByMatchIdsForUser: mockGetByMatchIdsForUser,
    },
  }),
}));

import { handler as getDashboard } from '../getDashboard';

const ctx = {} as Context;
const cb: Callback = () => {};

describe('getDashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockChampionshipsList.mockResolvedValue([]);
    mockPlayersList.mockResolvedValue([]);
    mockSeasonsList.mockResolvedValue([]);
    mockMatchesList.mockResolvedValue([]);
    mockStipulationsList.mockResolvedValue([]);
    mockEventsListByStatus.mockResolvedValue([]);
    mockChallengesListByStatus.mockResolvedValue([]);
    mockChampionshipsFindCurrentReign.mockResolvedValue(null);
    mockSeasonStandingsListBySeason.mockResolvedValue([]);
    mockGetByMatchIdsForUser.mockResolvedValue([]);
    mockTagTeamsListAll.mockResolvedValue([]);
  });

  it('returns 200 with all dashboard sections', async () => {
    const result = await getDashboard({} as never, ctx, cb);

    expect(result!.statusCode).toBe(200);
    const body = JSON.parse(result!.body);
    expect(body).toHaveProperty('currentChampions');
    expect(body).toHaveProperty('upcomingEvents');
    expect(body).toHaveProperty('inProgressEvents');
    expect(body).toHaveProperty('recentResults');
    expect(body).toHaveProperty('seasonInfo');
    expect(body).toHaveProperty('quickStats');
    expect(body).toHaveProperty('activeChallengesCount');
    expect(Array.isArray(body.currentChampions)).toBe(true);
    expect(Array.isArray(body.upcomingEvents)).toBe(true);
    expect(Array.isArray(body.inProgressEvents)).toBe(true);
    expect(Array.isArray(body.recentResults)).toBe(true);
    expect(body.quickStats).toMatchObject({
      totalPlayers: 0,
      totalMatches: 0,
      activeChampionships: 0,
    });
    expect(body.activeChallengesCount).toBe(0);
  });

  it('excludes role-less players from totalPlayers and most-wins', async () => {
    mockPlayersList.mockResolvedValue([
      { playerId: 'p1', name: 'Alice', currentWrestler: 'A', wins: 5, hasWrestlerRole: true },
      { playerId: 'p2', name: 'Demoted', currentWrestler: 'B', wins: 99, hasWrestlerRole: false },
      { playerId: 'p3', name: 'Unsynced', currentWrestler: 'C', wins: 1 },
    ]);

    const result = await getDashboard({} as never, ctx, cb);

    expect(result!.statusCode).toBe(200);
    const body = JSON.parse(result!.body);
    // Demoted is not counted, and does not take the most-wins slot despite
    // having the highest total.
    expect(body.quickStats.totalPlayers).toBe(2);
    expect(body.quickStats.mostWinsPlayer).toMatchObject({ name: 'A', wins: 5 });
  });

  describe('sim results (SREC-03)', () => {
    const players = [
      { playerId: 'p1', name: 'Alice', currentWrestler: 'A', wins: 2, hasWrestlerRole: true },
      { playerId: 'p2', name: 'Bob', currentWrestler: 'B', wins: 1, simWins: 5, hasWrestlerRole: true },
    ];

    it('keeps sim results in recent results, tagged with resultSource', async () => {
      const manualDate = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      const simDate = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      mockPlayersList.mockResolvedValue(players);
      mockMatchesList.mockResolvedValue([
        { matchId: 'manual', date: manualDate, status: 'completed', winners: ['p1'], losers: ['p2'], resultSource: 'manual' },
        { matchId: 'sim', date: simDate, status: 'completed', winners: ['p2'], losers: ['p1'], resultSource: 'simulation' },
      ]);

      const body = JSON.parse((await getDashboard({} as never, ctx, cb))!.body);

      expect(body.recentResults.map((r: { matchId: string; resultSource?: string }) => [r.matchId, r.resultSource]))
        .toEqual([['sim', 'simulation'], ['manual', 'manual']]);
    });

    it('ranks most wins by official wins only (no active season)', async () => {
      mockPlayersList.mockResolvedValue(players);

      const body = JSON.parse((await getDashboard({} as never, ctx, cb))!.body);

      expect(body.quickStats.mostWinsPlayer).toEqual({ name: 'A', wins: 2 });
    });

    it('ranks most wins by official season wins only (active season)', async () => {
      mockPlayersList.mockResolvedValue(players);
      mockSeasonsList.mockResolvedValue([{ seasonId: 's1', name: 'S1', status: 'active' }]);
      mockSeasonStandingsListBySeason.mockResolvedValue([
        { seasonId: 's1', playerId: 'p1', wins: 1, losses: 0, draws: 0 },
        { seasonId: 's1', playerId: 'p2', wins: 0, losses: 1, draws: 0, simWins: 4 },
      ]);

      const body = JSON.parse((await getDashboard({} as never, ctx, cb))!.body);

      expect(body.quickStats.mostWinsPlayer).toEqual({ name: 'A', wins: 1 });
    });
  });

  it('still resolves names of role-less players on recent results', async () => {
    const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    mockMatchesList.mockResolvedValue([
      {
        matchId: 'm1', date: recent, updatedAt: recent, status: 'completed',
        winners: ['p1'], losers: ['p2'], matchFormat: 'singles',
      },
    ]);
    mockPlayersList.mockResolvedValue([
      { playerId: 'p1', name: 'Alice', currentWrestler: 'A', hasWrestlerRole: true },
      { playerId: 'p2', name: 'Demoted', currentWrestler: 'B', hasWrestlerRole: false },
    ]);

    const result = await getDashboard({} as never, ctx, cb);

    expect(result!.statusCode).toBe(200);
    const body = JSON.parse(result!.body);
    expect(body.recentResults).toHaveLength(1);
    // History keeps its participants even though B no longer counts.
    expect(JSON.stringify(body.recentResults[0])).toContain('B');
  });

  describe('drawn recent results', () => {
    const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    beforeEach(() => {
      mockPlayersList.mockResolvedValue([
        { playerId: 'p1', name: 'Alice', currentWrestler: 'A', hasWrestlerRole: true },
        { playerId: 'p2', name: 'Bob', currentWrestler: 'B', hasWrestlerRole: true },
        { playerId: 'p3', name: 'Cara', currentWrestler: 'C', hasWrestlerRole: true },
        { playerId: 'p4', name: 'Dee', currentWrestler: 'D', hasWrestlerRole: true },
      ]);
    });

    it('marks a draw and names everyone in it, with no winner', async () => {
      mockMatchesList.mockResolvedValue([
        { matchId: 'm1', date: recent, status: 'completed', participants: ['p1', 'p2'], winners: ['p1', 'p2'], losers: [], isDraw: true, matchFormat: 'singles' },
      ]);

      const result = await getDashboard({} as never, ctx, cb);

      const [row] = JSON.parse(result!.body).recentResults;
      expect(row.isDraw).toBe(true);
      expect(row.participantsName).toBe('A vs B');
      expect(row.winnerName).toBe('\u2014');
      expect(row.winnerImageUrl).toBeUndefined();
    });

    it('keeps tag partners together in a drawn team match', async () => {
      mockMatchesList.mockResolvedValue([
        {
          matchId: 'm1', date: recent, status: 'completed', participants: ['p1', 'p2', 'p3', 'p4'],
          teams: [['p1', 'p2'], ['p3', 'p4']], winners: ['p1', 'p2', 'p3', 'p4'], losers: [], isDraw: true, matchFormat: 'tag',
        },
      ]);

      const result = await getDashboard({} as never, ctx, cb);

      expect(JSON.parse(result!.body).recentResults[0].participantsName).toBe('A & B vs C & D');
    });

    it('leaves a decided match as it was', async () => {
      mockMatchesList.mockResolvedValue([
        { matchId: 'm1', date: recent, status: 'completed', participants: ['p1', 'p2'], winners: ['p1'], losers: ['p2'], matchFormat: 'singles' },
      ]);

      const result = await getDashboard({} as never, ctx, cb);

      const [row] = JSON.parse(result!.body).recentResults;
      expect(row.isDraw).toBe(false);
      expect(row.participantsName).toBeUndefined();
      expect(row.winnerName).toBe('A');
      expect(row.loserName).toBe('B');
    });
  });

  it('names a player with no row Former member, and keeps the dash for an empty side', async () => {
    const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    mockMatchesList.mockResolvedValue([
      { matchId: 'm1', date: recent, status: 'completed', winners: ['gone'], losers: ['p1'], matchFormat: 'singles' },
      { matchId: 'm2', date: recent, status: 'completed', winners: ['p1'], losers: [], matchFormat: 'singles' },
    ]);
    mockPlayersList.mockResolvedValue([{ playerId: 'p1', name: 'Alice', currentWrestler: 'A' }]);

    const result = await getDashboard({} as never, ctx, cb);

    const rows = JSON.parse(result!.body).recentResults;
    expect(rows.find((row: { matchId: string }) => row.matchId === 'm1')).toMatchObject({
      winnerName: 'Former member',
      loserName: 'A',
    });
    expect(rows.find((row: { matchId: string }) => row.matchId === 'm2').loserName).toBe('\u2014');
  });

  it('handles empty tables gracefully', async () => {
    const result = await getDashboard({} as never, ctx, cb);

    expect(result!.statusCode).toBe(200);
    const body = JSON.parse(result!.body);
    expect(body.currentChampions).toHaveLength(0);
    expect(body.upcomingEvents).toHaveLength(0);
    expect(body.recentResults).toHaveLength(0);
    expect(body.seasonInfo).toBeNull();
  });

  it('returns correct current champions (only active with champion)', async () => {
    mockChampionshipsList.mockResolvedValue([
      { championshipId: 'c1', name: 'World Title', isActive: true, currentChampion: 'p1', imageUrl: 'https://img/belt.png' },
      { championshipId: 'c2', name: 'Tag Titles', isActive: false, currentChampion: 'p2' },
      { championshipId: 'c3', name: 'Midcard', isActive: true },
    ]);
    mockPlayersList.mockResolvedValue([
      { playerId: 'p1', name: 'Alice', currentWrestler: 'Stone Cold' },
    ]);
    mockChampionshipsFindCurrentReign.mockResolvedValue(null);

    const result = await getDashboard({} as never, ctx, cb);

    expect(result!.statusCode).toBe(200);
    const body = JSON.parse(result!.body);
    expect(body.currentChampions).toHaveLength(1);
    expect(body.currentChampions[0].championshipName).toBe('World Title');
    expect(body.currentChampions[0].championName).toBe('Stone Cold');
    expect(body.currentChampions[0].championshipImageUrl).toBe('https://img/belt.png');
  });

  describe('display names (NICK-04)', () => {
    const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    beforeEach(() => {
      mockPlayersList.mockResolvedValue([
        { playerId: 'p1', name: 'Dwayne', currentWrestler: 'The Rock', nickname: 'The Great One', wins: 7, hasWrestlerRole: true },
        { playerId: 'p2', name: 'Rookie Ron', currentWrestler: 'Needs Wrestler', nickname: 'The Kid' },
      ]);
    });

    it('puts the nickname on the champion, results and most-wins names', async () => {
      mockChampionshipsList.mockResolvedValue([
        { championshipId: 'c1', name: 'World Title', isActive: true, currentChampion: 'p1' },
      ]);
      mockMatchesList.mockResolvedValue([
        { matchId: 'm1', date: recent, status: 'completed', participants: ['p1', 'p2'], winners: ['p1'], losers: ['p2'], matchFormat: 'singles' },
      ]);

      const body = JSON.parse((await getDashboard({} as never, ctx, cb))!.body);

      expect(body.currentChampions[0].championName).toBe('"The Great One" The Rock');
      expect(body.recentResults[0].winnerName).toBe('"The Great One" The Rock');
      expect(body.quickStats.mostWinsPlayer).toMatchObject({ name: '"The Great One" The Rock', wins: 7 });
    });

    it('shows a Needs Wrestler player by their own name, without a nickname', async () => {
      mockChampionshipsList.mockResolvedValue([
        { championshipId: 'c1', name: 'World Title', isActive: true, currentChampion: 'p2' },
      ]);
      mockMatchesList.mockResolvedValue([
        { matchId: 'm1', date: recent, status: 'completed', participants: ['p1', 'p2'], winners: ['p1'], losers: ['p2'], matchFormat: 'singles' },
      ]);

      const body = JSON.parse((await getDashboard({} as never, ctx, cb))!.body);

      expect(body.currentChampions[0].championName).toBe('Rookie Ron');
      expect(body.recentResults[0].loserName).toBe('Rookie Ron');
    });
  });

  it('reads champion wonDate from ChampionshipHistory (open reign), not from Championships.updatedAt', async () => {
    const realWonDate = '2025-11-01T12:00:00Z';
    const bogusUpdatedAt = '2026-04-10T09:00:00Z';

    mockChampionshipsList.mockResolvedValue([
      {
        championshipId: 'c1',
        name: 'World Title',
        isActive: true,
        currentChampion: 'p1',
        updatedAt: bogusUpdatedAt,
      },
    ]);
    mockPlayersList.mockResolvedValue([
      { playerId: 'p1', name: 'Alice', currentWrestler: 'Stone Cold' },
    ]);
    mockChampionshipsFindCurrentReign.mockResolvedValue({
      championshipId: 'c1',
      wonDate: realWonDate,
      champion: 'p1',
      defenses: 3,
    });

    const result = await getDashboard({} as never, ctx, cb);

    expect(result!.statusCode).toBe(200);
    const body = JSON.parse(result!.body);
    expect(body.currentChampions).toHaveLength(1);
    expect(body.currentChampions[0].wonDate).toBe(realWonDate);
    expect(body.currentChampions[0].wonDate).not.toBe(bogusUpdatedAt);
    expect(body.currentChampions[0].defenses).toBe(3);
  });

  it('falls back to undefined wonDate when ChampionshipHistory has no open reign row', async () => {
    mockChampionshipsList.mockResolvedValue([
      {
        championshipId: 'c1',
        name: 'World Title',
        isActive: true,
        currentChampion: 'p1',
        updatedAt: '2026-04-10T09:00:00Z',
      },
    ]);
    mockPlayersList.mockResolvedValue([
      { playerId: 'p1', name: 'Alice', currentWrestler: 'Stone Cold' },
    ]);
    mockChampionshipsFindCurrentReign.mockResolvedValue(null);

    const result = await getDashboard({} as never, ctx, cb);

    expect(result!.statusCode).toBe(200);
    const body = JSON.parse(result!.body);
    expect(body.currentChampions).toHaveLength(1);
    expect(body.currentChampions[0].wonDate).toBeUndefined();
  });

  it('limits upcoming events to 3', async () => {
    mockEventsListByStatus.mockImplementation((status: string) => {
      if (status === 'upcoming') {
        return Promise.resolve([
          { eventId: 'e1', name: 'Event 1', date: '2025-03-01', eventType: 'ppv' },
          { eventId: 'e2', name: 'Event 2', date: '2025-03-02', eventType: 'ppv' },
          { eventId: 'e3', name: 'Event 3', date: '2025-03-03', eventType: 'ppv' },
        ]);
      }
      return Promise.resolve([]);
    });

    const result = await getDashboard({} as never, ctx, cb);

    expect(result!.statusCode).toBe(200);
    const body = JSON.parse(result!.body);
    expect(body.upcomingEvents.length).toBeLessThanOrEqual(3);
  });

  it('includes completed matches without updatedAt when they have a date', async () => {
    mockMatchesList.mockResolvedValue([
      {
        matchId: 'm1',
        date: '2025-01-10T00:00:00Z',
        status: 'completed',
        winners: ['p1'],
        losers: ['p2'],
        matchFormat: 'singles',
      },
    ]);
    mockPlayersList.mockResolvedValue([
      { playerId: 'p1', currentWrestler: 'A' },
      { playerId: 'p2', currentWrestler: 'B' },
    ]);

    const result = await getDashboard({} as never, ctx, cb);

    expect(result!.statusCode).toBe(200);
    const body = JSON.parse(result!.body);
    expect(body.recentResults.map((m: { matchId: string }) => m.matchId)).toEqual(['m1']);
  });

  it('keeps showing the latest results however long ago they were played', async () => {
    const yearAgo = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();
    mockMatchesList.mockResolvedValue([
      { matchId: 'old', date: yearAgo, updatedAt: yearAgo, status: 'completed', winners: ['p1'], losers: ['p2'], matchFormat: 'singles' },
    ]);
    mockPlayersList.mockResolvedValue([
      { playerId: 'p1', currentWrestler: 'A' },
      { playerId: 'p2', currentWrestler: 'B' },
    ]);

    const result = await getDashboard({} as never, ctx, cb);

    const body = JSON.parse(result!.body);
    expect(body.recentResults.map((m: { matchId: string }) => m.matchId)).toEqual(['old']);
  });

  it('orders by match date, not by when the row was last updated', async () => {
    mockMatchesList.mockResolvedValue([
      { matchId: 'older', date: '2025-01-01T00:00:00Z', updatedAt: '2025-06-01T00:00:00Z', status: 'completed', winners: ['p1'], losers: ['p2'], matchFormat: 'singles' },
      { matchId: 'newer', date: '2025-03-01T00:00:00Z', status: 'completed', winners: ['p1'], losers: ['p2'], matchFormat: 'singles' },
    ]);
    mockPlayersList.mockResolvedValue([
      { playerId: 'p1', currentWrestler: 'A' },
      { playerId: 'p2', currentWrestler: 'B' },
    ]);

    const result = await getDashboard({} as never, ctx, cb);

    const body = JSON.parse(result!.body);
    expect(body.recentResults.map((m: { matchId: string }) => m.matchId)).toEqual(['newer', 'older']);
  });

  it('returns only the latest 5 completed matches', async () => {
    const now = Date.now();
    const oneHourMs = 60 * 60 * 1000;
    // 5 newer matches + 5 older ones
    const manyMatches = [
      ...Array.from({ length: 5 }, (_, i) => ({
        matchId: `recent${i}`,
        date: new Date(now - (i + 1) * oneHourMs).toISOString(),
        updatedAt: new Date(now - (i + 1) * oneHourMs).toISOString(),
        status: 'completed',
        winners: ['p1'],
        losers: ['p2'],
        matchFormat: 'singles',
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        matchId: `old${i}`,
        date: new Date(now - (10 + i) * 24 * oneHourMs).toISOString(),
        updatedAt: new Date(now - (10 + i) * 24 * oneHourMs).toISOString(),
        status: 'completed',
        winners: ['p1'],
        losers: ['p2'],
        matchFormat: 'singles',
      })),
    ];
    mockMatchesList.mockResolvedValue(manyMatches);
    mockPlayersList.mockResolvedValue([
      { playerId: 'p1', currentWrestler: 'A' },
      { playerId: 'p2', currentWrestler: 'B' },
    ]);

    const result = await getDashboard({} as never, ctx, cb);

    expect(result!.statusCode).toBe(200);
    const body = JSON.parse(result!.body);
    expect(body.recentResults).toHaveLength(5);
    expect(body.recentResults.every((m: { matchId: string }) => m.matchId.startsWith('recent'))).toBe(true);
  });

  it('still returns 200 when a single repository fetch fails, with that section empty', async () => {
    // Dashboard now uses Promise.allSettled so one failed data source
    // doesn't blank the whole page. A championships failure means the
    // currentChampions section is empty but everything else renders.
    mockChampionshipsList.mockRejectedValue(new Error('DynamoDB connection failed'));

    const result = await getDashboard({} as never, ctx, cb);

    expect(result!.statusCode).toBe(200);
    const body = JSON.parse(result!.body);
    expect(body.currentChampions).toEqual([]);
    expect(body.quickStats.activeChampionships).toBe(0);
  });

  // RIV-24: every match in recentResults carries userHasRated + userRating.
  describe('RIV-24 recent result rating decoration', () => {
    function makeAuthedEvent(userId: string): { requestContext: { authorizer: Record<string, unknown> } } {
      return {
        requestContext: { authorizer: { principalId: userId } },
      };
    }

    function setupFiveRecentMatches() {
      const now = Date.now();
      const oneHourMs = 60 * 60 * 1000;
      const matches = Array.from({ length: 5 }, (_, i) => ({
        matchId: `m${i + 1}`,
        date: new Date(now - (i + 1) * oneHourMs).toISOString(),
        updatedAt: new Date(now - (i + 1) * oneHourMs).toISOString(),
        status: 'completed',
        winners: ['p1'],
        losers: ['p2'],
        matchFormat: 'singles',
      }));
      mockMatchesList.mockResolvedValue(matches);
      mockPlayersList.mockResolvedValue([
        { playerId: 'p1', currentWrestler: 'A' },
        { playerId: 'p2', currentWrestler: 'B' },
      ]);
    }

    it('decorates recentResults with userHasRated / userRating for an authenticated caller', async () => {
      setupFiveRecentMatches();
      // User u1 rated m1 (4) and m4 (3.5). Other three unrated.
      mockGetByMatchIdsForUser.mockImplementation((matchIds: string[], userId: string) => {
        expect(userId).toBe('u1');
        const rated = new Map([
          ['m1', 4],
          ['m4', 3.5],
        ]);
        return Promise.resolve(
          matchIds
            .filter((id) => rated.has(id))
            .map((id) => ({ matchId: id, userId, rating: rated.get(id)!, createdAt: '' })),
        );
      });

      const result = await getDashboard(makeAuthedEvent('u1') as never, ctx, cb);
      expect(result!.statusCode).toBe(200);
      const body = JSON.parse(result!.body);
      expect(body.recentResults).toHaveLength(5);
      const byId = new Map<string, { userHasRated: boolean; userRating: number | null }>(
        body.recentResults.map((m: { matchId: string; userHasRated: boolean; userRating: number | null }) => [m.matchId, m]),
      );
      expect(byId.get('m1')).toMatchObject({ userHasRated: true, userRating: 4 });
      expect(byId.get('m4')).toMatchObject({ userHasRated: true, userRating: 3.5 });
      expect(byId.get('m2')).toMatchObject({ userHasRated: false, userRating: null });
      expect(byId.get('m3')).toMatchObject({ userHasRated: false, userRating: null });
      expect(byId.get('m5')).toMatchObject({ userHasRated: false, userRating: null });
      expect(mockGetByMatchIdsForUser).toHaveBeenCalledOnce();
    });

    it('returns userHasRated=false and userRating=null on every recent result for unauthenticated callers', async () => {
      setupFiveRecentMatches();

      const result = await getDashboard({} as never, ctx, cb);
      expect(result!.statusCode).toBe(200);
      const body = JSON.parse(result!.body);
      expect(body.recentResults).toHaveLength(5);
      for (const m of body.recentResults) {
        expect(m.userHasRated).toBe(false);
        expect(m.userRating).toBeNull();
      }
      // Unauthenticated path must not hit the ratings repo.
      expect(mockGetByMatchIdsForUser).not.toHaveBeenCalled();
    });
  });

  it('bills recent tag results by team, aligned with teams (TTB-01)', async () => {
    const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    mockMatchesList.mockResolvedValue([
      {
        matchId: 'tag', date: recent, updatedAt: recent, status: 'completed', matchFormat: 'tag',
        participants: ['p1', 'p2', 'p3', 'p4'], teams: [['p1', 'p2'], ['p3', 'p4']],
        winners: ['p1', 'p2'], losers: ['p3', 'p4'],
      },
      {
        matchId: 'singles', date: recent, updatedAt: recent, status: 'completed', matchFormat: 'singles',
        participants: ['p1', 'p3'], winners: ['p1'], losers: ['p3'],
      },
    ]);
    mockTagTeamsListAll.mockResolvedValue([
      {
        tagTeamId: 'usos', name: 'The Usos', player1Id: 'p2', player2Id: 'p1', status: 'active',
        wins: 0, losses: 0, draws: 0, createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z',
      },
    ]);

    const result = await getDashboard({} as never, ctx, cb);

    const body = JSON.parse(result!.body);
    const tag = body.recentResults.find((m: { matchId: string }) => m.matchId === 'tag');
    const singles = body.recentResults.find((m: { matchId: string }) => m.matchId === 'singles');
    expect(tag.teams).toEqual([['p1', 'p2'], ['p3', 'p4']]);
    expect(tag.winners).toEqual(['p1', 'p2']);
    expect(tag.sideTagTeams).toEqual([{ tagTeamId: 'usos', name: 'The Usos' }, null]);
    expect(singles).not.toHaveProperty('sideTagTeams');
    expect(singles).not.toHaveProperty('winners');
    expect(mockTagTeamsListAll).toHaveBeenCalledTimes(1);
  });
});
