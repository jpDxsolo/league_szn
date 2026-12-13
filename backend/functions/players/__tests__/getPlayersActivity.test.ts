import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { APIGatewayProxyEvent, Context, Callback } from 'aws-lambda';

const { mockCaller } = vi.hoisted(() => ({ mockCaller: vi.fn() }));
vi.mock('../../../lib/optionalCaller', () => ({
  getVerifiedCaller: mockCaller,
  isStaff: (caller: { groups?: string[] } | null) =>
    Boolean(caller?.groups?.some((group) => group === 'Admin' || group === 'Moderator')),
}));

import { buildInMemoryRepositories } from '../../../lib/repositories/inMemory';
import { setRepositoriesForTesting, resetRepositoriesForTesting, type Repositories } from '../../../lib/repositories';
import { handler as getPlayers } from '../getPlayers';

const ctx = {} as Context;
const cb: Callback = () => {};
let repos: Repositories;

const event = (query: Record<string, string> | null): APIGatewayProxyEvent => ({
  body: null,
  headers: {},
  multiValueHeaders: {},
  httpMethod: 'GET',
  isBase64Encoded: false,
  path: '/players',
  pathParameters: null,
  queryStringParameters: query,
  multiValueQueryStringParameters: null,
  stageVariables: null,
  resource: '/players',
  requestContext: {} as APIGatewayProxyEvent['requestContext'],
});

function storeMatch(matchId: string, date: string, participants: string[], status = 'completed') {
  const store = (repos.competition as unknown as { matchesStore: Map<string, Record<string, unknown>> }).matchesStore;
  store.set(matchId, { matchId, date, participants, status, matchFormat: 'singles' });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetRepositoriesForTesting();
  repos = buildInMemoryRepositories();
  setRepositoriesForTesting(repos);
});

describe('getPlayers withActivity', () => {
  it('adds each player\'s latest completed match date for staff', async () => {
    mockCaller.mockResolvedValue({ sub: 'gm', groups: ['Moderator'] });
    const busy = await repos.roster.players.create({ name: 'Busy', currentWrestler: 'Rock' });
    const idle = await repos.roster.players.create({ name: 'Idle', currentWrestler: 'Cena' });
    storeMatch('m1', '2026-12-01T00:00:00.000Z', [busy.playerId, 'other']);
    storeMatch('m2', '2026-12-10T00:00:00.000Z', [busy.playerId]);
    storeMatch('m3', '2026-12-12T00:00:00.000Z', [busy.playerId, idle.playerId], 'scheduled');

    const result = await getPlayers(event({ withActivity: 'true' }), ctx, cb);

    const rows = JSON.parse(result!.body) as Array<{ name: string; lastMatchDate?: string }>;
    expect(rows.find((row) => row.name === 'Busy')?.lastMatchDate).toBe('2026-12-10T00:00:00.000Z');
    expect(rows.find((row) => row.name === 'Idle')).not.toHaveProperty('lastMatchDate');
  });

  it('ignores the option for players and guests', async () => {
    const player = await repos.roster.players.create({ name: 'Busy', currentWrestler: 'Rock' });
    storeMatch('m1', '2026-12-10T00:00:00.000Z', [player.playerId]);
    const listCompleted = vi.spyOn(repos.competition.matches, 'listCompleted');

    for (const caller of [null, { sub: 'w', groups: ['Wrestler'] }]) {
      mockCaller.mockResolvedValue(caller);
      const result = await getPlayers(event({ withActivity: 'true' }), ctx, cb);
      expect(JSON.parse(result!.body)[0]).not.toHaveProperty('lastMatchDate');
    }
    expect(listCompleted).not.toHaveBeenCalled();
  });

  it('does not load matches without the option', async () => {
    mockCaller.mockResolvedValue({ sub: 'gm', groups: ['Admin'] });
    await repos.roster.players.create({ name: 'Busy', currentWrestler: 'Rock' });
    const listCompleted = vi.spyOn(repos.competition.matches, 'listCompleted');

    await getPlayers(event(null), ctx, cb);

    expect(listCompleted).not.toHaveBeenCalled();
  });
});
