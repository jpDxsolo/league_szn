import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { APIGatewayProxyEvent } from 'aws-lambda';

vi.mock('../../../lib/authenticate', async () => {
  const { fakeAuthenticate } = await import('../../__tests__/visibilityTestHelpers');
  return { authenticate: fakeAuthenticate };
});

import { buildInMemoryRepositories } from '../../../lib/repositories/inMemory';
import type { InMemoryRosterRepository } from '../../../lib/repositories/inMemory/InMemoryRosterRepository';
import type { InMemoryCompetitionRepository } from '../../../lib/repositories/inMemory/InMemoryCompetitionRepository';
import type { InMemoryContractsRepository } from '../../../lib/repositories/inMemory/InMemoryContractsRepository';
import type { InMemoryInjuriesRepository } from '../../../lib/repositories/inMemory/InMemoryInjuriesRepository';
import type { InMemorySeasonRepository } from '../../../lib/repositories/inMemory/InMemorySeasonRepository';
import {
  injuryRowId,
  resetRepositoriesForTesting,
  setRepositoriesForTesting,
  type Contract,
  type FeatureFlags,
  type Match,
  type Player,
  type Repositories,
} from '../../../lib/repositories';
import type { Injury } from '../../../lib/repositories/injuries';
import { bearer, call, makeEvent } from '../../__tests__/visibilityTestHelpers';
import { handler as gmDashboardRouter } from '../handler';
import type { GmDashboardResponse } from '../types';

type Auth = Pick<APIGatewayProxyEvent, 'headers'>;
type Body = GmDashboardResponse & { message?: string };

const MODERATOR = bearer('mod-sub', 'Moderator');
const ADMIN = bearer('admin-sub', 'Admin');
const WRESTLER = bearer('wrestler-sub', 'Wrestler');

const NOW = new Date('2026-12-18T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const at = (offsetMs: number): string => new Date(NOW.getTime() + offsetMs).toISOString();

let repos: Repositories;

const getDashboard = (auth: Auth = MODERATOR) =>
  call<Body>(gmDashboardRouter, makeEvent({
    ...auth,
    httpMethod: 'GET',
    resource: '/admin/gm-dashboard',
    path: '/admin/gm-dashboard',
  }));

const setFeatures = (patch: Partial<FeatureFlags>) => repos.user.siteConfig.updateFeatures(patch);

async function seedPlayer(name: string, patch: Partial<Player> = {}): Promise<string> {
  const player = await repos.roster.players.create({ name, currentWrestler: `${name} Wrestler` });
  const stored = (repos.roster as InMemoryRosterRepository).playersStore.get(player.playerId) as Player;
  Object.assign(stored, patch);
  return player.playerId;
}

function seedContract(contract: Partial<Contract> & Pick<Contract, 'contractId' | 'playerId' | 'status'>): void {
  (repos.contracts as InMemoryContractsRepository).store.set(contract.contractId, {
    type: 'matches',
    matchesTotal: 5,
    matchesPlayed: 0,
    perMatchPay: 100,
    weeklySalary: 0,
    winBonus: 10,
    offeredBy: 'mod-sub',
    offeredAt: at(-2 * DAY),
    offerExpiresAt: at(5 * DAY),
    createdAt: at(-2 * DAY),
    updatedAt: at(-2 * DAY),
    ...contract,
  });
}

function seedMatch(match: Partial<Match> & Pick<Match, 'matchId' | 'date' | 'status' | 'participants'>): void {
  (repos.competition as InMemoryCompetitionRepository).matchesStore.set(match.matchId, {
    matchFormat: 'singles',
    matchType: 'singles',
    isChampionship: false,
    createdAt: match.date,
    ...match,
  } as Match);
}

function seedInjury(playerId: string, returnsAt: string): void {
  const injury: Injury = {
    playerId,
    startedAt: at(-7 * DAY),
    injuryId: `inj-${playerId}`,
    source: 'match',
    severity: 'moderate',
    weeks: 2,
    returnsAt,
    changes: [],
  };
  (repos.injuries as InMemoryInjuriesRepository).store.set(injuryRowId(playerId, injury.startedAt), injury);
}

async function seedSeason(endDate?: string): Promise<string> {
  const season = await repos.season.seasons.create({ name: 'Season 1', startDate: at(-60 * DAY), ...(endDate && { endDate }) });
  return season.seasonId;
}

type SeasonStandingRow = InMemorySeasonRepository['standingsStore'][number];

function seedStanding(seasonId: string, playerId: string, wins: number, losses: number, draws: number): void {
  (repos.season as InMemorySeasonRepository).standingsStore.push({ seasonId, playerId, wins, losses, draws, updatedAt: at(-DAY) });
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  repos = buildInMemoryRepositories();
  setRepositoriesForTesting(repos);
  await setFeatures({ economy: true, injuries: true, stables: true, rivalries: true, transfers: true });
});

afterEach(() => {
  vi.useRealTimers();
  resetRepositoriesForTesting();
  vi.restoreAllMocks();
});

describe('GET /admin/gm-dashboard access', () => {
  it('refuses a Wrestler', async () => {
    const res = await getDashboard(WRESTLER);
    expect(res.statusCode).toBe(403);
  });

  it('serves an Admin', async () => {
    const res = await getDashboard(ADMIN);
    expect(res.statusCode).toBe(200);
  });
});

describe('GET /admin/gm-dashboard sections', () => {
  it('gives a Moderator every section', async () => {
    const seasonId = await seedSeason(at(10 * DAY));

    // Contracts
    const signed = await seedPlayer('Signed', { activeContractId: 'season-1' });
    seedContract({ contractId: 'season-1', playerId: signed, status: 'active', type: 'season', seasonId, matchesTotal: undefined });
    const countering = await seedPlayer('Countering');
    seedContract({ contractId: 'first', playerId: countering, status: 'countered', perMatchPay: 100 });
    seedContract({
      contractId: 'counter', playerId: countering, status: 'offered', awaiting: 'gm', round: 1,
      parentContractId: 'first', negotiationId: 'first', perMatchPay: 150, offerExpiresAt: at(10 * HOUR),
    });
    const ended = await seedPlayer('Ended');
    seedContract({ contractId: 'done', playerId: ended, status: 'completed', endedAt: at(-3 * DAY), endReason: 'matchesCompleted' });

    // Free agents
    const player = await seedPlayer('Played');
    seedStanding(seasonId, player, 3, 1, 0);
    const checkedIn = await seedPlayer('Checked In');
    const saidNo = await seedPlayer('Said No');
    const event = await repos.leagueOps.events.create({ name: 'Raw', eventType: 'weekly', date: at(2 * DAY), seasonId });
    await repos.leagueOps.events.upsertCheckIn(event.eventId, checkedIn, 'available');
    await repos.leagueOps.events.upsertCheckIn(event.eventId, saidNo, 'unavailable');

    // Unavailable
    const injured = await seedPlayer('Injured', { currentInjury: undefined });
    seedInjury(injured, at(3 * DAY));
    const deactivated = await seedPlayer('Gone', { deactivatedAt: at(-DAY) });

    // Match day
    seedMatch({ matchId: 'overdue', date: at(-DAY), status: 'scheduled', participants: [player, checkedIn], eventId: event.eventId });
    seedMatch({ matchId: 'future', date: at(DAY), status: 'scheduled', participants: [player, saidNo] });

    // Queues
    await repos.content.storylineRequests.create({ requesterId: player, targetPlayerIds: [saidNo], requestType: 'storyline', description: 'Feud' });
    await repos.content.videos.create({ title: 'Clip', videoUrl: 'https://x.test/v', category: 'highlight', isPublished: false, uploadedBy: player });
    await repos.content.videos.create({ title: 'Staff draft', videoUrl: 'https://x.test/s', category: 'highlight', isPublished: false, uploadedBy: 'mod-sub' });

    const res = await getDashboard();
    expect(res.statusCode).toBe(200);
    const body = res.body;

    expect(body.generatedAt).toBe(NOW.toISOString());

    // contracts
    expect(body.contracts).toBeDefined();
    if (!body.contracts || 'error' in body.contracts) throw new Error('contracts failed');
    expect(body.contracts.waitingOnGm).toEqual([expect.objectContaining({
      contractId: 'counter',
      negotiationId: 'first',
      round: 1,
      perMatchPay: 150,
      expiresSoon: true,
      player: expect.objectContaining({ playerId: countering, name: 'Countering', currentWrestler: 'Countering Wrestler' }),
      previousOffer: expect.objectContaining({ contractId: 'first', perMatchPay: 100 }),
    })]);
    expect(body.contracts.waitingOnPlayer).toEqual([]);
    expect(body.contracts.expiringSoon).toEqual([expect.objectContaining({
      contractId: 'season-1', type: 'season', seasonEndsAt: at(10 * DAY),
    })]);
    expect(body.contracts.recentlyEnded.map((row) => row.contractId)).toEqual(['done']);
    expect(body.contracts.recentlyEnded[0]).toEqual(expect.objectContaining({ status: 'completed', endReason: 'matchesCompleted' }));

    // unavailable
    if ('error' in body.unavailable) throw new Error('unavailable failed');
    expect(body.unavailable.injured).toEqual([expect.objectContaining({
      injuryId: `inj-${injured}`, severity: 'moderate', source: 'match', pastReturnDate: false,
    })]);
    expect(body.unavailable.suspended).toEqual([expect.objectContaining({
      player: expect.objectContaining({ playerId: deactivated }), status: 'deactivated',
    })]);

    // free agents
    if (!body.freeAgents || 'error' in body.freeAgents) throw new Error('free agents failed');
    expect(body.freeAgents.seasonId).toBe(seasonId);
    const agents = body.freeAgents.players;
    expect(agents.map((row) => row.player.playerId).sort()).toEqual([checkedIn, player].sort());
    expect(agents.find((row) => row.player.playerId === player)).toEqual(expect.objectContaining({
      reasons: ['played'], seasonRecord: { wins: 3, losses: 1, draws: 0 }, unavailableReason: null,
    }));
    expect(agents.find((row) => row.player.playerId === checkedIn)?.reasons).toEqual(['checkedIn']);

    // queues
    if ('error' in body.queues) throw new Error('queues failed');
    expect(body.queues).toEqual([
      { key: 'factions', count: 0 },
      { key: 'tagTeams', count: 0 },
      { key: 'transfers', count: 0 },
      { key: 'storylineRequests', count: 1 },
      { key: 'gmInterference', count: 0 },
      { key: 'rivalries', count: 0 },
      { key: 'videos', count: 1 },
      { key: 'considerations', count: 0 },
    ]);

    // match day
    if ('error' in body.matchDay) throw new Error('match day failed');
    expect(body.matchDay.overdue).toEqual([{
      matchId: 'overdue',
      date: at(-DAY),
      matchType: 'singles',
      participants: [
        { playerId: player, name: 'Played Wrestler' },
        { playerId: checkedIn, name: 'Checked In Wrestler' },
      ],
      eventId: event.eventId,
      eventName: 'Raw',
    }]);
    expect(body.matchDay.nextEvent).toEqual(expect.objectContaining({
      eventId: event.eventId,
      name: 'Raw',
      checkInsLocked: false,
      available: 1,
      tentative: 0,
      unavailable: 1,
    }));
    // Every visible, active player who did not answer; the deactivated player is left out.
    if (!body.matchDay.nextEvent) throw new Error('no next event');
    expect(body.matchDay.nextEvent.noResponse).toBe(5);
  });

  it('leaves out contracts, free agents and the gmInterference queue while economy is off', async () => {
    await setFeatures({ economy: false });
    const res = await getDashboard();
    expect(res.statusCode).toBe(200);
    expect(res.body.contracts).toBeUndefined();
    expect(res.body.freeAgents).toBeUndefined();
    if ('error' in res.body.queues) throw new Error('queues failed');
    expect(res.body.queues.map((queue) => queue.key)).not.toContain('gmInterference');
  });

  it('leaves out injured and the feature-gated queues while their features are off', async () => {
    await setFeatures({ injuries: false, stables: false, rivalries: false, transfers: false });
    const res = await getDashboard();
    if ('error' in res.body.unavailable) throw new Error('unavailable failed');
    expect(res.body.unavailable.injured).toBeUndefined();
    if ('error' in res.body.queues) throw new Error('queues failed');
    expect(res.body.queues.map((queue) => queue.key)).toEqual(['storylineRequests', 'gmInterference', 'videos', 'considerations']);
  });

  it('marks only the failing section as an error', async () => {
    vi.spyOn(repos.contracts, 'list').mockRejectedValue(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await getDashboard();
    expect(res.statusCode).toBe(200);
    expect(res.body.contracts).toEqual({ error: true });
    expect(res.body.freeAgents).toEqual({ seasonId: null, players: [] });
    expect('error' in res.body.matchDay).toBe(false);
    expect('error' in res.body.unavailable).toBe(false);
  });

  it('marks only the failing queue', async () => {
    vi.spyOn(repos.rivalries, 'listByStatus').mockRejectedValue(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await getDashboard();
    if ('error' in res.body.queues) throw new Error('queues failed');
    expect(res.body.queues.find((queue) => queue.key === 'rivalries')).toEqual({ key: 'rivalries', count: null, error: true });
    expect(res.body.queues.find((queue) => queue.key === 'factions')).toEqual({ key: 'factions', count: 0 });
  });

  it('lists a free agent whose only activity is a check-in', async () => {
    const seasonId = await seedSeason();
    const checkedIn = await seedPlayer('Tentative');
    const event = await repos.leagueOps.events.create({ name: 'Smackdown', eventType: 'weekly', date: at(-20 * DAY), seasonId });
    await repos.leagueOps.events.upsertCheckIn(event.eventId, checkedIn, 'tentative');

    const res = await getDashboard();
    if (!res.body.freeAgents || 'error' in res.body.freeAgents) throw new Error('free agents failed');
    expect(res.body.freeAgents.players).toEqual([expect.objectContaining({
      player: expect.objectContaining({ playerId: checkedIn }),
      reasons: ['checkedIn'],
    })]);
    expect(res.body.freeAgents.players[0].seasonRecord).toBeUndefined();
  });

  it('reads missing win, loss or draw counts on a standings row as 0', async () => {
    const seasonId = await seedSeason();
    const player = await seedPlayer('Partial');
    // Older SeasonStanding rows only carry the counters that were ever incremented.
    (repos.season as InMemorySeasonRepository).standingsStore.push({ seasonId, playerId: player, losses: 5, updatedAt: at(-DAY) } as unknown as SeasonStandingRow);

    const res = await getDashboard();
    if (!res.body.freeAgents || 'error' in res.body.freeAgents) throw new Error('free agents failed');
    expect(res.body.freeAgents.players[0].seasonRecord).toEqual({ wins: 0, losses: 5, draws: 0 });
  });

  it('lists overdue matches most recent first', async () => {
    const player = await seedPlayer('Busy');
    seedMatch({ matchId: 'older', date: at(-10 * DAY), status: 'scheduled', participants: [player] });
    seedMatch({ matchId: 'newer', date: at(-2 * DAY), status: 'scheduled', participants: [player] });

    const res = await getDashboard();
    if ('error' in res.body.matchDay) throw new Error('match day failed');
    expect(res.body.matchDay.overdue.map((match) => match.matchId)).toEqual(['newer', 'older']);
  });

  it('falls back to the last 14 days with no active season', async () => {
    const recent = await seedPlayer('Recent');
    const stale = await seedPlayer('Stale');
    seedMatch({ matchId: 'm1', date: at(-5 * DAY), status: 'completed', participants: [recent] });
    seedMatch({ matchId: 'm2', date: at(-30 * DAY), status: 'completed', participants: [stale] });

    const res = await getDashboard();
    if (!res.body.freeAgents || 'error' in res.body.freeAgents) throw new Error('free agents failed');
    expect(res.body.freeAgents.seasonId).toBeNull();
    expect(res.body.freeAgents.players).toEqual([expect.objectContaining({
      player: expect.objectContaining({ playerId: recent }),
      lastMatchDate: at(-5 * DAY),
      reasons: ['played'],
    })]);
  });

  it('flags an injury past its return date and shows no next event when none is ahead', async () => {
    const injured = await seedPlayer('Healing');
    seedInjury(injured, at(-DAY));
    await repos.leagueOps.events.create({ name: 'Old Show', eventType: 'weekly', date: at(-3 * DAY) });

    const res = await getDashboard();
    if ('error' in res.body.unavailable) throw new Error('unavailable failed');
    expect(res.body.unavailable.injured).toEqual([expect.objectContaining({ pastReturnDate: true })]);
    if ('error' in res.body.matchDay) throw new Error('match day failed');
    expect(res.body.matchDay).toEqual({ overdue: [], nextEvent: null });
  });
});
