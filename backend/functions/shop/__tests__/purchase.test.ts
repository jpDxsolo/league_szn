import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { APIGatewayProxyEvent } from 'aws-lambda';

vi.mock('uuid', async () => {
  const { randomUUID } = await import('node:crypto');
  return { v4: () => randomUUID() };
});
vi.mock('../../../lib/authenticate', async () => {
  const { fakeAuthenticate } = await import('../../__tests__/visibilityTestHelpers');
  return { authenticate: fakeAuthenticate };
});
vi.mock('../../../lib/notifications', () => ({
  createNotification: vi.fn(),
  createNotifications: vi.fn(),
}));
vi.mock('../../../lib/staffUsers', () => ({ listStaffUserIds: vi.fn() }));

import { buildInMemoryRepositories } from '../../../lib/repositories/inMemory';
import {
  resetRepositoriesForTesting,
  setRepositoriesForTesting,
  type Repositories,
} from '../../../lib/repositories';
import { DEFAULT_ECONOMY_SETTINGS, toEconomySettingsInput } from '../../../lib/policies/economyDefaults';
import { toCurrentInjury } from '../../../lib/repositories/injuries';
import type { PlayerEffect } from '../../../lib/repositories/types';
import { createNotifications } from '../../../lib/notifications';
import { listStaffUserIds } from '../../../lib/staffUsers';
import { handler as adminRouter } from '../../admin/handler';
import { bearer, call, makeEvent } from '../../__tests__/visibilityTestHelpers';
import type { PurchaseResult } from '../purchase';

type Body = PurchaseResult & { message?: string; code?: string };

let repos: Repositories;
let playerId: string;
let rivalId: string;

const BUYER_SUB = 'buyer-sub';

const buy = (body: Record<string, unknown>, auth: Pick<APIGatewayProxyEvent, 'headers'> = bearer(BUYER_SUB, 'Wrestler')) =>
  call<Body>(adminRouter, makeEvent({
    ...auth,
    httpMethod: 'POST',
    resource: '/shop/purchase',
    path: '/shop/purchase',
    body: JSON.stringify(body),
  }));

async function fund(targetId: string, amount: number): Promise<void> {
  await repos.runInTransaction(async (tx) => {
    tx.postLedgerEntry({
      playerId: targetId,
      kind: 'gmAdjust',
      amount,
      idempotencyKey: `test#${targetId}#${Math.random()}`,
    });
  });
}

async function scheduleMatch(participants: string[]): Promise<string> {
  const match = await repos.competition.matches.create({
    matchId: `match-${Math.random().toString(36).slice(2)}`,
    createdAt: '2026-11-24T00:00:00.000Z',
    date: '2026-12-01T00:00:00.000Z',
    matchFormat: 'singles',
    participants,
    isChampionship: false,
    status: 'scheduled',
  });
  return match.matchId;
}

const balanceOf = async (id: string) => (await repos.roster.players.findById(id))?.balance ?? 0;
const inventoryOf = (id: string) => repos.inventory.listForPlayer(id);

async function setStamina(id: string, stamina: number): Promise<void> {
  await repos.runInTransaction(async (tx) => {
    tx.updatePlayerCondition(id, { stamina });
  });
}

/** Puts an open injury on the player. */
async function injure(id: string, startedAt: string, returnsAt: string): Promise<void> {
  const injury = {
    playerId: id,
    startedAt,
    injuryId: `inj-${id}`,
    source: 'match' as const,
    severity: 'major' as const,
    weeks: 4,
    returnsAt,
    changes: [],
  };
  await repos.runInTransaction(async (tx) => {
    tx.putInjury(injury);
    tx.updatePlayerCondition(id, { currentInjury: toCurrentInjury(injury) });
  });
}

beforeEach(async () => {
  repos = buildInMemoryRepositories();
  setRepositoriesForTesting(repos);
  await repos.user.siteConfig.updateFeatures({ economy: true });
  playerId = (await repos.roster.players.create({ name: 'Buyer', currentWrestler: 'The Rock' })).playerId;
  await repos.roster.players.update(playerId, { userId: BUYER_SUB });
  rivalId = (await repos.roster.players.create({ name: 'Rival', currentWrestler: 'Mankind' })).playerId;
  vi.mocked(createNotifications).mockReset().mockResolvedValue(undefined);
  vi.mocked(listStaffUserIds).mockReset().mockResolvedValue(['admin-sub', 'mod-sub']);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  resetRepositoriesForTesting();
  vi.restoreAllMocks();
});

const { shop } = DEFAULT_ECONOMY_SETTINGS;

describe('POST /shop/purchase (SHOP-02: into the inventory)', () => {
  it('charges the price and adds an unused inventory item in the same transaction', async () => {
    await fund(playerId, 1000);
    const { statusCode, body } = await buy({ item: 'injuryShield' });
    expect(statusCode).toBe(201);
    expect(body.balance).toBe(1000 - shop.injuryShield.price);
    expect(body.entry).toMatchObject({ playerId, kind: 'purchase', amount: -shop.injuryShield.price, refType: 'shop', refId: 'injuryShield' });
    expect(body.item).toMatchObject({
      playerId,
      item: 'injuryShield',
      status: 'unused',
      price: shop.injuryShield.price,
      purchaseKey: body.entry.idempotencyKey,
    });
    expect(body.unusedCount).toBe(1);
    expect(body.alreadyApplied).toBe(false);

    expect(await inventoryOf(playerId)).toEqual([body.item]);
    const stored = await repos.roster.players.findById(playerId);
    expect(stored?.balance).toBe(1000 - shop.injuryShield.price);
    // Nothing goes on Player.effects any more.
    expect(stored?.effects ?? []).toEqual([]);
  });

  it('applies nothing at purchase: a stamina top-up leaves stamina alone', async () => {
    await fund(playerId, 500);
    await setStamina(playerId, 50);
    const { statusCode, body } = await buy({ item: 'staminaTopUp' });
    expect(statusCode).toBe(201);
    expect(body.item).toMatchObject({ item: 'staminaTopUp', status: 'unused' });
    const stored = await repos.roster.players.findById(playerId);
    expect(stored?.stamina).toBe(50);
    expect(stored?.effects ?? []).toEqual([]);
  });

  it('applies nothing at purchase: rehab leaves the injury return date alone', async () => {
    await fund(playerId, 1000);
    const now = Date.now();
    const startedAt = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const returnsAt = new Date(now + 4 * 7 * 24 * 60 * 60 * 1000).toISOString();
    await injure(playerId, startedAt, returnsAt);

    const { statusCode, body } = await buy({ item: 'rehab' });
    expect(statusCode).toBe(201);
    expect(body.item).toMatchObject({ item: 'rehab', status: 'unused' });
    const stored = await repos.roster.players.findById(playerId);
    expect(stored?.currentInjury?.returnsAt).toBe(returnsAt);
    expect((await repos.injuries.get(playerId, startedAt))?.changes).toEqual([]);
  });

  it('sells rehab to a healthy player; it waits in the inventory', async () => {
    await fund(playerId, 1000);
    const { statusCode, body } = await buy({ item: 'rehab' });
    expect(statusCode).toBe(201);
    expect(body.item).toMatchObject({ item: 'rehab', status: 'unused' });
    expect(await balanceOf(playerId)).toBe(1000 - shop.rehab.price);
  });

  it('sells a second shield while the first waits (only money and stock are checked)', async () => {
    await fund(playerId, 1000);
    expect((await buy({ item: 'injuryShield' })).statusCode).toBe(201);
    const { statusCode, body } = await buy({ item: 'injuryShield' });
    expect(statusCode).toBe(201);
    expect(body.unusedCount).toBe(2);
    expect(await inventoryOf(playerId)).toHaveLength(2);
  });

  it('leaves effects already on the player alone', async () => {
    await fund(playerId, 1000);
    const oldShield: PlayerEffect = {
      effectId: 'old-shield',
      kind: 'injuryShield',
      reduction: 0.5,
      matchesLeft: 2,
      purchasedAt: '2026-11-01T00:00:00.000Z',
      purchaseKey: 'shop#injuryShield#old',
    };
    await repos.runInTransaction(async (tx) => {
      tx.postLedgerEntry({ playerId, kind: 'purchase', amount: -100, idempotencyKey: oldShield.purchaseKey, appendPlayerEffects: [oldShield] });
    });

    expect((await buy({ item: 'staminaTopUp' })).statusCode).toBe(201);
    expect((await repos.roster.players.findById(playerId))?.effects).toEqual([oldShield]);
  });

  describe('refusals (money and stock only)', () => {
    it('refuses when the balance does not cover the price (409) and writes nothing', async () => {
      await fund(playerId, shop.injuryShield.price - 1);
      const { statusCode, body } = await buy({ item: 'injuryShield' });
      expect(statusCode).toBe(409);
      expect(body.code).toBe('INSUFFICIENT_FUNDS');
      expect(await balanceOf(playerId)).toBe(shop.injuryShield.price - 1);
      expect(await inventoryOf(playerId)).toEqual([]);
    });

    it('refuses a player with no money at all (409)', async () => {
      const { statusCode, body } = await buy({ item: 'staminaTopUp' });
      expect(statusCode).toBe(409);
      expect(body.code).toBe('INSUFFICIENT_FUNDS');
      expect(await inventoryOf(playerId)).toEqual([]);
    });

    it('locks the shop while the player is in debt (409)', async () => {
      await fund(playerId, -50);
      const { statusCode, body } = await buy({ item: 'staminaTopUp' });
      expect(statusCode).toBe(409);
      expect(body.code).toBe('IN_DEBT');
      expect(await inventoryOf(playerId)).toEqual([]);
    });

    it('refuses an item that is not for sale (409)', async () => {
      await fund(playerId, 1000);
      const input = toEconomySettingsInput(await repos.user.siteConfig.getEconomySettings());
      input.shop.staminaTopUp.enabled = false;
      await repos.user.siteConfig.saveEconomySettings(input, 'admin');
      const { statusCode, body } = await buy({ item: 'staminaTopUp' });
      expect(statusCode).toBe(409);
      expect(body.code).toBe('ITEM_DISABLED');
      expect(await balanceOf(playerId)).toBe(1000);
      expect(await inventoryOf(playerId)).toEqual([]);
    });
  });

  it('replaying a requestId returns the same item and charges once', async () => {
    await fund(playerId, 1000);
    const first = await buy({ item: 'staminaTopUp', requestId: 'req-1' });
    const second = await buy({ item: 'staminaTopUp', requestId: 'req-1' });
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(200);
    expect(second.body.alreadyApplied).toBe(true);
    expect(second.body.item).toEqual(first.body.item);
    expect(second.body.entry.entryId).toBe(first.body.entry.entryId);
    expect(second.body.unusedCount).toBe(1);
    expect(second.body.balance).toBe(1000 - shop.staminaTopUp.price);
    expect(await balanceOf(playerId)).toBe(1000 - shop.staminaTopUp.price);
    expect(await inventoryOf(playerId)).toHaveLength(1);
  });

  describe('simInterference', () => {
    it('is bought without a target and waits in the inventory', async () => {
      await fund(playerId, 1000);
      const { statusCode, body } = await buy({ item: 'simInterference' });
      expect(statusCode).toBe(201);
      expect(body.item).toMatchObject({ item: 'simInterference', status: 'unused', price: shop.simInterference.price });
      expect(body.entry).toMatchObject({ amount: -shop.simInterference.price, refType: 'shop', refId: 'simInterference' });
      expect(body.item).not.toHaveProperty('appliedTarget');
    });

    it('ignores a target from an older client and leaves the match alone', async () => {
      await fund(playerId, 1000);
      const matchId = await scheduleMatch([playerId, rivalId]);
      const { statusCode, body } = await buy({ item: 'simInterference', target: matchId });
      expect(statusCode).toBe(201);
      expect(body.item).toMatchObject({ item: 'simInterference', status: 'unused' });
      expect((await repos.competition.matches.findById(matchId))?.simBoosts).toBeUndefined();
    });

    it('can be bought twice; each is its own item', async () => {
      await fund(playerId, 1000);
      expect((await buy({ item: 'simInterference' })).statusCode).toBe(201);
      expect((await buy({ item: 'simInterference' })).body.unusedCount).toBe(2);
    });
  });

  describe('attacks (ATK-01)', () => {
    async function enableAttacks(): Promise<void> {
      const input = toEconomySettingsInput(await repos.user.siteConfig.getEconomySettings());
      input.shop.attack.enabled = true;
      input.shop.maskedAttack.enabled = true;
      await repos.user.siteConfig.saveEconomySettings(input, 'admin');
    }

    it.each(['attack', 'maskedAttack'] as const)('%s is charged and waits unused in the inventory with no target', async (item) => {
      await repos.user.siteConfig.updateFeatures({ injuries: true });
      await enableAttacks();
      await fund(playerId, 1000);
      const { statusCode, body } = await buy({ item });
      expect(statusCode).toBe(201);
      expect(body.balance).toBe(1000 - shop[item].price);
      expect(body.entry).toMatchObject({ amount: -shop[item].price, refType: 'shop', refId: item });
      expect(body.item).toMatchObject({ playerId, item, status: 'unused', price: shop[item].price });
      expect(body.item).not.toHaveProperty('appliedTarget');
      expect(await inventoryOf(playerId)).toEqual([body.item]);
    });

    it('is not for sale while disabled, which is the default (409)', async () => {
      await repos.user.siteConfig.updateFeatures({ injuries: true });
      await fund(playerId, 1000);
      const { statusCode, body } = await buy({ item: 'attack' });
      expect(statusCode).toBe(409);
      expect(body.code).toBe('ITEM_DISABLED');
      expect(await balanceOf(playerId)).toBe(1000);
    });

    it('is not for sale while the injuries feature is off, even when enabled (409)', async () => {
      await enableAttacks();
      await fund(playerId, 1000);
      const { statusCode, body } = await buy({ item: 'maskedAttack' });
      expect(statusCode).toBe(409);
      expect(body.code).toBe('ITEM_DISABLED');
      expect(await balanceOf(playerId)).toBe(1000);
      expect(await inventoryOf(playerId)).toEqual([]);
    });
  });

  describe('staff notifications (SHOP-04)', () => {
    const sentNotifications = () => vi.mocked(createNotifications).mock.calls.flatMap(([batch]) => batch);

    it('sends each staff member one shop_purchase notification about the new item', async () => {
      await fund(playerId, 1000);
      const { statusCode, body } = await buy({ item: 'injuryShield' });
      expect(statusCode).toBe(201);
      expect(createNotifications).toHaveBeenCalledTimes(1);
      const sent = sentNotifications();
      expect(sent.map((notification) => notification.userId).sort()).toEqual(['admin-sub', 'mod-sub']);
      const price = shop.injuryShield.price.toLocaleString('en-US');
      for (const notification of sent) {
        expect(notification).toEqual({
          userId: notification.userId,
          type: 'shop_purchase',
          message: `The Rock bought Injury shield for ${DEFAULT_ECONOMY_SETTINGS.currencySymbol}${price}`,
          sourceId: body.item.itemId,
          sourceType: 'economy',
        });
      }
    });

    it('skips the buyer even when the buyer is staff', async () => {
      vi.mocked(listStaffUserIds).mockResolvedValue(['admin-sub', BUYER_SUB, 'mod-sub']);
      await fund(playerId, 1000);
      expect((await buy({ item: 'staminaTopUp' })).statusCode).toBe(201);
      const recipients = sentNotifications().map((notification) => notification.userId);
      expect(recipients.sort()).toEqual(['admin-sub', 'mod-sub']);
      expect(recipients).not.toContain(BUYER_SUB);
    });

    it('still returns the purchase when createNotifications throws', async () => {
      vi.mocked(createNotifications).mockRejectedValue(new Error('notifications down'));
      await fund(playerId, 1000);
      const { statusCode, body } = await buy({ item: 'rehab' });
      expect(statusCode).toBe(201);
      expect(body.balance).toBe(1000 - shop.rehab.price);
      expect(body.item).toMatchObject({ item: 'rehab', status: 'unused' });
      expect(body.unusedCount).toBe(1);
      expect(body.alreadyApplied).toBe(false);
      expect(await inventoryOf(playerId)).toHaveLength(1);
      expect(console.error).toHaveBeenCalled();
    });

    it('still returns the purchase when listing staff throws', async () => {
      vi.mocked(listStaffUserIds).mockRejectedValue(new Error('cognito down'));
      await fund(playerId, 1000);
      const { statusCode, body } = await buy({ item: 'staminaTopUp' });
      expect(statusCode).toBe(201);
      expect(body.item).toMatchObject({ item: 'staminaTopUp', status: 'unused' });
      expect(createNotifications).not.toHaveBeenCalled();
    });

    it('sends nothing when the purchase is refused', async () => {
      await fund(playerId, shop.injuryShield.price - 1);
      expect((await buy({ item: 'injuryShield' })).statusCode).toBe(409);
      expect((await buy({ item: 'goldBelt' })).statusCode).toBe(400);
      expect(listStaffUserIds).not.toHaveBeenCalled();
      expect(createNotifications).not.toHaveBeenCalled();
    });

    it('sends nothing when the purchase transaction fails', async () => {
      await fund(playerId, 1000);
      vi.spyOn(repos, 'runInTransaction').mockRejectedValue(new Error('dynamo down'));
      expect((await buy({ item: 'staminaTopUp' })).statusCode).toBe(500);
      expect(createNotifications).not.toHaveBeenCalled();
    });

    it('sends nothing again when a requestId is replayed', async () => {
      await fund(playerId, 1000);
      expect((await buy({ item: 'staminaTopUp', requestId: 'req-n' })).statusCode).toBe(201);
      expect((await buy({ item: 'staminaTopUp', requestId: 'req-n' })).statusCode).toBe(200);
      expect(createNotifications).toHaveBeenCalledTimes(1);
    });
  });

  it('is 403 while the economy feature is off', async () => {
    await repos.user.siteConfig.updateFeatures({ economy: false });
    expect((await buy({ item: 'staminaTopUp' })).statusCode).toBe(403);
  });

  it('sends GM interference to its own route and rejects unknown items and bad requestIds (400)', async () => {
    expect((await buy({ item: 'gmInterference' })).statusCode).toBe(400);
    expect((await buy({ item: 'goldBelt' })).statusCode).toBe(400);
    expect((await buy({ item: 'staminaTopUp', requestId: '' })).statusCode).toBe(400);
    expect((await buy({ item: 'staminaTopUp', requestId: 'x'.repeat(101) })).statusCode).toBe(400);
  });

  it('refuses a caller with no player profile (404)', async () => {
    expect((await buy({ item: 'staminaTopUp' }, bearer('stranger-sub', 'Wrestler'))).statusCode).toBe(404);
  });
});
