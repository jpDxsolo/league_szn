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
const { mockCreateNotification, mockCreateNotifications, mockListStaffUserIds } = vi.hoisted(() => ({
  mockCreateNotification: vi.fn(),
  mockCreateNotifications: vi.fn(),
  mockListStaffUserIds: vi.fn(),
}));
vi.mock('../../../lib/notifications', () => ({
  createNotification: mockCreateNotification,
  createNotifications: mockCreateNotifications,
}));
vi.mock('../../../lib/staffUsers', () => ({ listStaffUserIds: mockListStaffUserIds }));

import { buildInMemoryRepositories } from '../../../lib/repositories/inMemory';
import {
  resetRepositoriesForTesting,
  setRepositoriesForTesting,
  type Contract,
  type Repositories,
} from '../../../lib/repositories';
import { DEFAULT_ECONOMY_SETTINGS, toEconomySettingsInput } from '../../../lib/policies/economyDefaults';
import { handler as contractsRouter } from '../handler';
import { handler as expireOffers } from '../expireOffers';
import { bearer, call, makeEvent } from '../../__tests__/visibilityTestHelpers';

const GM = bearer('gm-sub', 'Moderator');
const PLAYER = bearer('player-sub', 'Wrestler');
const OTHER = bearer('other-sub', 'Wrestler');
const UNVERIFIED = { headers: { Authorization: 'Bearer invalid' } };

let repos: Repositories;
let playerId: string;

type Body = Record<string, unknown> & { message?: string };

function request(
  method: string,
  resource: string,
  path: string,
  auth: Pick<APIGatewayProxyEvent, 'headers'> | null,
  options: { body?: Record<string, unknown>; pathParameters?: Record<string, string>; query?: Record<string, string> } = {},
) {
  return call<Body>(contractsRouter, makeEvent({
    ...(auth ?? {}),
    httpMethod: method,
    resource,
    path,
    pathParameters: options.pathParameters ?? null,
    queryStringParameters: options.query ?? null,
    body: options.body ? JSON.stringify(options.body) : null,
  }));
}

const offer = (body: Record<string, unknown>, auth: Pick<APIGatewayProxyEvent, 'headers'> | null = GM) =>
  request('POST', '/contracts', '/contracts', auth, { body });

const act = (
  action: 'accept' | 'decline' | 'withdraw' | 'release',
  contractId: string,
  auth: Pick<APIGatewayProxyEvent, 'headers'> | null,
  body?: Record<string, unknown>,
) => request('POST', `/contracts/{contractId}/${action}`, `/contracts/${contractId}/${action}`, auth, {
  pathParameters: { contractId },
  body,
});

async function makeOffer(body: Record<string, unknown> = {}): Promise<Contract> {
  const { statusCode, body: created } = await offer({ playerId, type: 'matches', matchesTotal: 5, ...body });
  expect(statusCode).toBe(201);
  return created as unknown as Contract;
}

beforeEach(async () => {
  repos = buildInMemoryRepositories();
  setRepositoriesForTesting(repos);
  const player = await repos.roster.players.create({ name: 'Rock', currentWrestler: 'The Rock' });
  playerId = player.playerId;
  await repos.roster.players.update(playerId, { userId: 'player-sub' });
  mockCreateNotification.mockReset().mockResolvedValue(undefined);
  mockCreateNotifications.mockReset().mockResolvedValue(undefined);
  mockListStaffUserIds.mockReset().mockResolvedValue(['gm-sub', 'admin-sub']);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  resetRepositoriesForTesting();
  vi.restoreAllMocks();
});

describe('POST /contracts', () => {
  it('fills pay from the economy defaults and notifies the player', async () => {
    const contract = await makeOffer({ type: 'tryout', matchesTotal: undefined });
    const defaults = DEFAULT_ECONOMY_SETTINGS.contractDefaults.tryout;
    expect(contract).toMatchObject({
      playerId,
      type: 'tryout',
      status: 'offered',
      matchesTotal: defaults.matches,
      perMatchPay: defaults.perMatchPay,
      weeklySalary: 0,
      winBonus: defaults.winBonus,
      offeredBy: 'gm-sub',
    });
    expect(mockCreateNotification).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'player-sub',
      type: 'contract_offer',
      sourceType: 'contract',
      sourceId: contract.contractId,
    }));
  });

  it('keeps GM overrides', async () => {
    const contract = await makeOffer({ perMatchPay: 400, winBonus: 0 });
    expect(contract.perMatchPay).toBe(400);
    expect(contract.winBonus).toBe(0);
  });

  it('ties a season contract to the active season by default', async () => {
    const season = await repos.season.seasons.create({ name: 'S1', startDate: '2026-01-01' });
    const contract = await makeOffer({ type: 'season', matchesTotal: undefined });
    expect(contract.seasonId).toBe(season.seasonId);
  });

  it('rejects an invalid offer with the policy errors', async () => {
    const { statusCode, body } = await offer({ playerId, type: 'season' });
    expect(statusCode).toBe(400);
    expect(body.errors).toEqual([expect.objectContaining({ code: 'seasonRequired' })]);
  });

  it('refuses a deactivated player', async () => {
    await repos.roster.players.updateDiscipline(playerId, {
      strikes: [],
      deactivations: [],
      deactivatedAt: '2026-11-01T00:00:00.000Z',
    }, 0);
    const { statusCode, body } = await offer({ playerId, type: 'matches', matchesTotal: 3 });
    expect(statusCode).toBe(409);
    expect(body.code).toBe('PLAYER_DEACTIVATED');
  });

  it('is for GMs only', async () => {
    expect((await offer({ playerId, type: 'matches', matchesTotal: 3 }, PLAYER)).statusCode).toBe(403);
    expect((await offer({ playerId, type: 'matches', matchesTotal: 3 }, UNVERIFIED)).statusCode).toBe(401);
    expect((await offer({ playerId, type: 'matches', matchesTotal: 3 }, bearer('admin-sub', 'Admin'))).statusCode).toBe(201);
  });
});

describe('accept and decline', () => {
  it('accepting activates the contract, links it and withdraws the other offers', async () => {
    const first = await makeOffer();
    const second = await makeOffer({ type: 'tryout', matchesTotal: 2 });

    const { statusCode, body } = await act('accept', first.contractId, PLAYER);
    expect(statusCode).toBe(200);
    expect(body.withdrawnOfferIds).toEqual([second.contractId]);
    expect((await repos.contracts.findById(first.contractId))?.status).toBe('active');
    expect((await repos.roster.players.findById(playerId))?.activeContractId).toBe(first.contractId);
    expect(await repos.contracts.findById(second.contractId)).toMatchObject({
      status: 'withdrawn',
      endReason: 'otherOfferAccepted',
    });
    expect(mockCreateNotifications).toHaveBeenCalledWith([
      expect.objectContaining({ userId: 'gm-sub', type: 'contract_offer_accepted' }),
      expect.objectContaining({ userId: 'admin-sub', type: 'contract_offer_accepted' }),
    ]);
  });

  it('names the wrestler with their nickname in the staff notice (NICK-04)', async () => {
    await repos.roster.players.update(playerId, { nickname: 'The Great One' });
    const first = await makeOffer();

    expect((await act('accept', first.contractId, PLAYER)).statusCode).toBe(200);
    expect(mockCreateNotifications).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ message: '"The Great One" The Rock accepted a match contract offer.' }),
    ]));
  });

  it('names a player with no wrestler yet by their own name in the staff notice (NICK-04)', async () => {
    await repos.roster.players.update(playerId, { currentWrestler: 'Needs Wrestler', nickname: 'Unused' });
    const first = await makeOffer();

    expect((await act('decline', first.contractId, PLAYER)).statusCode).toBe(200);
    expect(mockCreateNotifications).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ message: 'Rock declined a match contract offer.' }),
    ]));
  });

  it('answers 409 to a second accept while a contract is active', async () => {
    const first = await makeOffer();
    expect((await act('accept', first.contractId, PLAYER)).statusCode).toBe(200);
    const later = await makeOffer();
    const { statusCode, body } = await act('accept', later.contractId, PLAYER);
    expect(statusCode).toBe(409);
    expect(body.message).toBe('You already have an active contract');
    expect((await repos.contracts.findById(later.contractId))?.status).toBe('offered');
  });

  it('rolls back when the player row already holds a contract (the transaction guard)', async () => {
    const first = await makeOffer();
    expect((await act('accept', first.contractId, PLAYER)).statusCode).toBe(200);
    const later = await makeOffer();
    // Simulate the race: the handler's first read sees a player with no contract.
    const findById = repos.roster.players.findById.bind(repos.roster.players);
    let calls = 0;
    vi.spyOn(repos.roster.players, 'findById').mockImplementation(async (id: string) => {
      const player = await findById(id);
      calls++;
      return calls === 1 && player ? { ...player, activeContractId: undefined } : player;
    });
    const { statusCode, body } = await act('accept', later.contractId, PLAYER);
    expect(statusCode).toBe(409);
    expect(body.message).toBe('You already have an active contract');
    expect((await repos.contracts.findById(later.contractId))?.status).toBe('offered');
    expect((await repos.roster.players.findById(playerId))?.activeContractId).toBe(first.contractId);
  });

  it('will not accept an expired offer, and marks it expired', async () => {
    const contract = await makeOffer();
    const store = (repos.contracts as unknown as { store: Map<string, Contract> }).store;
    store.set(contract.contractId, { ...store.get(contract.contractId)!, offerExpiresAt: '2020-01-01T00:00:00.000Z' });

    const { statusCode, body } = await act('accept', contract.contractId, PLAYER);
    expect(statusCode).toBe(409);
    expect(body.message).toBe('This offer has expired');
    expect((await repos.contracts.findById(contract.contractId))?.status).toBe('expired');
    expect((await repos.roster.players.findById(playerId))?.activeContractId).toBeUndefined();
  });

  it('only the player the offer was made to can answer it', async () => {
    const contract = await makeOffer();
    expect((await act('accept', contract.contractId, OTHER)).statusCode).toBe(403);
    expect((await act('accept', contract.contractId, GM)).statusCode).toBe(403);
    expect((await act('decline', contract.contractId, OTHER)).statusCode).toBe(403);
    expect((await act('accept', contract.contractId, UNVERIFIED)).statusCode).toBe(401);
  });

  it('refuses to accept or decline an offer waiting on the GM (CTR-01)', async () => {
    const contract = await makeOffer();
    const store = (repos.contracts as unknown as { store: Map<string, Contract> }).store;
    store.set(contract.contractId, { ...store.get(contract.contractId)!, awaiting: 'gm', round: 1 });

    for (const action of ['accept', 'decline'] as const) {
      const { statusCode, body } = await act(action, contract.contractId, PLAYER);
      expect(statusCode).toBe(409);
      expect(body.code).toBe('AWAITING_GM');
    }
    expect((await repos.contracts.findById(contract.contractId))?.status).toBe('offered');
    expect((await repos.roster.players.findById(playerId))?.activeContractId).toBeUndefined();
    expect(mockCreateNotifications).not.toHaveBeenCalled();
  });

  it('still lets the player answer an offer that is waiting on them (CTR-01)', async () => {
    const contract = await makeOffer();
    const store = (repos.contracts as unknown as { store: Map<string, Contract> }).store;
    store.set(contract.contractId, { ...store.get(contract.contractId)!, awaiting: 'player', round: 2 });
    expect((await act('accept', contract.contractId, PLAYER)).statusCode).toBe(200);
  });

  it('declining closes the offer and tells the GMs', async () => {
    const contract = await makeOffer();
    const { statusCode, body } = await act('decline', contract.contractId, PLAYER);
    expect(statusCode).toBe(200);
    expect(body).toMatchObject({ status: 'declined', endReason: 'offerDeclined' });
    expect(mockCreateNotifications).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ type: 'contract_offer_declined' }),
    ]));
    expect((await act('accept', contract.contractId, PLAYER)).statusCode).toBe(409);
  });
});

describe('withdraw and release', () => {
  it('a GM withdraws an open offer only', async () => {
    const contract = await makeOffer();
    expect((await act('withdraw', contract.contractId, PLAYER)).statusCode).toBe(403);
    const { statusCode, body } = await act('withdraw', contract.contractId, GM);
    expect(statusCode).toBe(200);
    expect(body).toMatchObject({ status: 'withdrawn', endReason: 'offerWithdrawn' });
    expect((await act('withdraw', contract.contractId, GM)).statusCode).toBe(409);
  });

  it('releasing ends an active contract now and frees the player', async () => {
    const contract = await makeOffer();
    await act('accept', contract.contractId, PLAYER);

    expect((await act('release', contract.contractId, GM, {})).statusCode).toBe(400);
    expect((await act('release', contract.contractId, PLAYER, { note: 'x' })).statusCode).toBe(403);

    const { statusCode, body } = await act('release', contract.contractId, GM, { note: 'Left the league' });
    expect(statusCode).toBe(200);
    expect(body).toMatchObject({ status: 'released', endReason: 'released', note: 'Left the league' });
    expect((await repos.roster.players.findById(playerId))?.activeContractId).toBeUndefined();
    expect(mockCreateNotification).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'player-sub',
      type: 'contract_released',
    }));
    expect((await act('release', contract.contractId, GM, { note: 'again' })).statusCode).toBe(409);
  });

  it('an open offer cannot be released', async () => {
    const contract = await makeOffer();
    expect((await act('release', contract.contractId, GM, { note: 'n' })).statusCode).toBe(409);
  });
});

describe('reads', () => {
  it('the public contract view hides money', async () => {
    const contract = await makeOffer({ perMatchPay: 999, weeklySalary: 50, winBonus: 77, note: 'secret' });
    await act('accept', contract.contractId, PLAYER);

    const { statusCode, body } = await request(
      'GET', '/players/{playerId}/contract', `/players/${playerId}/contract`, null,
      { pathParameters: { playerId } },
    );
    expect(statusCode).toBe(200);
    expect(body.freeAgent).toBe(false);
    expect(body.contract).toMatchObject({ type: 'matches', status: 'active', matchesTotal: 5, matchesPlayed: 0 });
    const shown = body.contract as Record<string, unknown>;
    for (const field of ['perMatchPay', 'weeklySalary', 'winBonus', 'note', 'offeredBy']) {
      expect(shown).not.toHaveProperty(field);
    }
  });

  it('a player without a contract shows as a free agent and in the pool', async () => {
    const other = await repos.roster.players.create({ name: 'Mick', currentWrestler: 'Mankind' });
    await repos.roster.players.create({ name: 'Hidden', currentWrestler: 'Needs Wrestler' });
    const contract = await makeOffer();
    await act('accept', contract.contractId, PLAYER);

    const badge = await request(
      'GET', '/players/{playerId}/contract', `/players/${other.playerId}/contract`, null,
      { pathParameters: { playerId: other.playerId } },
    );
    expect(badge.body).toMatchObject({ freeAgent: true, contract: null });

    const pool = await call<Array<{ playerId: string; balance?: number }>>(contractsRouter, makeEvent({
      httpMethod: 'GET', resource: '/free-agents', path: '/free-agents',
    }));
    expect(pool.statusCode).toBe(200);
    expect(pool.body.map((player) => player.playerId)).toEqual([other.playerId]);
  });

  it('GET /players/me/contracts returns the money, offers and history', async () => {
    const accepted = await makeOffer({ perMatchPay: 321 });
    const open = await makeOffer();
    await act('accept', accepted.contractId, PLAYER);
    const fresh = await makeOffer({ type: 'tryout', matchesTotal: 1 });

    const { statusCode, body } = await request('GET', '/players/me/contracts', '/players/me/contracts', PLAYER);
    expect(statusCode).toBe(200);
    expect(body.playerId).toBe(playerId);
    expect(body.balance).toBe(0);
    expect(body.activeContract).toMatchObject({ contractId: accepted.contractId, perMatchPay: 321 });
    expect((body.offers as Contract[]).map((contract) => contract.contractId)).toEqual([fresh.contractId]);
    expect((body.pastContracts as Contract[]).map((contract) => contract.contractId)).toEqual([open.contractId]);
  });

  it('GET /players/me/contracts returns maxCounterRounds from the economy settings (CTR-04)', async () => {
    await repos.user.siteConfig.saveEconomySettings(
      { ...toEconomySettingsInput(DEFAULT_ECONOMY_SETTINGS), maxCounterRounds: 5 },
      'admin-sub',
    );
    const saved = await request('GET', '/players/me/contracts', '/players/me/contracts', PLAYER);
    expect(saved.statusCode).toBe(200);
    expect(saved.body.maxCounterRounds).toBe(5);

    // A stored row saved before CTR-01 has no maxCounterRounds; the default fills it.
    const versions = (repos.user.siteConfig as unknown as { economyVersions: Array<Record<string, unknown>> }).economyVersions;
    delete versions[0].maxCounterRounds;
    const fallback = await request('GET', '/players/me/contracts', '/players/me/contracts', PLAYER);
    expect(fallback.body.maxCounterRounds).toBe(DEFAULT_ECONOMY_SETTINGS.maxCounterRounds);
  });

  it('GET /contracts is for GMs and filters by status and player', async () => {
    const contract = await makeOffer();
    await makeOffer();
    await act('accept', contract.contractId, PLAYER);

    expect((await request('GET', '/contracts', '/contracts', PLAYER)).statusCode).toBe(403);
    const active = await call<Contract[]>(contractsRouter, makeEvent({
      ...GM, httpMethod: 'GET', resource: '/contracts', path: '/contracts',
      queryStringParameters: { status: 'active', playerId },
    }));
    expect(active.statusCode).toBe(200);
    expect(active.body.map((row) => row.contractId)).toEqual([contract.contractId]);
    expect((await request('GET', '/contracts', '/contracts', GM, { query: { status: 'bogus' } })).statusCode).toBe(400);
  });

  it('reads offers from before counter offers as a first offer waiting on the player (CTR-01)', async () => {
    const oldOffer = await makeOffer();
    const accepted = await makeOffer();
    await act('accept', accepted.contractId, PLAYER);
    const store = (repos.contracts as unknown as { store: Map<string, Contract> }).store;
    // makeOffer already writes rows without the CTR-01 fields; make sure of it.
    for (const id of [oldOffer.contractId, accepted.contractId]) {
      const row = store.get(id)!;
      expect(row).not.toHaveProperty('awaiting');
      expect(row).not.toHaveProperty('round');
    }

    const mine = await request('GET', '/players/me/contracts', '/players/me/contracts', PLAYER);
    expect(mine.body.activeContract).toMatchObject({ contractId: accepted.contractId, round: 0 });
    expect(mine.body.activeContract).not.toHaveProperty('awaiting');
    expect(mine.body.pastContracts).toEqual([
      expect.objectContaining({ contractId: oldOffer.contractId, status: 'withdrawn', round: 0 }),
    ]);

    const listed = await call<Contract[]>(contractsRouter, makeEvent({
      ...GM, httpMethod: 'GET', resource: '/contracts', path: '/contracts',
    }));
    expect(listed.body.every((row) => row.round === 0 && row.parentContractId === undefined)).toBe(true);
  });

  it('GET /players/me/contracts and GET /contracts return awaiting, round and parentContractId (CTR-01)', async () => {
    const first = await makeOffer();
    const counter = await makeOffer();
    const store = (repos.contracts as unknown as { store: Map<string, Contract> }).store;
    store.set(first.contractId, { ...store.get(first.contractId)!, status: 'countered', endReason: 'countered', counteredBy: 'player-sub' });
    store.set(counter.contractId, {
      ...store.get(counter.contractId)!,
      awaiting: 'gm',
      round: 1,
      parentContractId: first.contractId,
      negotiationId: first.contractId,
    });

    const mine = await request('GET', '/players/me/contracts', '/players/me/contracts', PLAYER);
    expect(mine.body.offers).toEqual([expect.objectContaining({
      contractId: counter.contractId,
      awaiting: 'gm',
      round: 1,
      parentContractId: first.contractId,
    })]);
    expect(mine.body.pastContracts).toEqual([expect.objectContaining({ contractId: first.contractId, status: 'countered' })]);

    const waitingOnGm = await call<Contract[]>(contractsRouter, makeEvent({
      ...GM, httpMethod: 'GET', resource: '/contracts', path: '/contracts',
      queryStringParameters: { awaiting: 'gm' },
    }));
    expect(waitingOnGm.statusCode).toBe(200);
    expect(waitingOnGm.body.map((row) => row.contractId)).toEqual([counter.contractId]);
    expect(waitingOnGm.body[0]).toMatchObject({ awaiting: 'gm', round: 1, parentContractId: first.contractId });
  });

  it('GET /contracts?awaiting=player keeps old offers and drops ones waiting on the GM (CTR-01)', async () => {
    const oldOffer = await makeOffer();
    const counter = await makeOffer();
    const store = (repos.contracts as unknown as { store: Map<string, Contract> }).store;
    store.set(counter.contractId, { ...store.get(counter.contractId)!, awaiting: 'gm', round: 1 });

    const waitingOnPlayer = await call<Contract[]>(contractsRouter, makeEvent({
      ...GM, httpMethod: 'GET', resource: '/contracts', path: '/contracts',
      queryStringParameters: { awaiting: 'player', playerId },
    }));
    expect(waitingOnPlayer.body.map((row) => row.contractId)).toEqual([oldOffer.contractId]);
    expect(waitingOnPlayer.body[0].awaiting).toBe('player');
    expect((await request('GET', '/contracts', '/contracts', GM, { query: { awaiting: 'nobody' } })).statusCode).toBe(400);
  });
});

describe('POST /contracts/{contractId}/counter (CTR-02)', () => {
  const counter = (contractId: string, body: Record<string, unknown>, auth: Pick<APIGatewayProxyEvent, 'headers'> | null = PLAYER) =>
    request('POST', '/contracts/{contractId}/counter', `/contracts/${contractId}/counter`, auth, {
      pathParameters: { contractId },
      body,
    });

  const contractStore = () => (repos.contracts as unknown as { store: Map<string, Contract> }).store;

  /** Every row the counter could have touched, to show a refusal wrote nothing. */
  const snapshot = async () => (await repos.contracts.listByPlayer(playerId))
    .map((row) => ({ ...row }))
    .sort((a, b) => a.contractId.localeCompare(b.contractId));

  async function expectRefusedWithoutWrites(
    contractId: string,
    body: Record<string, unknown>,
    statusCode: number,
    code?: string,
  ) {
    const before = await snapshot();
    mockCreateNotifications.mockClear();
    const result = await counter(contractId, body);
    expect(result.statusCode).toBe(statusCode);
    if (code) expect(result.body.code).toBe(code);
    expect(await snapshot()).toEqual(before);
    expect(mockCreateNotifications).not.toHaveBeenCalled();
    return result;
  }

  it('moves the offer to countered and creates the counter waiting on the GM', async () => {
    const offer = await makeOffer({ perMatchPay: 300, winBonus: 50 });
    mockCreateNotifications.mockClear();

    const { statusCode, body } = await counter(offer.contractId, { perMatchPay: 450, matchesTotal: 8, note: 'Main event money' });
    expect(statusCode).toBe(201);
    const created = body as unknown as Contract;
    expect(created).toMatchObject({
      playerId,
      type: 'matches',
      status: 'offered',
      awaiting: 'gm',
      parentContractId: offer.contractId,
      negotiationId: offer.contractId,
      round: 1,
      perMatchPay: 450,
      matchesTotal: 8,
      offeredBy: 'gm-sub',
      note: 'Main event money',
    });
    expect(created.contractId).not.toBe(offer.contractId);
    expect(Date.parse(created.offerExpiresAt)).toBeGreaterThan(Date.now());
    expect(await repos.contracts.findById(created.contractId)).toMatchObject({ status: 'offered', awaiting: 'gm' });

    expect(await repos.contracts.findById(offer.contractId)).toMatchObject({
      status: 'countered',
      endReason: 'countered',
      counteredBy: 'player-sub',
    });

    expect(mockCreateNotifications).toHaveBeenCalledWith([
      expect.objectContaining({
        userId: 'gm-sub',
        type: 'contract_offer_countered',
        sourceId: created.contractId,
        message: 'The Rock countered a match contract offer: per-match pay 300 → 450, matches 5 → 8.',
      }),
      expect.objectContaining({ userId: 'admin-sub', type: 'contract_offer_countered' }),
    ]);
  });

  it('copies every term the body leaves out from the offer', async () => {
    const offer = await makeOffer({ perMatchPay: 300, weeklySalary: 100, winBonus: 50, matchesTotal: 6 });
    const { statusCode, body } = await counter(offer.contractId, { winBonus: 75 });
    expect(statusCode).toBe(201);
    expect(body).toMatchObject({ perMatchPay: 300, weeklySalary: 100, winBonus: 75, matchesTotal: 6, type: 'matches' });
    expect(body.note).toBeUndefined();
  });

  it('carries the negotiation id and the round on from an earlier counter', async () => {
    const offer = await makeOffer();
    contractStore().set(offer.contractId, {
      ...contractStore().get(offer.contractId)!,
      awaiting: 'player',
      round: 2,
      negotiationId: 'first-offer',
      parentContractId: 'gm-reply',
    });
    const { statusCode, body } = await counter(offer.contractId, { perMatchPay: 999 });
    expect(statusCode).toBe(201);
    expect(body).toMatchObject({ round: 3, negotiationId: 'first-offer', parentContractId: offer.contractId });
  });

  it('refuses an offer waiting on the GM with NOT_AWAITING_YOU and writes nothing', async () => {
    const offer = await makeOffer();
    contractStore().set(offer.contractId, { ...contractStore().get(offer.contractId)!, awaiting: 'gm', round: 1 });
    await expectRefusedWithoutWrites(offer.contractId, { perMatchPay: 999 }, 409, 'NOT_AWAITING_YOU');
  });

  it('refuses at the round limit with ROUND_LIMIT and writes nothing', async () => {
    const offer = await makeOffer();
    const { maxCounterRounds } = await repos.user.siteConfig.getEconomySettings();
    contractStore().set(offer.contractId, {
      ...contractStore().get(offer.contractId)!,
      awaiting: 'player',
      round: maxCounterRounds,
    });
    await expectRefusedWithoutWrites(offer.contractId, { perMatchPay: 999 }, 409, 'ROUND_LIMIT');
  });

  it('refuses every counter when the league allows no counter rounds', async () => {
    const offer = await makeOffer();
    const settings = await repos.user.siteConfig.getEconomySettings();
    vi.spyOn(repos.user.siteConfig, 'getEconomySettings').mockResolvedValue({ ...settings, maxCounterRounds: 0 });
    await expectRefusedWithoutWrites(offer.contractId, { perMatchPay: 999 }, 409, 'ROUND_LIMIT');
  });

  it('refuses a counter that changes no term with NO_CHANGE and writes nothing', async () => {
    const offer = await makeOffer({ perMatchPay: 300 });
    await expectRefusedWithoutWrites(offer.contractId, {}, 409, 'NO_CHANGE');
    await expectRefusedWithoutWrites(offer.contractId, { perMatchPay: 300, note: 'Same again' }, 409, 'NO_CHANGE');
  });

  it('refuses an expired offer with EXPIRED and writes no counter', async () => {
    const offer = await makeOffer();
    contractStore().set(offer.contractId, { ...contractStore().get(offer.contractId)!, offerExpiresAt: '2020-01-01T00:00:00.000Z' });
    mockCreateNotifications.mockClear();

    const { statusCode, body } = await counter(offer.contractId, { perMatchPay: 999 });
    expect(statusCode).toBe(409);
    expect(body.code).toBe('EXPIRED');
    // The lazy expiry check still closes the offer, as it does for accept and decline.
    const rows = await repos.contracts.listByPlayer(playerId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'expired', endReason: 'offerExpired' });
    expect(mockCreateNotifications).not.toHaveBeenCalled();
  });

  it('refuses invalid terms with the policy errors and writes nothing', async () => {
    const offer = await makeOffer();
    const { body } = await expectRefusedWithoutWrites(offer.contractId, { perMatchPay: -5 }, 400);
    expect(body.errors).toEqual([expect.objectContaining({ code: 'invalidAmount', field: 'perMatchPay' })]);
    await expectRefusedWithoutWrites(offer.contractId, { perMatchPay: 'lots' }, 400);
    await expectRefusedWithoutWrites(offer.contractId, { matchesTotal: 0 }, 400);
  });

  it('refuses a match count on a season contract', async () => {
    await repos.season.seasons.create({ name: 'S1', startDate: '2026-01-01' });
    const offer = await makeOffer({ type: 'season', matchesTotal: undefined });
    const { body } = await expectRefusedWithoutWrites(offer.contractId, { matchesTotal: 10 }, 400);
    expect(body.errors).toEqual([expect.objectContaining({ code: 'matchesTotalNotAllowed' })]);
  });

  it('refuses a closed offer and anyone but the player, writing nothing', async () => {
    const offer = await makeOffer();
    expect((await counter(offer.contractId, { perMatchPay: 999 }, OTHER)).statusCode).toBe(403);
    expect((await counter(offer.contractId, { perMatchPay: 999 }, GM)).statusCode).toBe(403);
    expect((await counter(offer.contractId, { perMatchPay: 999 }, UNVERIFIED)).statusCode).toBe(401);
    expect((await counter('missing', { perMatchPay: 999 })).statusCode).toBe(404);

    expect((await act('decline', offer.contractId, PLAYER)).statusCode).toBe(200);
    await expectRefusedWithoutWrites(offer.contractId, { perMatchPay: 999 }, 409);
  });

  it('fails cleanly when the offer is accepted at the same moment', async () => {
    const offer = await makeOffer();
    expect((await act('accept', offer.contractId, PLAYER)).statusCode).toBe(200);
    // Simulate the race: the counter's first read still sees the offer open.
    const findById = repos.contracts.findById.bind(repos.contracts);
    let calls = 0;
    vi.spyOn(repos.contracts, 'findById').mockImplementation(async (id: string) => {
      const row = await findById(id);
      calls++;
      return calls === 1 && row ? { ...row, status: 'offered', startedAt: undefined } : row;
    });

    const { body } = await expectRefusedWithoutWrites(offer.contractId, { perMatchPay: 999 }, 409);
    expect(body.message).toBe('This offer is no longer open');
    expect(await findById(offer.contractId)).toMatchObject({ status: 'active' });
    expect(await repos.contracts.listByPlayer(playerId)).toHaveLength(1);
  });
});

describe('GM side of a negotiation (CTR-03)', () => {
  const gmAct = (
    action: 'accept-counter' | 'counter-back',
    contractId: string,
    auth: Pick<APIGatewayProxyEvent, 'headers'> | null = GM,
    body?: Record<string, unknown>,
  ) => request('POST', `/contracts/{contractId}/${action}`, `/contracts/${contractId}/${action}`, auth, {
    pathParameters: { contractId },
    body,
  });

  /** A first offer the player has countered: returns the counter, waiting on the GM. */
  async function makeCounter(terms: Record<string, unknown> = { perMatchPay: 450 }): Promise<Contract> {
    const first = await makeOffer({ perMatchPay: 300 });
    const { statusCode, body } = await request(
      'POST', '/contracts/{contractId}/counter', `/contracts/${first.contractId}/counter`, PLAYER,
      { pathParameters: { contractId: first.contractId }, body: terms },
    );
    expect(statusCode).toBe(201);
    mockCreateNotification.mockClear();
    mockCreateNotifications.mockClear();
    return body as unknown as Contract;
  }

  const contractStore = () => (repos.contracts as unknown as { store: Map<string, Contract> }).store;

  describe('accept-counter', () => {
    it('activates the counter, withdraws the player\'s other offers and tells the player', async () => {
      const counter = await makeCounter();
      const other = await makeOffer({ type: 'tryout', matchesTotal: 2 });
      mockCreateNotification.mockClear();

      const { statusCode, body } = await gmAct('accept-counter', counter.contractId);
      expect(statusCode).toBe(200);
      expect(body.contract).toMatchObject({ contractId: counter.contractId, status: 'active', perMatchPay: 450 });
      expect(body.withdrawnOfferIds).toEqual([other.contractId]);
      expect((await repos.roster.players.findById(playerId))?.activeContractId).toBe(counter.contractId);
      expect(await repos.contracts.findById(other.contractId)).toMatchObject({
        status: 'withdrawn',
        endReason: 'otherOfferAccepted',
      });
      expect(mockCreateNotification).toHaveBeenCalledWith(expect.objectContaining({
        userId: 'player-sub',
        type: 'contract_counter_accepted',
        sourceId: counter.contractId,
      }));
    });

    it('refuses when the player has meanwhile signed elsewhere', async () => {
      const counter = await makeCounter();
      const elsewhere = await makeOffer();
      expect((await act('accept', elsewhere.contractId, PLAYER)).statusCode).toBe(200);
      // Accepting elsewhere withdrew the counter; reopen it to model the race.
      contractStore().set(counter.contractId, {
        ...contractStore().get(counter.contractId)!,
        status: 'offered',
        endedAt: undefined,
        endReason: undefined,
      });

      const { statusCode, body } = await gmAct('accept-counter', counter.contractId);
      expect(statusCode).toBe(409);
      expect(body.message).toBe('This player already has an active contract');
      expect((await repos.contracts.findById(counter.contractId))?.status).toBe('offered');
      expect((await repos.roster.players.findById(playerId))?.activeContractId).toBe(elsewhere.contractId);
    });

    it('refuses an offer waiting on the player with AWAITING_PLAYER', async () => {
      const first = await makeOffer();
      const { statusCode, body } = await gmAct('accept-counter', first.contractId);
      expect(statusCode).toBe(409);
      expect(body.code).toBe('AWAITING_PLAYER');
      expect((await repos.contracts.findById(first.contractId))?.status).toBe('offered');
    });

    it('refuses an expired counter with EXPIRED and marks it expired', async () => {
      const counter = await makeCounter();
      contractStore().set(counter.contractId, {
        ...contractStore().get(counter.contractId)!,
        offerExpiresAt: '2020-01-01T00:00:00.000Z',
      });
      const { statusCode, body } = await gmAct('accept-counter', counter.contractId);
      expect(statusCode).toBe(409);
      expect(body.code).toBe('EXPIRED');
      expect((await repos.contracts.findById(counter.contractId))?.status).toBe('expired');
    });
  });

  describe('counter-back', () => {
    it('moves the counter to countered and creates a new offer waiting on the player', async () => {
      const counter = await makeCounter();
      const admin = bearer('admin-sub', 'Admin');

      const { statusCode, body } = await gmAct('counter-back', counter.contractId, admin, { perMatchPay: 400, note: 'Meet halfway' });
      expect(statusCode).toBe(201);
      const created = body as unknown as Contract;
      expect(created).toMatchObject({
        playerId,
        status: 'offered',
        awaiting: 'player',
        round: 2,
        parentContractId: counter.contractId,
        negotiationId: counter.negotiationId,
        offeredBy: 'admin-sub',
        perMatchPay: 400,
        note: 'Meet halfway',
      });
      expect(await repos.contracts.findById(counter.contractId)).toMatchObject({
        status: 'countered',
        endReason: 'countered',
        counteredBy: 'admin-sub',
      });
      expect(mockCreateNotification).toHaveBeenCalledWith(expect.objectContaining({
        userId: 'player-sub',
        type: 'contract_offer',
        sourceId: created.contractId,
        message: 'A GM answered your counter with new match contract terms: per-match pay 450 → 400.',
      }));

      // The player can answer the new terms again.
      expect((await act('accept', created.contractId, PLAYER)).statusCode).toBe(200);
    });

    it('refuses at the round limit with ROUND_LIMIT and writes nothing', async () => {
      const counter = await makeCounter();
      const { maxCounterRounds } = await repos.user.siteConfig.getEconomySettings();
      contractStore().set(counter.contractId, { ...contractStore().get(counter.contractId)!, round: maxCounterRounds });
      const before = await repos.contracts.listByPlayer(playerId);

      const { statusCode, body } = await gmAct('counter-back', counter.contractId, GM, { perMatchPay: 400 });
      expect(statusCode).toBe(409);
      expect(body.code).toBe('ROUND_LIMIT');
      expect(await repos.contracts.listByPlayer(playerId)).toEqual(before);
      expect(mockCreateNotification).not.toHaveBeenCalled();
    });

    it('refuses a counter-back that changes nothing with NO_CHANGE', async () => {
      const counter = await makeCounter();
      const { statusCode, body } = await gmAct('counter-back', counter.contractId, GM, { perMatchPay: 450 });
      expect(statusCode).toBe(409);
      expect(body.code).toBe('NO_CHANGE');
    });

    it('refuses an offer waiting on the player with AWAITING_PLAYER', async () => {
      const first = await makeOffer();
      const { statusCode, body } = await gmAct('counter-back', first.contractId, GM, { perMatchPay: 999 });
      expect(statusCode).toBe(409);
      expect(body.code).toBe('AWAITING_PLAYER');
    });
  });

  it('a Wrestler gets 403 on both GM routes', async () => {
    const counter = await makeCounter();
    expect((await gmAct('accept-counter', counter.contractId, PLAYER)).statusCode).toBe(403);
    expect((await gmAct('counter-back', counter.contractId, PLAYER, { perMatchPay: 999 })).statusCode).toBe(403);
    expect((await repos.contracts.findById(counter.contractId))?.status).toBe('offered');
  });

  describe('withdraw', () => {
    it('withdraws a counter waiting on the GM and tells the player', async () => {
      const counter = await makeCounter();
      const { statusCode, body } = await act('withdraw', counter.contractId, GM);
      expect(statusCode).toBe(200);
      expect(body).toMatchObject({ contractId: counter.contractId, status: 'withdrawn', endReason: 'offerWithdrawn' });
      expect(mockCreateNotification).toHaveBeenCalledWith(expect.objectContaining({
        userId: 'player-sub',
        type: 'contract_offer_withdrawn',
        sourceId: counter.contractId,
        message: 'A GM closed the negotiation on your match contract counter offer.',
      }));
    });

    it('tells the player when an offer waiting on them is withdrawn', async () => {
      const first = await makeOffer();
      mockCreateNotification.mockClear();
      expect((await act('withdraw', first.contractId, GM)).statusCode).toBe(200);
      expect(mockCreateNotification).toHaveBeenCalledWith(expect.objectContaining({
        type: 'contract_offer_withdrawn',
        message: 'A GM withdrew a match contract offer.',
      }));
    });
  });
});

describe('expiry sweep', () => {
  it('expires overdue offers only and notifies the player and the offering GM', async () => {
    const overdue = await makeOffer();
    const current = await makeOffer();
    const store = (repos.contracts as unknown as { store: Map<string, Contract> }).store;
    store.set(overdue.contractId, { ...store.get(overdue.contractId)!, offerExpiresAt: '2020-01-01T00:00:00.000Z' });
    mockCreateNotification.mockClear();

    const result = await expireOffers();
    expect(result).toEqual({ open: 2, expired: 1, skipped: 0, failed: 0 });
    expect(await repos.contracts.findById(overdue.contractId)).toMatchObject({
      status: 'expired',
      endReason: 'offerExpired',
    });
    expect((await repos.contracts.findById(current.contractId))?.status).toBe('offered');
    expect(mockCreateNotification.mock.calls.map(([params]) => params.userId).sort())
      .toEqual(['gm-sub', 'player-sub']);
  });
});
