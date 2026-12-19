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
import type { InventoryItem, PlayerEffect } from '../../../lib/repositories/types';
import type { PurchasableItem } from '../../../lib/economy/effects';
import { handler as adminRouter } from '../../admin/handler';
import { bearer, call, makeEvent } from '../../__tests__/visibilityTestHelpers';
import type { AdminInventoryResult, PurchaseSummaryResult } from '../inventoryAdmin';

type Auth = Pick<APIGatewayProxyEvent, 'headers'>;
const GM: Auth = bearer('gm-sub', 'Moderator');
const ADMIN: Auth = bearer('admin-sub', 'Admin');

let repos: Repositories;
let rock: string;
let austin: string;

const getInventory = (query: Record<string, string> = {}, auth: Auth = GM) =>
  call<AdminInventoryResult & { message?: string }>(adminRouter, makeEvent({
    ...auth,
    httpMethod: 'GET',
    resource: '/admin/inventory',
    path: '/admin/inventory',
    queryStringParameters: query,
  }));

const getSummary = (query: Record<string, string> = {}, auth: Auth = GM) =>
  call<PurchaseSummaryResult & { message?: string }>(adminRouter, makeEvent({
    ...auth,
    httpMethod: 'GET',
    resource: '/admin/economy/purchases/summary',
    path: '/admin/economy/purchases/summary',
    queryStringParameters: query,
  }));

const row = (
  owner: string,
  itemId: string,
  purchasedAt: string,
  item: PurchasableItem = 'staminaTopUp',
  price = 100,
): InventoryItem => ({
  playerId: owner,
  itemId,
  item,
  status: 'unused',
  purchasedAt,
  purchaseKey: `key-${itemId}`,
  price,
});

async function addItems(rows: InventoryItem[]): Promise<void> {
  await repos.runInTransaction(async (tx) => {
    for (const item of rows) tx.addInventoryItem(item);
  });
}

async function apply(owner: string, itemId: string, appliedAt: string, appliedTarget?: string): Promise<void> {
  await repos.runInTransaction(async (tx) => {
    tx.markInventoryItemApplied(owner, itemId, {
      appliedAt,
      ...(appliedTarget && { appliedTarget }),
      outcome: { item: 'staminaTopUp', previousStamina: 40, stamina: 60 },
    });
  });
}

beforeEach(async () => {
  repos = buildInMemoryRepositories();
  setRepositoriesForTesting(repos);
  await repos.user.siteConfig.updateFeatures({ economy: true });
  rock = (await repos.roster.players.create({ name: 'Rock', currentWrestler: 'The Rock' })).playerId;
  austin = (await repos.roster.players.create({ name: 'Austin', currentWrestler: 'Stone Cold' })).playerId;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  resetRepositoriesForTesting();
  vi.restoreAllMocks();
});

describe('GET /admin/inventory (FINP-01)', () => {
  it('lists every player\'s items newest first, with owner names and the applied fields', async () => {
    await addItems([
      row(rock, 'r1', '2026-12-01T10:00:00.000Z'),
      row(austin, 'a1', '2026-12-02T10:00:00.000Z'),
    ]);
    await apply(rock, 'r1', '2026-12-05T10:00:00.000Z', 'match-1');

    const { statusCode, body } = await getInventory();

    expect(statusCode).toBe(200);
    expect(body.items.map((item) => item.itemId)).toEqual(['a1', 'r1']);
    expect(body.items[0]).toMatchObject({ playerName: 'Austin', currentWrestler: 'Stone Cold', status: 'unused' });
    expect(body.items[1]).toMatchObject({
      playerName: 'Rock',
      currentWrestler: 'The Rock',
      status: 'applied',
      purchasedAt: '2026-12-01T10:00:00.000Z',
      appliedAt: '2026-12-05T10:00:00.000Z',
      appliedTarget: 'match-1',
      outcome: { item: 'staminaTopUp', previousStamina: 40, stamina: 60 },
    });
    expect(body.nextCursor).toBeUndefined();
    expect(body.activeEffects).toBeUndefined();
  });

  // NICK-05d
  it('sends the owner\'s nickname with a real wrestler, in the list and for one player', async () => {
    await repos.roster.players.update(rock, { nickname: 'The Great One' });
    await addItems([
      row(rock, 'r1', '2026-12-01T10:00:00.000Z'),
      row(austin, 'a1', '2026-12-02T10:00:00.000Z'),
    ]);

    const all = await getInventory();
    expect(all.body.items.find((item) => item.itemId === 'r1')?.nickname).toBe('The Great One');
    expect(all.body.items.find((item) => item.itemId === 'a1')).not.toHaveProperty('nickname');

    const one = await getInventory({ playerId: rock });
    expect(one.body.items[0]).toMatchObject({ currentWrestler: 'The Rock', nickname: 'The Great One' });
  });

  it('leaves the nickname out for an owner without a wrestler', async () => {
    const rookie = (await repos.roster.players.create({ name: 'Rookie Ron', currentWrestler: 'Needs Wrestler' })).playerId;
    await repos.roster.players.update(rookie, { nickname: 'Rookie' });
    await addItems([row(rookie, 'k1', '2026-12-01T10:00:00.000Z')]);

    const { body } = await getInventory();

    expect(body.items[0]).toMatchObject({ playerName: 'Rookie Ron', currentWrestler: 'Needs Wrestler' });
    expect(body.items[0]).not.toHaveProperty('nickname');
  });

  it('filters by player and adds that player\'s activeEffects', async () => {
    await addItems([
      row(rock, 'r1', '2026-12-01T10:00:00.000Z'),
      row(austin, 'a1', '2026-12-02T10:00:00.000Z'),
    ]);
    const shield: PlayerEffect = {
      effectId: 's1', kind: 'injuryShield', reduction: 0.5, matchesLeft: 2,
      purchasedAt: '2026-11-01T00:00:00.000Z', purchaseKey: 'k-s1',
    };
    await repos.runInTransaction(async (tx) => {
      tx.postLedgerEntry({ playerId: rock, kind: 'gmAdjust', amount: 1, idempotencyKey: 'plant', appendPlayerEffects: [shield] });
    });
    const boost = { playerId: rock, boost: 5, purchasedAt: '2026-11-02T00:00:00.000Z', purchaseKey: 'k-b1' };
    await repos.competition.matches.create({
      matchId: 'next', createdAt: '2026-11-24T00:00:00.000Z', date: '2026-12-20T00:00:00.000Z',
      matchFormat: 'singles', participants: [rock, austin], isChampionship: false, status: 'scheduled', simBoosts: [boost],
    });

    const { statusCode, body } = await getInventory({ playerId: rock });

    expect(statusCode).toBe(200);
    expect(body.items.map((item) => item.itemId)).toEqual(['r1']);
    expect(body.items[0].playerName).toBe('Rock');
    expect(body.activeEffects).toEqual({
      injuryShields: [shield],
      simBoosts: [{ ...boost, matchId: 'next', matchDate: '2026-12-20T00:00:00.000Z' }],
    });
  });

  it('returns empty activeEffects for a player with nothing running, and 404 for an unknown player', async () => {
    const { body } = await getInventory({ playerId: austin });
    expect(body).toEqual({ items: [], activeEffects: { injuryShields: [], simBoosts: [] } });

    expect((await getInventory({ playerId: 'nobody' })).statusCode).toBe(404);
  });

  it('filters by status', async () => {
    await addItems([
      row(rock, 'r1', '2026-12-01T10:00:00.000Z'),
      row(rock, 'r2', '2026-12-02T10:00:00.000Z'),
      row(austin, 'a1', '2026-12-03T10:00:00.000Z'),
    ]);
    await apply(rock, 'r1', '2026-12-05T10:00:00.000Z');

    expect((await getInventory({ status: 'applied' })).body.items.map((item) => item.itemId)).toEqual(['r1']);
    expect((await getInventory({ status: 'unused' })).body.items.map((item) => item.itemId)).toEqual(['a1', 'r2']);
    expect((await getInventory({ status: 'unused', playerId: rock })).body.items.map((item) => item.itemId))
      .toEqual(['r2']);
  });

  it('filters by item', async () => {
    await addItems([
      row(rock, 'r1', '2026-12-01T10:00:00.000Z', 'rehab'),
      row(austin, 'a1', '2026-12-02T10:00:00.000Z', 'injuryShield'),
    ]);

    expect((await getInventory({ item: 'rehab' })).body.items.map((item) => item.itemId)).toEqual(['r1']);
    expect((await getInventory({ item: 'injuryShield', playerId: rock })).body.items).toEqual([]);
  });

  it('filters by purchase date, with both ends inclusive', async () => {
    await addItems([
      row(rock, 'nov', '2026-11-30T23:59:59.000Z'),
      row(rock, 'first', '2026-12-01T00:00:00.000Z'),
      row(austin, 'last', '2026-12-02T23:59:59.000Z'),
      row(austin, 'after', '2026-12-03T00:00:00.000Z'),
    ]);

    const range = { from: '2026-12-01', to: '2026-12-02' };
    expect((await getInventory(range)).body.items.map((item) => item.itemId)).toEqual(['last', 'first']);
    expect((await getInventory({ ...range, playerId: rock })).body.items.map((item) => item.itemId)).toEqual(['first']);
  });

  it('pages with the cursor, across players and for one player', async () => {
    await addItems([
      row(rock, 'r1', '2026-12-01T10:00:00.000Z'),
      row(austin, 'a1', '2026-12-02T10:00:00.000Z'),
      row(rock, 'r2', '2026-12-03T10:00:00.000Z'),
    ]);

    const first = await getInventory({ limit: '2' });
    expect(first.body.items.map((item) => item.itemId)).toEqual(['r2', 'a1']);
    expect(first.body.nextCursor).toBeDefined();
    const second = await getInventory({ limit: '2', cursor: first.body.nextCursor as string });
    expect(second.body.items.map((item) => item.itemId)).toEqual(['r1']);
    expect(second.body.nextCursor).toBeUndefined();

    const mineFirst = await getInventory({ playerId: rock, limit: '1' });
    expect(mineFirst.body.items.map((item) => item.itemId)).toEqual(['r2']);
    const mineNext = await getInventory({ playerId: rock, limit: '1', cursor: mineFirst.body.nextCursor as string });
    expect(mineNext.body.items.map((item) => item.itemId)).toEqual(['r1']);
    expect(mineNext.body.nextCursor).toBeUndefined();
  });

  it('rejects bad filters with 400', async () => {
    expect((await getInventory({ status: 'lost' })).statusCode).toBe(400);
    expect((await getInventory({ item: 'gmInterference' })).statusCode).toBe(400);
    expect((await getInventory({ from: '2026-13-01' })).statusCode).toBe(400);
    expect((await getInventory({ from: '2026-12-02', to: '2026-12-01' })).statusCode).toBe(400);
    expect((await getInventory({ limit: '0' })).statusCode).toBe(400);
    expect((await getInventory({ cursor: 'not-a-cursor' })).statusCode).toBe(400);
    expect((await getInventory({ cursor: 'not-a-cursor', playerId: rock })).statusCode).toBe(400);
  });

  it('lets an Admin in, refuses a Wrestler (403), and is 403 while the economy is off', async () => {
    expect((await getInventory({}, ADMIN)).statusCode).toBe(200);
    expect((await getInventory({}, bearer('player-sub', 'Wrestler'))).statusCode).toBe(403);

    await repos.user.siteConfig.updateFeatures({ economy: false });
    expect((await getInventory()).statusCode).toBe(403);
  });
});

describe('GET /admin/economy/purchases/summary (FINP-01)', () => {
  it('counts each item by where it is now and adds up the money kept', async () => {
    await addItems([
      row(rock, 'r1', '2026-12-01T10:00:00.000Z', 'staminaTopUp', 100),
      row(rock, 'r2', '2026-12-02T10:00:00.000Z', 'staminaTopUp', 120),
      row(austin, 'a1', '2026-12-03T10:00:00.000Z', 'rehab', 300),
      { ...row(austin, 'a2', '2026-12-04T10:00:00.000Z', 'rehab', 300), status: 'refunded', refundedAt: '2026-12-05T00:00:00.000Z' },
    ]);
    await apply(rock, 'r1', '2026-12-06T10:00:00.000Z');

    const { statusCode, body } = await getSummary();

    expect(statusCode).toBe(200);
    expect(body.items).toEqual([
      { item: 'injuryShield', bought: 0, unused: 0, applied: 0, refunded: 0, spent: 0 },
      { item: 'rehab', bought: 2, unused: 1, applied: 0, refunded: 1, spent: 300 },
      { item: 'staminaTopUp', bought: 2, unused: 1, applied: 1, refunded: 0, spent: 220 },
      { item: 'simInterference', bought: 0, unused: 0, applied: 0, refunded: 0, spent: 0 },
      { item: 'attack', bought: 0, unused: 0, applied: 0, refunded: 0, spent: 0 },
      { item: 'maskedAttack', bought: 0, unused: 0, applied: 0, refunded: 0, spent: 0 },
    ]);
    expect(body.totalSpent).toBe(520);
    for (const summaryRow of body.items) {
      expect(summaryRow.unused + summaryRow.applied + summaryRow.refunded).toBe(summaryRow.bought);
    }
  });

  it('covers the whole date range, not one page', async () => {
    const rows = Array.from({ length: 205 }, (_, index) =>
      row(index % 2 === 0 ? rock : austin, `i${String(index).padStart(3, '0')}`,
        new Date(Date.UTC(2026, 11, 1) + index * 60_000).toISOString(), 'staminaTopUp', 10));
    for (let start = 0; start < rows.length; start += 20) await addItems(rows.slice(start, start + 20));
    await addItems([row(rock, 'outside', '2026-12-05T00:00:00.000Z', 'staminaTopUp', 999)]);

    const { body } = await getSummary({ from: '2026-12-01', to: '2026-12-01' });

    const stamina = body.items.find((summaryRow) => summaryRow.item === 'staminaTopUp');
    expect(stamina).toMatchObject({ bought: 205, unused: 205, spent: 2050 });
    expect(body.totalSpent).toBe(2050);
  });

  it('rejects a bad date with 400', async () => {
    expect((await getSummary({ to: 'yesterday' })).statusCode).toBe(400);
  });

  it('refuses a Wrestler (403) and is 403 while the economy is off', async () => {
    expect((await getSummary({}, bearer('player-sub', 'Wrestler'))).statusCode).toBe(403);
    await repos.user.siteConfig.updateFeatures({ economy: false });
    expect((await getSummary()).statusCode).toBe(403);
  });
});
