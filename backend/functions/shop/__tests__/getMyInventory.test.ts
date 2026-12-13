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
import { handler as adminRouter } from '../../admin/handler';
import { bearer, call, makeEvent } from '../../__tests__/visibilityTestHelpers';
import { APPLIED_ITEMS_LIMIT, type MyInventory } from '../getMyInventory';

let repos: Repositories;
let playerId: string;
let otherId: string;

const PLAYER_SUB = 'player-sub';

const getInventory = (auth: Pick<APIGatewayProxyEvent, 'headers'> = bearer(PLAYER_SUB, 'Wrestler')) =>
  call<MyInventory & { message?: string }>(adminRouter, makeEvent({
    ...auth,
    httpMethod: 'GET',
    resource: '/inventory/me',
    path: '/inventory/me',
  }));

const row = (owner: string, itemId: string, purchasedAt: string): InventoryItem => ({
  playerId: owner,
  itemId,
  item: 'staminaTopUp',
  status: 'unused',
  purchasedAt,
  purchaseKey: `key-${itemId}`,
  price: 100,
});

async function addItems(rows: InventoryItem[]): Promise<void> {
  await repos.runInTransaction(async (tx) => {
    for (const item of rows) tx.addInventoryItem(item);
  });
}

async function apply(owner: string, itemId: string, appliedAt: string): Promise<void> {
  await repos.runInTransaction(async (tx) => {
    tx.markInventoryItemApplied(owner, itemId, {
      appliedAt,
      outcome: { item: 'staminaTopUp', previousStamina: 40, stamina: 60 },
    });
  });
}

async function scheduleMatch(matchId: string, date: string, participants: string[], simBoosts?: unknown[]): Promise<void> {
  await repos.competition.matches.create({
    matchId,
    createdAt: '2026-11-24T00:00:00.000Z',
    date,
    matchFormat: 'singles',
    participants,
    isChampionship: false,
    status: 'scheduled',
    ...(simBoosts && { simBoosts }),
  });
}

beforeEach(async () => {
  repos = buildInMemoryRepositories();
  setRepositoriesForTesting(repos);
  playerId = (await repos.roster.players.create({ name: 'Me', currentWrestler: 'The Rock' })).playerId;
  await repos.roster.players.update(playerId, { userId: PLAYER_SUB });
  otherId = (await repos.roster.players.create({ name: 'Other', currentWrestler: 'Edge' })).playerId;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  resetRepositoriesForTesting();
  vi.restoreAllMocks();
});

describe('GET /inventory/me (SHOP-02)', () => {
  it('splits unused and applied items, newest first', async () => {
    await addItems([
      row(playerId, 'a', '2026-12-01T00:00:00.000Z'),
      row(playerId, 'b', '2026-12-02T00:00:00.000Z'),
      row(playerId, 'c', '2026-12-03T00:00:00.000Z'),
      row(playerId, 'd', '2026-12-04T00:00:00.000Z'),
    ]);
    await apply(playerId, 'a', '2026-12-10T00:00:00.000Z');
    await apply(playerId, 'c', '2026-12-05T00:00:00.000Z');

    const { statusCode, body } = await getInventory();

    expect(statusCode).toBe(200);
    expect(body.unused.map((item) => item.itemId)).toEqual(['d', 'b']);
    expect(body.unused.every((item) => item.status === 'unused')).toBe(true);
    // Newest use first, not newest purchase.
    expect(body.applied.map((item) => item.itemId)).toEqual(['a', 'c']);
    expect(body.applied[0]).toMatchObject({ status: 'applied', appliedAt: '2026-12-10T00:00:00.000Z' });
  });

  it("shows only the caller's items", async () => {
    await addItems([row(playerId, 'mine', '2026-12-01T00:00:00.000Z'), row(otherId, 'theirs', '2026-12-02T00:00:00.000Z')]);
    await addItems([row(otherId, 'theirs-used', '2026-12-03T00:00:00.000Z')]);
    await apply(otherId, 'theirs-used', '2026-12-04T00:00:00.000Z');

    const { body } = await getInventory();

    expect(body.unused.map((item) => item.itemId)).toEqual(['mine']);
    expect(body.applied).toEqual([]);
  });

  it(`returns at most ${APPLIED_ITEMS_LIMIT} applied items`, async () => {
    const rows = Array.from({ length: APPLIED_ITEMS_LIMIT + 3 }, (_, index) =>
      row(playerId, `i${String(index).padStart(3, '0')}`, `2026-11-01T00:00:${String(index % 60).padStart(2, '0')}.000Z`));
    for (let start = 0; start < rows.length; start += 20) await addItems(rows.slice(start, start + 20));
    for (const [index, item] of rows.entries()) {
      await apply(playerId, item.itemId, new Date(Date.UTC(2026, 11, 1) + index * 1000).toISOString());
    }

    const { body } = await getInventory();

    expect(body.applied).toHaveLength(APPLIED_ITEMS_LIMIT);
    expect(body.applied[0].itemId).toBe(rows[rows.length - 1].itemId);
  });

  it('lists active shields and sim boosts on upcoming matches as activeEffects', async () => {
    const shield: PlayerEffect = {
      effectId: 's1', kind: 'injuryShield', reduction: 0.5, matchesLeft: 2,
      purchasedAt: '2026-11-01T00:00:00.000Z', purchaseKey: 'k-s1',
    };
    const usedUp: PlayerEffect = { ...shield, effectId: 's0', matchesLeft: 0, purchaseKey: 'k-s0' };
    await repos.runInTransaction(async (tx) => {
      tx.postLedgerEntry({ playerId, kind: 'gmAdjust', amount: 1, idempotencyKey: 'plant', appendPlayerEffects: [usedUp, shield] });
    });
    const myBoost = { playerId, boost: 5, purchasedAt: '2026-11-02T00:00:00.000Z', purchaseKey: 'k-b1' };
    const theirBoost = { playerId: otherId, boost: 5, purchasedAt: '2026-11-02T00:00:00.000Z', purchaseKey: 'k-b2' };
    await scheduleMatch('later', '2026-12-20T00:00:00.000Z', [playerId, otherId], [myBoost, theirBoost]);
    await scheduleMatch('sooner', '2026-12-10T00:00:00.000Z', [playerId, otherId], [myBoost]);
    await scheduleMatch('theirs', '2026-12-11T00:00:00.000Z', [otherId], [theirBoost]);
    await repos.competition.matches.create({
      matchId: 'done', createdAt: '2026-11-01T00:00:00.000Z', date: '2026-11-05T00:00:00.000Z', matchFormat: 'singles',
      participants: [playerId], isChampionship: false, status: 'completed', simBoosts: [myBoost],
    });

    const { body } = await getInventory();

    expect(body.activeEffects.injuryShields).toEqual([shield]);
    expect(body.activeEffects.simBoosts).toEqual([
      { ...myBoost, matchId: 'sooner', matchDate: '2026-12-10T00:00:00.000Z' },
      { ...myBoost, matchId: 'later', matchDate: '2026-12-20T00:00:00.000Z' },
    ]);
  });

  it('is empty for a player with nothing bought', async () => {
    const { statusCode, body } = await getInventory();
    expect(statusCode).toBe(200);
    expect(body).toEqual({ unused: [], applied: [], activeEffects: { injuryShields: [], simBoosts: [] } });
  });

  it('refuses a caller with no player profile (404) and a non-wrestler (403)', async () => {
    expect((await getInventory(bearer('stranger-sub', 'Wrestler'))).statusCode).toBe(404);
    expect((await getInventory(bearer(PLAYER_SUB, 'Fantasy'))).statusCode).toBe(403);
  });
});
