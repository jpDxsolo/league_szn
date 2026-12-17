import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { APIGatewayProxyEvent } from 'aws-lambda';

vi.mock('../../../lib/authenticate', async () => {
  const { fakeAuthenticate } = await import('../../__tests__/visibilityTestHelpers');
  return { authenticate: fakeAuthenticate };
});

import { buildInMemoryRepositories } from '../../../lib/repositories/inMemory';
import {
  resetRepositoriesForTesting,
  setRepositoriesForTesting,
  type Repositories,
} from '../../../lib/repositories';
import type { LedgerEntryKind } from '../../../lib/repositories/ledger';
import { handler as adminRouter } from '../../admin/handler';
import { bearer, call, makeEvent } from '../../__tests__/visibilityTestHelpers';
import type { BalancesResult, LedgerFeedResult } from '../finances';

type Auth = Pick<APIGatewayProxyEvent, 'headers'>;
const GM: Auth = bearer('gm-sub', 'Moderator');

let repos: Repositories;
let rock: string;
let austin: string;

const getBalances = (auth: Auth = GM) =>
  call<BalancesResult & { message?: string }>(adminRouter, makeEvent({
    ...auth,
    httpMethod: 'GET',
    resource: '/admin/economy/balances',
    path: '/admin/economy/balances',
  }));

const getFeed = (query: Record<string, string> = {}, auth: Auth = GM) =>
  call<LedgerFeedResult & { message?: string }>(adminRouter, makeEvent({
    ...auth,
    httpMethod: 'GET',
    resource: '/admin/economy/ledger',
    path: '/admin/economy/ledger',
    queryStringParameters: query,
  }));

let posted = 0;
const post = async (playerId: string, kind: LedgerEntryKind, amount: number, at: string) => {
  vi.setSystemTime(new Date(at));
  posted += 1;
  await repos.runInTransaction(async (tx) => {
    tx.postLedgerEntry({ playerId, kind, amount, idempotencyKey: `test#${posted}` });
  });
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  repos = buildInMemoryRepositories();
  setRepositoriesForTesting(repos);
  rock = (await repos.roster.players.create({ name: 'Rock', currentWrestler: 'The Rock' })).playerId;
  austin = (await repos.roster.players.create({ name: 'Austin', currentWrestler: 'Stone Cold' })).playerId;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  resetRepositoriesForTesting();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('GET /admin/economy/balances', () => {
  it('lists every player highest balance first, with the total', async () => {
    await post(rock, 'bonus', 500, '2026-11-01T10:00:00.000Z');
    await post(austin, 'fine', -100, '2026-11-01T11:00:00.000Z');
    const quiet = (await repos.roster.players.create({ name: 'Mankind', currentWrestler: 'Mankind' })).playerId;
    await repos.roster.players.updateDiscipline(quiet, { strikes: [], deactivations: [], deactivatedAt: '2026-11-02T00:00:00.000Z' }, 0);

    const { statusCode, body } = await getBalances();

    expect(statusCode).toBe(200);
    expect(body.players.map((row) => [row.name, row.balance, row.deactivated])).toEqual([
      ['Rock', 500, false],
      ['Mankind', 0, true],
      ['Austin', -100, false],
    ]);
    expect(body.total).toBe(400);
  });

  it('adds the latest completed match date, and omits it for a player with none', async () => {
    const { matches } = repos.competition;
    await matches.create({ matchId: 'm-old', date: '2026-10-01T20:00:00.000Z', status: 'completed', participants: [rock] });
    await matches.create({ matchId: 'm-new', date: '2026-11-01T20:00:00.000Z', status: 'completed', participants: [rock] });
    await matches.create({ matchId: 'm-next', date: '2026-12-01T20:00:00.000Z', status: 'scheduled', participants: [austin] });

    const { body } = await getBalances();
    const byId = new Map(body.players.map((row) => [row.playerId, row]));

    expect(byId.get(rock)?.lastMatchDate).toBe('2026-11-01T20:00:00.000Z');
    expect(byId.get(austin)).not.toHaveProperty('lastMatchDate');
  });

  // NICK-05d
  it('sends the nickname with a real wrestler', async () => {
    await repos.roster.players.update(rock, { nickname: '  The Great One  ' });

    const { body } = await getBalances();
    const byId = new Map(body.players.map((row) => [row.playerId, row]));

    expect(byId.get(rock)?.nickname).toBe('The Great One');
    expect(byId.get(austin)).not.toHaveProperty('nickname');
  });

  it('leaves the nickname out for a player without a wrestler', async () => {
    const rookie = (await repos.roster.players.create({ name: 'Rookie Ron', currentWrestler: 'Needs Wrestler' })).playerId;
    await repos.roster.players.update(rookie, { nickname: 'Rookie' });

    const { body } = await getBalances();
    const row = body.players.find((player) => player.playerId === rookie);

    expect(row?.currentWrestler).toBe('Needs Wrestler');
    expect(row).not.toHaveProperty('nickname');
  });

  it.each([['Wrestler'], ['Fantasy']])('refuses %s with 403', async (role) => {
    expect((await getBalances(bearer('someone', role))).statusCode).toBe(403);
  });
});

describe('GET /admin/economy/ledger', () => {
  beforeEach(async () => {
    await post(rock, 'perMatchPay', 150, '2026-11-01T20:00:00.000Z');
    await post(austin, 'perMatchPay', 150, '2026-11-01T20:00:01.000Z');
    await post(rock, 'winBonus', 75, '2026-11-08T20:00:00.000Z');
    await post(austin, 'fine', -100, '2026-11-15T20:00:00.000Z');
    await post(rock, 'bonus', 300, '2026-11-30T23:59:59.000Z');
  });

  it('lists entries across players newest first, with names', async () => {
    const { statusCode, body } = await getFeed();
    expect(statusCode).toBe(200);
    expect(body.items.map((entry) => [entry.playerName, entry.kind, entry.amount])).toEqual([
      ['The Rock', 'bonus', 300],
      ['Stone Cold', 'fine', -100],
      ['The Rock', 'winBonus', 75],
      ['Stone Cold', 'perMatchPay', 150],
      ['The Rock', 'perMatchPay', 150],
    ]);
    expect(body.nextCursor).toBeUndefined();
  });

  it('names players with their nickname, and a player without a wrestler by their own name (NICK-04)', async () => {
    await repos.roster.players.update(rock, { nickname: 'The Great One' });
    const rookie = (await repos.roster.players.create({ name: 'Rookie Ron', currentWrestler: 'Needs Wrestler' })).playerId;
    await post(rookie, 'bonus', 50, '2026-12-01T10:00:00.000Z');

    const { body } = await getFeed({ kind: 'bonus' });

    expect(body.items.map((entry) => entry.playerName)).toEqual(['Rookie Ron', '"The Great One" The Rock']);
  });

  it('filters by kind and player', async () => {
    const byKind = await getFeed({ kind: 'perMatchPay,bonus' });
    expect(byKind.body.items.map((entry) => entry.kind)).toEqual(['bonus', 'perMatchPay', 'perMatchPay']);

    const byPlayer = await getFeed({ playerId: austin });
    expect(byPlayer.body.items.every((entry) => entry.playerId === austin)).toBe(true);
    expect(byPlayer.body.items).toHaveLength(2);
  });

  it('treats from and to as whole days', async () => {
    const { body } = await getFeed({ from: '2026-11-08', to: '2026-11-30' });
    expect(body.items.map((entry) => entry.kind)).toEqual(['bonus', 'fine', 'winBonus']);
  });

  it('pages with the cursor', async () => {
    const first = await getFeed({ limit: '2' });
    expect(first.body.items).toHaveLength(2);
    expect(first.body.nextCursor).toBeDefined();

    const second = await getFeed({ limit: '2', cursor: first.body.nextCursor ?? '' });
    const third = await getFeed({ limit: '2', cursor: second.body.nextCursor ?? '' });
    const all = [...first.body.items, ...second.body.items, ...third.body.items];
    expect(all.map((entry) => entry.entryId)).toEqual((await getFeed()).body.items.map((entry) => entry.entryId));
    expect(third.body.nextCursor).toBeUndefined();
  });

  it.each([
    [{ kind: 'lottery' }],
    [{ from: '2026-13-01' }],
    [{ to: 'yesterday' }],
    [{ from: '2026-11-30', to: '2026-11-01' }],
    [{ limit: '0' }],
    [{ cursor: 'not-a-cursor' }],
  ])('rejects %j', async (query) => {
    expect((await getFeed(query)).statusCode).toBe(400);
  });

  it('refuses a Wrestler with 403', async () => {
    expect((await getFeed({}, bearer('someone', 'Wrestler'))).statusCode).toBe(403);
  });
});
