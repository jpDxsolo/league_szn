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

import { createNotifications } from '../../../lib/notifications';
import { listStaffUserIds } from '../../../lib/staffUsers';
import { buildInMemoryRepositories } from '../../../lib/repositories/inMemory';
import {
  resetRepositoriesForTesting,
  setRepositoriesForTesting,
  type Repositories,
} from '../../../lib/repositories';
import { DEFAULT_ECONOMY_SETTINGS } from '../../../lib/policies/economyDefaults';
import { DEFAULT_INJURY_TUNABLES } from '../../../lib/policies/fatigueDefaults';
import { returnDate } from '../../../lib/policies/fatigue';
import { toCurrentInjury } from '../../../lib/repositories/injuries';
import { ConcurrencyError } from '../../../lib/repositories/errors';
import type { InjuryShieldEffect, InventoryItem, SimBoost } from '../../../lib/repositories/types';
import type { PurchasableItem } from '../../../lib/economy/effects';
import { refundSimBoosts } from '../../../lib/economy/refundSimBoosts';
import { refundInventoryItem } from '../../../lib/economy/refundInventoryItem';
import { handler as adminRouter } from '../../admin/handler';
import { bearer, call, makeEvent } from '../../__tests__/visibilityTestHelpers';
import type { ApplyInventoryItemResult } from '../applyInventoryItem';

type Body = Partial<ApplyInventoryItemResult> & { message?: string; code?: string };

let repos: Repositories;
let playerId: string;
let rivalId: string;

const PLAYER_SUB = 'player-sub';
const RIVAL_SUB = 'rival-sub';
const TZ = DEFAULT_INJURY_TUNABLES.timezone;
const { shop } = DEFAULT_ECONOMY_SETTINGS;

const apply = (
  itemId: string,
  body?: Record<string, unknown>,
  auth: Pick<APIGatewayProxyEvent, 'headers'> = bearer(PLAYER_SUB, 'Wrestler'),
) =>
  call<Body>(adminRouter, makeEvent({
    ...auth,
    httpMethod: 'POST',
    resource: '/inventory/{itemId}/apply',
    path: `/inventory/${itemId}/apply`,
    pathParameters: { itemId },
    body: body === undefined ? null : JSON.stringify(body),
  }));

/** Adds an unused item to the player's inventory, as a purchase would. */
async function own(owner: string, item: PurchasableItem, itemId = `${item}-1`): Promise<InventoryItem> {
  const row: InventoryItem = {
    playerId: owner,
    itemId,
    item,
    status: 'unused',
    purchasedAt: '2026-12-01T00:00:00.000Z',
    purchaseKey: `shop#${item}#${owner}#${itemId}`,
    price: shop[item].price,
  };
  await repos.runInTransaction(async (tx) => tx.addInventoryItem(row));
  return row;
}

const itemOf = async (owner: string, itemId: string) => (await repos.inventory.get(owner, itemId))!;
const playerOf = async (id: string) => (await repos.roster.players.findById(id))!;

async function setStamina(id: string, stamina: number): Promise<void> {
  await repos.runInTransaction(async (tx) => tx.updatePlayerCondition(id, { stamina }));
}

const INJURY_STARTED_AT = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

/** An open injury that started last week and returns `weeks` weeks after it started. */
async function injure(id: string, weeks: number): Promise<string> {
  const startedAt = INJURY_STARTED_AT;
  const injury = {
    playerId: id,
    startedAt,
    injuryId: `inj-${id}`,
    source: 'match' as const,
    severity: 'major' as const,
    weeks,
    returnsAt: returnDate(startedAt, weeks, TZ).toISOString(),
    changes: [],
  };
  await repos.runInTransaction(async (tx) => {
    tx.putInjury(injury);
    tx.updatePlayerCondition(id, { currentInjury: toCurrentInjury(injury) });
  });
  return injury.returnsAt;
}

async function scheduleMatch(participants: string[], status = 'scheduled'): Promise<string> {
  const match = await repos.competition.matches.create({
    matchId: `match-${Math.random().toString(36).slice(2)}`,
    createdAt: '2026-11-24T00:00:00.000Z',
    date: '2027-01-01T00:00:00.000Z',
    matchFormat: 'singles',
    participants,
    isChampionship: false,
    status,
  });
  return match.matchId;
}

const balanceOf = async (id: string) => (await repos.roster.players.findById(id))?.balance ?? 0;

beforeEach(async () => {
  repos = buildInMemoryRepositories();
  setRepositoriesForTesting(repos);
  await repos.user.siteConfig.updateFeatures({ economy: true, injuries: true });
  playerId = (await repos.roster.players.create({ name: 'Me', currentWrestler: 'The Rock' })).playerId;
  await repos.roster.players.update(playerId, { userId: PLAYER_SUB });
  rivalId = (await repos.roster.players.create({ name: 'Rival', currentWrestler: 'Mankind' })).playerId;
  await repos.roster.players.update(rivalId, { userId: RIVAL_SUB });
  vi.mocked(createNotifications).mockReset().mockResolvedValue(undefined);
  vi.mocked(listStaffUserIds).mockReset().mockResolvedValue(['admin-sub', 'mod-sub']);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  resetRepositoriesForTesting();
  vi.restoreAllMocks();
});

describe('POST /inventory/{itemId}/apply (SHOP-03)', () => {
  describe('rehab', () => {
    it('moves the return date earlier and stamps the item applied with the outcome', async () => {
      const returnsAt = await injure(playerId, 4);
      await own(playerId, 'rehab');

      const { statusCode, body } = await apply('rehab-1');

      expect(statusCode).toBe(200);
      const expected = returnDate(INJURY_STARTED_AT, 3, TZ).toISOString();
      expect(body.outcome).toEqual({ item: 'rehab', previousReturnsAt: returnsAt, returnsAt: expected, healed: false });
      expect(body.item).toMatchObject({ status: 'applied', outcome: body.outcome });
      expect(body.item?.appliedAt).toEqual(expect.any(String));
      expect(body.item?.appliedTarget).toBeUndefined();
      expect((await playerOf(playerId)).currentInjury).toMatchObject({ returnsAt: expected, weeks: 3 });
      expect(await itemOf(playerId, 'rehab-1')).toMatchObject({ status: 'applied', outcome: body.outcome });
    });

    it('is refused without an active injury and the item stays unused', async () => {
      await own(playerId, 'rehab');
      const { statusCode, body } = await apply('rehab-1');
      expect(statusCode).toBe(409);
      expect(body.code).toBe('NO_ACTIVE_INJURY');
      expect((await itemOf(playerId, 'rehab-1')).status).toBe('unused');
    });
  });

  describe('stamina top-up', () => {
    it('adds stamina and records before and after', async () => {
      await setStamina(playerId, 40);
      await own(playerId, 'staminaTopUp');

      const { statusCode, body } = await apply('staminaTopUp-1');

      expect(statusCode).toBe(200);
      expect(body.outcome).toEqual({ item: 'staminaTopUp', previousStamina: 40, stamina: 40 + shop.staminaTopUp.amount });
      expect((await playerOf(playerId)).stamina).toBe(40 + shop.staminaTopUp.amount);
      expect((await itemOf(playerId, 'staminaTopUp-1')).status).toBe('applied');
    });

    it('caps at the maximum', async () => {
      await setStamina(playerId, 95);
      await own(playerId, 'staminaTopUp');
      const { body } = await apply('staminaTopUp-1');
      expect(body.outcome).toEqual({ item: 'staminaTopUp', previousStamina: 95, stamina: DEFAULT_INJURY_TUNABLES.maxStamina });
    });

    it('is refused at full stamina (STAMINA_FULL) and the item stays unused', async () => {
      await own(playerId, 'staminaTopUp');
      const { statusCode, body } = await apply('staminaTopUp-1');
      expect(statusCode).toBe(409);
      expect(body.code).toBe('STAMINA_FULL');
      expect((await itemOf(playerId, 'staminaTopUp-1')).status).toBe('unused');
      expect((await playerOf(playerId)).stamina).toBeUndefined();
    });
  });

  describe('injury shield', () => {
    it('starts a shield on Player.effects', async () => {
      await own(playerId, 'injuryShield');

      const { statusCode, body } = await apply('injuryShield-1');

      expect(statusCode).toBe(200);
      expect(body.outcome).toEqual({
        item: 'injuryShield',
        matchesLeft: shop.injuryShield.matches,
        reduction: shop.injuryShield.chanceReduction,
      });
      expect((await playerOf(playerId)).effects).toEqual([expect.objectContaining({
        kind: 'injuryShield',
        effectId: 'injuryShield-1',
        matchesLeft: shop.injuryShield.matches,
        reduction: shop.injuryShield.chanceReduction,
      })]);
    });

    it('is refused while another shield is running and the item stays unused', async () => {
      const running: InjuryShieldEffect = {
        kind: 'injuryShield',
        effectId: 'old',
        purchasedAt: '2026-11-01T00:00:00.000Z',
        purchaseKey: 'old-key',
        reduction: 0.5,
        matchesLeft: 2,
      };
      await repos.runInTransaction(async (tx) => tx.updatePlayerCondition(playerId, { addEffect: running }));
      await own(playerId, 'injuryShield');

      const { statusCode, body } = await apply('injuryShield-1');

      expect(statusCode).toBe(409);
      expect(body.code).toBe('SHIELD_ACTIVE');
      expect((await itemOf(playerId, 'injuryShield-1')).status).toBe('unused');
      expect((await playerOf(playerId)).effects).toEqual([running]);
    });
  });

  describe('sim interference', () => {
    it('writes a boost on the target match and records the match', async () => {
      const matchId = await scheduleMatch([playerId, rivalId]);
      await own(playerId, 'simInterference');

      const { statusCode, body } = await apply('simInterference-1', { target: matchId });

      expect(statusCode).toBe(200);
      expect(body.outcome).toEqual({ item: 'simInterference', matchId, ratingBoost: shop.simInterference.ratingBoost });
      expect(body.item).toMatchObject({ status: 'applied', appliedTarget: matchId });
      const match = await repos.competition.matches.findById(matchId);
      expect(match?.simBoosts).toEqual([expect.objectContaining({
        playerId,
        boost: shop.simInterference.ratingBoost,
        itemId: 'simInterference-1',
      })]);
    });

    it('needs a target', async () => {
      await own(playerId, 'simInterference');
      const { statusCode } = await apply('simInterference-1');
      expect(statusCode).toBe(400);
      expect((await itemOf(playerId, 'simInterference-1')).status).toBe('unused');
    });

    it('is refused on a match the player is not in (NOT_IN_MATCH)', async () => {
      const otherId = (await repos.roster.players.create({ name: 'Third', currentWrestler: 'Edge' })).playerId;
      const matchId = await scheduleMatch([rivalId, otherId]);
      await own(playerId, 'simInterference');

      const { statusCode, body } = await apply('simInterference-1', { target: matchId });

      expect(statusCode).toBe(409);
      expect(body.code).toBe('NOT_IN_MATCH');
      expect((await itemOf(playerId, 'simInterference-1')).status).toBe('unused');
    });

    it('is refused on a match that is not scheduled (MATCH_NOT_SCHEDULED)', async () => {
      const matchId = await scheduleMatch([playerId, rivalId], 'completed');
      await own(playerId, 'simInterference');
      const { statusCode, body } = await apply('simInterference-1', { target: matchId });
      expect(statusCode).toBe(409);
      expect(body.code).toBe('MATCH_NOT_SCHEDULED');
      expect((await itemOf(playerId, 'simInterference-1')).status).toBe('unused');
    });

    it('is refused when the player already has a boost on the match (BOOST_ALREADY_BOUGHT)', async () => {
      const matchId = await scheduleMatch([playerId, rivalId]);
      await own(playerId, 'simInterference', 'first');
      await own(playerId, 'simInterference', 'second');
      expect((await apply('first', { target: matchId })).statusCode).toBe(200);

      const { statusCode, body } = await apply('second', { target: matchId });

      expect(statusCode).toBe(409);
      expect(body.code).toBe('BOOST_ALREADY_BOUGHT');
      expect((await itemOf(playerId, 'second')).status).toBe('unused');
    });

    it('returns 404 for an unknown match', async () => {
      await own(playerId, 'simInterference');
      const { statusCode } = await apply('simInterference-1', { target: 'nope' });
      expect(statusCode).toBe(404);
    });
  });

  it('refuses a target on any other item', async () => {
    await setStamina(playerId, 40);
    await own(playerId, 'staminaTopUp');
    const { statusCode } = await apply('staminaTopUp-1', { target: 'm1' });
    expect(statusCode).toBe(400);
  });

  it('a second apply returns 409 and changes nothing', async () => {
    await setStamina(playerId, 40);
    await own(playerId, 'staminaTopUp');
    expect((await apply('staminaTopUp-1')).statusCode).toBe(200);

    const { statusCode, body } = await apply('staminaTopUp-1');

    expect(statusCode).toBe(409);
    expect(body.code).toBe('ITEM_ALREADY_USED');
    expect((await playerOf(playerId)).stamina).toBe(40 + shop.staminaTopUp.amount);
  });

  it("another player's item is not found and stays unused", async () => {
    await setStamina(rivalId, 40);
    await own(rivalId, 'staminaTopUp', 'theirs');

    const { statusCode } = await apply('theirs');

    expect(statusCode).toBe(404);
    expect((await itemOf(rivalId, 'theirs')).status).toBe('unused');
    expect((await playerOf(rivalId)).stamina).toBe(40);
  });

  it('is refused while the economy is off', async () => {
    await repos.user.siteConfig.updateFeatures({ economy: false });
    await own(playerId, 'injuryShield');
    expect((await apply('injuryShield-1')).statusCode).toBe(403);
  });

  it('needs the Wrestler role', async () => {
    await own(playerId, 'injuryShield');
    expect((await apply('injuryShield-1', undefined, bearer(PLAYER_SUB, 'Fantasy'))).statusCode).toBe(403);
  });
});

describe('staff notifications on apply (SHOP-04)', () => {
  const sentNotifications = () => vi.mocked(createNotifications).mock.calls.flatMap(([batch]) => batch);

  it('sends each staff member one shop_item_applied notification, and not the player', async () => {
    vi.mocked(listStaffUserIds).mockResolvedValue(['admin-sub', PLAYER_SUB, 'mod-sub']);
    await setStamina(playerId, 55);
    await own(playerId, 'staminaTopUp');

    const { statusCode } = await apply('staminaTopUp-1');

    expect(statusCode).toBe(200);
    expect(createNotifications).toHaveBeenCalledTimes(1);
    const sent = sentNotifications();
    expect(sent.map((notification) => notification.userId).sort()).toEqual(['admin-sub', 'mod-sub']);
    for (const notification of sent) {
      expect(notification).toEqual({
        userId: notification.userId,
        type: 'shop_item_applied',
        message: `The Rock used Stamina top-up: stamina 55 → ${55 + shop.staminaTopUp.amount}`,
        sourceId: 'staminaTopUp-1',
        sourceType: 'economy',
      });
    }
  });

  it('summarises rehab, shield and sim interference outcomes', async () => {
    await injure(playerId, 4);
    await own(playerId, 'rehab');
    await own(playerId, 'injuryShield');
    const matchId = await scheduleMatch([playerId, rivalId]);
    await own(playerId, 'simInterference');

    expect((await apply('rehab-1')).statusCode).toBe(200);
    expect((await apply('injuryShield-1')).statusCode).toBe(200);
    expect((await apply('simInterference-1', { target: matchId })).statusCode).toBe(200);

    const messages = [...new Set(sentNotifications().map((notification) => notification.message))];
    const back = returnDate(INJURY_STARTED_AT, 3, TZ)
      .toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    expect(messages).toEqual([
      `The Rock used Rehab: back ${back}`,
      `The Rock used Injury shield: shield for ${shop.injuryShield.matches} matches`,
      'The Rock used Sim interference: boost on the singles match on Jan 1',
    ]);
  });

  it('still applies the item and returns 200 when createNotifications throws', async () => {
    vi.mocked(createNotifications).mockRejectedValue(new Error('notifications down'));
    await own(playerId, 'injuryShield');

    const { statusCode, body } = await apply('injuryShield-1');

    expect(statusCode).toBe(200);
    expect(body.item).toMatchObject({ status: 'applied' });
    expect((await itemOf(playerId, 'injuryShield-1')).status).toBe('applied');
    expect(console.error).toHaveBeenCalled();
  });

  it('still applies the item when listing staff throws', async () => {
    vi.mocked(listStaffUserIds).mockRejectedValue(new Error('cognito down'));
    await own(playerId, 'injuryShield');

    const { statusCode } = await apply('injuryShield-1');

    expect(statusCode).toBe(200);
    expect((await itemOf(playerId, 'injuryShield-1')).status).toBe('applied');
    expect(createNotifications).not.toHaveBeenCalled();
  });

  it('sends nothing for a refused apply, a 404 or a conflict', async () => {
    await own(playerId, 'staminaTopUp');
    expect((await apply('staminaTopUp-1')).statusCode).toBe(409);
    expect((await apply('nope')).statusCode).toBe(404);

    await setStamina(playerId, 40);
    vi.spyOn(repos, 'runInTransaction').mockRejectedValue(new ConcurrencyError('Player', playerId));
    expect((await apply('staminaTopUp-1')).statusCode).toBe(409);

    expect(listStaffUserIds).not.toHaveBeenCalled();
    expect(createNotifications).not.toHaveBeenCalled();
  });
});

describe('refunds (SHOP-03)', () => {
  it('a refunded sim boost puts its item back to unused, with no money, and only once', async () => {
    const matchId = await scheduleMatch([playerId, rivalId]);
    await own(playerId, 'simInterference');
    expect((await apply('simInterference-1', { target: matchId })).statusCode).toBe(200);
    const balance = await balanceOf(playerId);

    const match = (await repos.competition.matches.findById(matchId))!;
    expect(await refundSimBoosts(match, 'manualResult')).toBe(1);

    const item = await itemOf(playerId, 'simInterference-1');
    expect(item.status).toBe('unused');
    expect(item.appliedAt).toBeUndefined();
    expect(item.appliedTarget).toBeUndefined();
    expect(item.outcome).toBeUndefined();
    expect(await balanceOf(playerId)).toBe(balance);

    // Running the refund again returns nothing more.
    expect(await refundSimBoosts(match, 'manualResult')).toBe(0);

    // The player can use it again on another match.
    const nextMatch = await scheduleMatch([playerId, rivalId]);
    expect((await apply('simInterference-1', { target: nextMatch })).statusCode).toBe(200);
  });

  it('an older boost without an item is still refunded as money', async () => {
    const purchaseKey = `shop#simInterference#m-old#${playerId}`;
    await repos.runInTransaction(async (tx) => {
      tx.postLedgerEntry({ playerId, kind: 'gmAdjust', amount: 1000, idempotencyKey: 'seed-funds' });
    });
    await repos.runInTransaction(async (tx) => {
      tx.postLedgerEntry({ playerId, kind: 'purchase', amount: -250, idempotencyKey: purchaseKey });
    });
    const boost: SimBoost = { playerId, boost: 5, purchasedAt: '2026-12-01T00:00:00.000Z', purchaseKey };

    expect(await refundSimBoosts({ matchId: 'm-old', simBoosts: [boost] }, 'matchDeleted')).toBe(1);
    expect(await balanceOf(playerId)).toBe(1000);
  });

  it('an admin refund pays the price back and marks the item refunded, once', async () => {
    await own(playerId, 'injuryShield');

    const result = await refundInventoryItem(playerId, 'injuryShield-1', { actorUserId: 'admin-sub' });

    expect(result.kind).toBe('refunded');
    expect(await itemOf(playerId, 'injuryShield-1')).toMatchObject({ status: 'refunded', refundedAt: expect.any(String) });
    expect(await balanceOf(playerId)).toBe(shop.injuryShield.price);
    expect((await refundInventoryItem(playerId, 'injuryShield-1')).kind).toBe('alreadyRefunded');
    expect(await balanceOf(playerId)).toBe(shop.injuryShield.price);

    // A refunded item can't be used.
    const { statusCode, body } = await apply('injuryShield-1');
    expect(statusCode).toBe(409);
    expect(body.code).toBe('ITEM_ALREADY_USED');
  });

  it('an admin refund of a missing item is notFound', async () => {
    expect((await refundInventoryItem(playerId, 'nope')).kind).toBe('notFound');
  });
});
