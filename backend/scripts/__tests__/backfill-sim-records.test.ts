import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { buildInMemoryRepositories } from '../../lib/repositories/inMemory';
import type { Repositories } from '../../lib/repositories/registry';
import { configureEnvironment, matchTallies, parseArgs, run } from '../backfill-sim-records';

type Repos = Repositories;

interface World {
  repos: Repos;
  ava: string;
  ben: string;
  seasonId: string;
}

const completed = { status: 'completed', date: '2026-02-01T00:00:00.000Z', completedAt: '2026-02-01T01:00:00.000Z' };

/**
 * Ava 3-1-0 (season 2-0-0), Ben 1-2-0 (season 0-2-0). These official records
 * include two old sim matches: m1 (season, Ava beat Ben) and m2 (Ben beat Ava).
 */
async function buildWorld(): Promise<World> {
  const repos = buildInMemoryRepositories();
  const ava = (await repos.roster.players.create({ name: 'Ava', currentWrestler: 'A' })).playerId;
  const ben = (await repos.roster.players.create({ name: 'Ben', currentWrestler: 'B' })).playerId;
  const seasonId = (await repos.season.seasons.create({ name: 'Season 1', startDate: '2026-01-01' })).seasonId;
  await repos.runInTransaction(async (tx) => {
    tx.incrementPlayerRecord(ava, { wins: 3, losses: 1 });
    tx.incrementPlayerRecord(ben, { wins: 1, losses: 2 });
    tx.incrementStanding(seasonId, ava, { wins: 2 });
    tx.incrementStanding(seasonId, ben, { losses: 2 });
  });
  const participants = [ava, ben];
  await repos.competition.matches.create({ ...completed, matchId: 'm1', participants, seasonId, winners: [ava], losers: [ben], resultSource: 'simulation' });
  await repos.competition.matches.create({ ...completed, matchId: 'm2', participants, winners: [ben], losers: [ava], resultSource: 'simulation' });
  await repos.competition.matches.create({ ...completed, matchId: 'm3', participants, seasonId, winners: [ava], losers: [ben], resultSource: 'manual' });
  await repos.competition.matches.create({ matchId: 'm4', participants, date: completed.date, status: 'scheduled', resultSource: 'simulation' });
  return { repos, ava, ben, seasonId };
}

async function record(repos: Repos, playerId: string) {
  const player = await repos.roster.players.findById(playerId);
  return {
    wins: player?.wins, losses: player?.losses, draws: player?.draws,
    simWins: player?.simWins ?? 0, simLosses: player?.simLosses ?? 0, simDraws: player?.simDraws ?? 0,
  };
}

async function standing(repos: Repos, seasonId: string, playerId: string) {
  const row = await repos.season.standings.findStanding(seasonId, playerId);
  return {
    wins: row?.wins, losses: row?.losses, draws: row?.draws,
    simWins: row?.simWins ?? 0, simLosses: row?.simLosses ?? 0, simDraws: row?.simDraws ?? 0,
  };
}

async function snapshot(world: World) {
  return {
    ava: await record(world.repos, world.ava),
    ben: await record(world.repos, world.ben),
    avaSeason: await standing(world.repos, world.seasonId, world.ava),
    benSeason: await standing(world.repos, world.seasonId, world.ben),
    matches: await world.repos.competition.matches.list(),
  };
}

describe('parseArgs', () => {
  it('defaults to a dry run and takes --apply and --before', () => {
    expect(parseArgs([])).toEqual({ apply: false });
    expect(parseArgs(['--dry-run'])).toEqual({ apply: false });
    expect(parseArgs(['--apply', '--before', '2026-12-13T20:00:00Z'])).toEqual({ apply: true, before: '2026-12-13T20:00:00Z' });
    expect(parseArgs(['--before=2026-12-13'])).toEqual({ apply: false, before: '2026-12-13' });
    expect(() => parseArgs(['--before', 'soon'])).toThrow('--before');
    expect(() => parseArgs(['--force'])).toThrow('Unknown argument');
  });

  it('refuses --apply without --before', () => {
    expect(() => parseArgs(['--apply'])).toThrow('--apply needs --before');
    expect(() => parseArgs(['--apply', '--before'])).toThrow('--apply needs --before');
  });

  it('takes --apply with --before in either order and form', () => {
    expect(parseArgs(['--before', '2026-12-13T20:00:00Z', '--apply'])).toEqual({ apply: true, before: '2026-12-13T20:00:00Z' });
    expect(parseArgs(['--apply', '--before=2026-12-13T20:00:00Z'])).toEqual({ apply: true, before: '2026-12-13T20:00:00Z' });
  });

  it('still allows a dry run without --before', () => {
    expect(parseArgs([])).toEqual({ apply: false });
    expect(parseArgs(['--dry-run'])).toEqual({ apply: false });
    expect(parseArgs(['--apply', '--dry-run'])).toEqual({ apply: false });
  });
});

describe('configureEnvironment', () => {
  it('requires STAGE and fills in the table names for it', () => {
    expect(() => configureEnvironment({})).toThrow('STAGE');
    const env: NodeJS.ProcessEnv = { STAGE: 'devtest' };
    expect(configureEnvironment(env)).toBe('devtest');
    expect(env).toMatchObject({
      DB_DRIVER: 'dynamo',
      PLAYERS_TABLE: 'wwe-2k-league-api-players-devtest',
      MATCHES_TABLE: 'wwe-2k-league-api-matches-devtest',
      SEASONS_TABLE: 'wwe-2k-league-api-seasons-devtest',
      SEASON_STANDINGS_TABLE: 'wwe-2k-league-api-season-standings-devtest',
    });
    expect(env.IS_OFFLINE).toBeUndefined();
  });

  it('points the offline stage at DynamoDB Local', () => {
    const env: NodeJS.ProcessEnv = { STAGE: 'offline' };
    configureEnvironment(env);
    expect(env.IS_OFFLINE).toBe('true');
  });
});

describe('matchTallies', () => {
  it('counts wins and losses, or draws for every winner on a draw', () => {
    expect(matchTallies({ winners: ['a'], losers: ['b', 'c'] })).toEqual(new Map([
      ['a', { wins: 1, losses: 0, draws: 0 }],
      ['b', { wins: 0, losses: 1, draws: 0 }],
      ['c', { wins: 0, losses: 1, draws: 0 }],
    ]));
    expect(matchTallies({ winners: ['a', 'b'], losers: ['c'], isDraw: true })).toEqual(new Map([
      ['a', { wins: 0, losses: 0, draws: 1 }],
      ['b', { wins: 0, losses: 0, draws: 1 }],
    ]));
  });
});

describe('run', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes nothing on a dry run and plans the moves per player', async () => {
    const world = await buildWorld();
    const before = await snapshot(world);
    const transaction = vi.spyOn(world.repos, 'runInTransaction');

    const result = await run(world.repos, { apply: false });

    expect(transaction).not.toHaveBeenCalled();
    expect(await snapshot(world)).toEqual(before);
    expect(result).toMatchObject({ simMatches: 2, toMigrate: 2, migrated: 0, skipped: [] });
    const ava = result.players.find((row) => row.playerId === world.ava);
    expect(ava).toMatchObject({
      name: 'Ava',
      official: { wins: 3, losses: 1, draws: 0 },
      officialRemoved: { wins: 1, losses: 1, draws: 0 },
      simAdded: { wins: 1, losses: 1, draws: 0 },
    });
    expect(result.seasonPlayers).toHaveLength(2);
    expect(result.seasonPlayers.find((row) => row.playerId === world.ben)).toMatchObject({
      seasonId: world.seasonId,
      officialRemoved: { wins: 0, losses: 1, draws: 0 },
      simAdded: { wins: 0, losses: 1, draws: 0 },
    });
  });

  it('moves the sim results onto the sim record with --apply', async () => {
    const world = await buildWorld();

    const result = await run(world.repos, { apply: true });

    expect(result).toMatchObject({ toMigrate: 2, migrated: 2, conflicts: [] });
    const after = await snapshot(world);
    expect(after.ava).toEqual({ wins: 2, losses: 0, draws: 0, simWins: 1, simLosses: 1, simDraws: 0 });
    expect(after.ben).toEqual({ wins: 0, losses: 1, draws: 0, simWins: 1, simLosses: 1, simDraws: 0 });
    expect(after.avaSeason).toEqual({ wins: 1, losses: 0, draws: 0, simWins: 1, simLosses: 0, simDraws: 0 });
    expect(after.benSeason).toEqual({ wins: 0, losses: 1, draws: 0, simWins: 0, simLosses: 1, simDraws: 0 });
    const marked = after.matches.filter((match) => (match as { simRecordMigrated?: boolean }).simRecordMigrated);
    expect(marked.map((match) => match.matchId).sort()).toEqual(['m1', 'm2']);
  });

  it('does nothing on a second apply', async () => {
    const world = await buildWorld();
    await run(world.repos, { apply: true });
    const before = await snapshot(world);

    const again = await run(world.repos, { apply: true });

    expect(again).toMatchObject({ simMatches: 2, alreadyMigrated: 2, toMigrate: 0, migrated: 0 });
    const after = await snapshot(world);
    expect({ ...after, matches: undefined }).toEqual({ ...before, matches: undefined });
  });

  it('never takes an official counter below 0: logs and skips that decrement, still adds the sim result', async () => {
    const world = await buildWorld();
    const cara = (await world.repos.roster.players.create({ name: 'Cara', currentWrestler: 'C' })).playerId;
    // Cara's official record is 0-0-0, so her sim win was never counted as official.
    await world.repos.competition.matches.create({
      ...completed, matchId: 'm5', participants: [cara, world.ben], winners: [cara], losers: [world.ben], resultSource: 'simulation',
    });

    const result = await run(world.repos, { apply: true });

    expect(result.skipped).toEqual([
      { matchId: 'm5', playerId: cara, counter: 'wins', reason: 'official wins is 0, would go below 0' },
    ]);
    expect(result.migrated).toBe(3);
    expect(await record(world.repos, cara)).toEqual({ wins: 0, losses: 0, draws: 0, simWins: 1, simLosses: 0, simDraws: 0 });
    // Ben's loss in the same match still moves.
    expect(await record(world.repos, world.ben)).toEqual({ wins: 0, losses: 0, draws: 0, simWins: 1, simLosses: 2, simDraws: 0 });
  });

  it('skips a decrement once earlier matches in the run used the counter up', async () => {
    const world = await buildWorld();
    // A second old sim Ben-beats-Ava. m2 already used up Ava's one official
    // loss and Ben's one official win.
    await world.repos.competition.matches.create({
      ...completed, matchId: 'm6', participants: [world.ava, world.ben], winners: [world.ben], losers: [world.ava], resultSource: 'simulation',
    });

    const result = await run(world.repos, { apply: true });

    expect(result.skipped).toEqual([
      { matchId: 'm6', playerId: world.ben, counter: 'wins', reason: 'official wins is 0, would go below 0' },
      { matchId: 'm6', playerId: world.ava, counter: 'losses', reason: 'official losses is 0, would go below 0' },
    ]);
    expect(await record(world.repos, world.ava)).toEqual({ wins: 2, losses: 0, draws: 0, simWins: 1, simLosses: 2, simDraws: 0 });
  });

  it('finishes a match stuck after step 1 with the sim side only', async () => {
    const world = await buildWorld();
    await world.repos.competition.matches.create({
      ...completed, matchId: 'm7', participants: [world.ava, world.ben], winners: [world.ava], losers: [world.ben],
      resultSource: 'simulation', simRecordOfficialRemoved: true,
    });

    await run(world.repos, { apply: true });

    // m1 + m7 sim wins for Ava, but only m1 comes off the official record.
    expect(await record(world.repos, world.ava)).toEqual({ wins: 2, losses: 0, draws: 0, simWins: 2, simLosses: 1, simDraws: 0 });
  });

  it('leaves results recorded on or after --before alone', async () => {
    const world = await buildWorld();
    await world.repos.competition.matches.create({
      matchId: 'm8', participants: [world.ava, world.ben], winners: [world.ava], losers: [world.ben],
      status: 'completed', date: '2026-12-13T00:00:00.000Z', completedAt: '2026-12-13T21:00:00.000Z', resultSource: 'simulation',
    });

    const result = await run(world.repos, { apply: true, before: '2026-12-13T20:00:00Z' });

    expect(result).toMatchObject({ afterCutoff: 1, toMigrate: 2, migrated: 2 });
    const m8 = await world.repos.competition.matches.findById('m8');
    expect((m8 as { simRecordMigrated?: boolean } | null)?.simRecordMigrated).toBeUndefined();
  });

  it('skips a missing player without failing the match', async () => {
    const world = await buildWorld();
    await world.repos.competition.matches.create({
      ...completed, matchId: 'm9', participants: ['ghost', world.ben], winners: ['ghost'], losers: [world.ben], resultSource: 'simulation',
    });

    const result = await run(world.repos, { apply: true });

    expect(result.skipped).toContainEqual({ matchId: 'm9', playerId: 'ghost', reason: 'player missing or deleted' });
    expect(result.migrated).toBe(3);
  });

  it('reports negative sim counters without fixing them', async () => {
    const world = await buildWorld();
    await world.repos.runInTransaction(async (tx) => {
      tx.incrementPlayerSimRecord(world.ben, { wins: -1 });
    });

    const result = await run(world.repos, { apply: false });

    expect(result.negativeSim).toEqual([{ playerId: world.ben, field: 'simWins', value: -1 }]);
  });
});
