import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Championship, ContenderRanking, Player, TagTeam } from '../../repositories/types';

const mocks = vi.hoisted(() => ({
  findChampionship: vi.fn(),
  listActiveChampionships: vi.fn(),
  listRanked: vi.fn(),
  findPlayer: vi.fn(),
  findPlayerWithDeleted: vi.fn(),
  listTagTeams: vi.fn(),
}));

vi.mock('../../repositories', () => ({
  getRepositories: () => ({
    competition: {
      championships: { findById: mocks.findChampionship, listActive: mocks.listActiveChampionships },
      contenders: { listByChampionshipRanked: mocks.listRanked },
    },
    roster: {
      players: { findById: mocks.findPlayer, findByIdWithDeleted: mocks.findPlayerWithDeleted },
      tagTeams: { listAll: mocks.listTagTeams },
    },
  }),
}));

import { contenderRanksFor, rankedContenders } from '../rankedContenders';

function champ(id: string, extra: Partial<Championship> = {}): Championship {
  return {
    championshipId: id, name: `Title ${id}`, type: 'singles', isActive: true,
    createdAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-01T00:00:00Z',
    ...extra,
  };
}

function player(id: string, extra: Partial<Player> = {}): Player {
  return {
    playerId: id, name: `Name ${id}`, currentWrestler: `Wrestler ${id}`,
    wins: 0, losses: 0, draws: 0,
    createdAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-01T00:00:00Z',
    ...extra,
  } as Player;
}

function team(id: string, p1: string, p2: string, extra: Partial<TagTeam> = {}): TagTeam {
  return {
    tagTeamId: id, name: `Team ${id}`, player1Id: p1, player2Id: p2, status: 'active',
    wins: 0, losses: 0, draws: 0,
    createdAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-01T00:00:00Z',
    ...extra,
  };
}

function row(cid: string, id: string, rank: number, extra: Partial<ContenderRanking> = {}): ContenderRanking {
  return {
    championshipId: cid, playerId: id, rank, rankingScore: 90 - rank,
    winPercentage: 75, currentStreak: 3, matchesInPeriod: 8, winsInPeriod: 6,
    previousRank: null, calculatedAt: '2025-02-01T00:00:00Z', updatedAt: '2025-02-01T00:00:00Z',
    ...extra,
  } as ContenderRanking;
}

function tagRow(cid: string, tagTeamId: string, rank: number): ContenderRanking {
  return row(cid, tagTeamId, rank, { entityType: 'tagTeam', tagTeamId });
}

function serve(options: {
  championships: Championship[];
  rankings: Record<string, ContenderRanking[]>;
  players: Player[];
  teams?: TagTeam[];
}): void {
  const champsById = new Map(options.championships.map((c) => [c.championshipId, c]));
  const playersById = new Map(options.players.map((p) => [p.playerId, p]));
  mocks.findChampionship.mockImplementation(async (id: string) => champsById.get(id) ?? null);
  mocks.listActiveChampionships.mockResolvedValue(options.championships.filter((c) => c.isActive));
  mocks.listRanked.mockImplementation(async (id: string) => options.rankings[id] ?? []);
  mocks.findPlayer.mockImplementation(async (id: string) => playersById.get(id) ?? null);
  mocks.findPlayerWithDeleted.mockImplementation(async (id: string) => playersById.get(id) ?? null);
  mocks.listTagTeams.mockResolvedValue(options.teams ?? []);
}

describe('rankedContenders', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns null for a missing championship', async () => {
    serve({ championships: [], rankings: {}, players: [] });
    await expect(rankedContenders('nope')).resolves.toBeNull();
  });

  it('drops the champion and hidden players and renumbers the rest', async () => {
    serve({
      championships: [champ('world', { currentChampion: 'champ' })],
      rankings: { world: [row('world', 'champ', 1), row('world', 'ghost', 2), row('world', 'a', 3), row('world', 'b', 4)] },
      players: [player('champ'), player('ghost', { currentWrestler: '' }), player('a'), player('b')],
    });
    const ranked = await rankedContenders('world');
    expect(ranked?.entries.map((entry) => [entry.ranking.playerId, entry.rank])).toEqual([['a', 1], ['b', 2]]);
  });
});

describe('contenderRanksFor', () => {
  beforeEach(() => vi.clearAllMocks());

  const players = [player('me'), player('rival'), player('partner'), player('x'), player('y')];

  it('ranks the player on every active list they are on', async () => {
    serve({
      championships: [champ('world'), champ('ic'), champ('retired', { isActive: false })],
      rankings: {
        world: [row('world', 'rival', 1), row('world', 'me', 2)],
        ic: [row('ic', 'me', 1), row('ic', 'rival', 2)],
        retired: [row('retired', 'me', 1)],
      },
      players,
    });
    await expect(contenderRanksFor('me')).resolves.toEqual({ world: 2, ic: 1 });
  });

  it('gives null on every title when the player is on no list', async () => {
    serve({
      championships: [champ('world'), champ('ic')],
      rankings: { world: [row('world', 'rival', 1)], ic: [] },
      players,
    });
    await expect(contenderRanksFor('me')).resolves.toEqual({ world: null, ic: null });
  });

  it('follows the stored order when an override moves the player', async () => {
    serve({
      championships: [champ('world')],
      rankings: {
        // Stored after applyOverrides: 'me' was bumped from organic #3 to the top.
        world: [
          row('world', 'me', 1, { isOverridden: true, overrideType: 'bump_to_top', organicRank: 3 }),
          row('world', 'rival', 2),
          row('world', 'x', 3),
        ],
      },
      players,
    });
    await expect(contenderRanksFor('me')).resolves.toEqual({ world: 1 });
  });

  it('ranks tag titles by the player\'s active tag team, never a dissolved one', async () => {
    serve({
      championships: [champ('tag', { type: 'tag', currentChampion: ['x', 'y'] }), champ('world')],
      rankings: {
        tag: [tagRow('tag', 't-champs', 1), tagRow('tag', 't-old', 2), tagRow('tag', 't-mine', 3)],
        world: [row('world', 'me', 1)],
      },
      players,
      teams: [
        team('t-champs', 'x', 'y'),
        team('t-old', 'me', 'rival', { status: 'dissolved' }),
        team('t-mine', 'partner', 'me'),
      ],
    });
    // The champions' row is dropped, so the active team shows at #2.
    await expect(contenderRanksFor('me')).resolves.toEqual({ tag: 2, world: 1 });
    await expect(contenderRanksFor('rival')).resolves.toEqual({ tag: null, world: null });
  });
});
