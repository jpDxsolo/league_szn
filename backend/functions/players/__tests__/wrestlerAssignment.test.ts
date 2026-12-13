import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { APIGatewayProxyEvent, Context, Callback } from 'aws-lambda';

// Hoisted dynamoDb mock (some callers still poke dynamoDb directly for
// unrelated cleanup queries — e.g., deletePlayer season-standings scan).
const { mockQuery: mockDynamoQuery } = vi.hoisted(() => ({
  mockQuery: vi.fn(),
}));

vi.mock('../../../lib/dynamodb', () => ({
  dynamoDb: {
    get: vi.fn(),
    put: vi.fn(),
    scan: vi.fn(),
    query: mockDynamoQuery,
    update: vi.fn(),
    delete: vi.fn(),
    scanAll: vi.fn(),
    queryAll: vi.fn(),
  },
  TableNames: {
    PLAYERS: 'Players',
    WRESTLERS: 'Wrestlers',
    DIVISIONS: 'Divisions',
    CHAMPIONSHIPS: 'Championships',
    SEASON_STANDINGS: 'SeasonStandings',
    SEASONS: 'Seasons',
    STABLES: 'Stables',
    TAG_TEAMS: 'TagTeams',
    STABLE_INVITATIONS: 'StableInvitations',
  },
}));

let uuidCounter = 0;
vi.mock('uuid', () => ({
  v4: () => `test-uuid-${++uuidCounter}`,
}));

import { buildInMemoryRepositories } from '../../../lib/repositories/inMemory';
import {
  setRepositoriesForTesting,
  resetRepositoriesForTesting,
  type Repositories,
} from '../../../lib/repositories';

import { handler as createPlayer } from '../createPlayer';
import { handler as updatePlayer } from '../updatePlayer';
import { handler as deletePlayer } from '../deletePlayer';
import { handler as updateMyProfile } from '../updateMyProfile';
import { filterExistingWrestlerIds } from '../wrestlerAssignment';
import { NEEDS_WRESTLER } from '../../../lib/needsWrestler';

let repos: Repositories;
const ctx = {} as Context;
const cb: Callback = () => {};

function makeEvent(overrides: Partial<APIGatewayProxyEvent> = {}): APIGatewayProxyEvent {
  return {
    body: null,
    headers: {},
    multiValueHeaders: {},
    httpMethod: 'POST',
    isBase64Encoded: false,
    path: '/',
    pathParameters: null,
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    resource: '',
    // updatePlayer is staff-only; default every event to an Admin caller and
    // let withWrestlerAuth override for the self-service handler.
    requestContext: {
      authorizer: { groups: 'Admin', username: 'admin', email: 'a@a', principalId: 'admin-sub' },
    } as unknown as APIGatewayProxyEvent['requestContext'],
    ...overrides,
  };
}

function withWrestlerAuth(event: APIGatewayProxyEvent, sub = 'user-sub-1') {
  return {
    ...event,
    requestContext: {
      ...event.requestContext,
      authorizer: { groups: 'Wrestler', username: 't', email: 't@t', principalId: sub },
    } as unknown as APIGatewayProxyEvent['requestContext'],
  };
}

async function seedWrestler(name: string) {
  return repos.roster.wrestlers.create({
    promotion: 'WWE',
    name,
    overallCap: 88,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  uuidCounter = 0;
  resetRepositoriesForTesting();
  repos = buildInMemoryRepositories();
  setRepositoriesForTesting(repos);
  mockDynamoQuery.mockResolvedValue({ Items: [] });
});

// ─── createPlayer with FK ────────────────────────────────────────────

describe('createPlayer with wrestlerId FK', () => {
  it('creates player, fills denormalized name from wrestler, marks wrestler in-use', async () => {
    const rock = await seedWrestler('The Rock');

    const event = makeEvent({
      body: JSON.stringify({ name: 'John', currentWrestlerId: rock.wrestlerId }),
    });
    const result = await createPlayer(event, ctx, cb);

    expect(result!.statusCode).toBe(201);
    const body = JSON.parse(result!.body);
    expect(body.currentWrestlerId).toBe(rock.wrestlerId);
    expect(body.currentWrestler).toBe('The Rock');

    const after = await repos.roster.wrestlers.findById(rock.wrestlerId);
    expect(after?.isInUse).toBe(true);
    expect(after?.assignedPlayerId).toBe(body.playerId);
    expect(after?.assignedSlot).toBe('primary');
  });

  it('assigns both primary and alternate in a single request', async () => {
    const rock = await seedWrestler('The Rock');
    const cena = await seedWrestler('John Cena');

    const event = makeEvent({
      body: JSON.stringify({
        name: 'Player A',
        currentWrestlerId: rock.wrestlerId,
        alternateWrestlerId: cena.wrestlerId,
      }),
    });
    const result = await createPlayer(event, ctx, cb);

    expect(result!.statusCode).toBe(201);
    const rockAfter = await repos.roster.wrestlers.findById(rock.wrestlerId);
    const cenaAfter = await repos.roster.wrestlers.findById(cena.wrestlerId);
    expect(rockAfter?.assignedSlot).toBe('primary');
    expect(cenaAfter?.assignedSlot).toBe('alternate');
  });

  it('rejects with 409 when wrestler is already assigned to another player', async () => {
    const rock = await seedWrestler('The Rock');
    await createPlayer(
      makeEvent({ body: JSON.stringify({ name: 'First', currentWrestlerId: rock.wrestlerId }) }),
      ctx,
      cb,
    );

    const second = await createPlayer(
      makeEvent({ body: JSON.stringify({ name: 'Second', currentWrestlerId: rock.wrestlerId }) }),
      ctx,
      cb,
    );

    expect(second!.statusCode).toBe(409);
  });

  it('rejects with 404 when wrestlerId does not exist', async () => {
    const result = await createPlayer(
      makeEvent({ body: JSON.stringify({ name: 'X', currentWrestlerId: 'does-not-exist' }) }),
      ctx,
      cb,
    );
    expect(result!.statusCode).toBe(404);
  });

  it('rejects with 400 when same wrestler is used for both slots', async () => {
    const rock = await seedWrestler('The Rock');
    const result = await createPlayer(
      makeEvent({
        body: JSON.stringify({
          name: 'X',
          currentWrestlerId: rock.wrestlerId,
          alternateWrestlerId: rock.wrestlerId,
        }),
      }),
      ctx,
      cb,
    );
    expect(result!.statusCode).toBe(400);
  });

  it('legacy free-text path still works when no FK is provided', async () => {
    const result = await createPlayer(
      makeEvent({ body: JSON.stringify({ name: 'X', currentWrestler: 'Free Text' }) }),
      ctx,
      cb,
    );
    expect(result!.statusCode).toBe(201);
    expect(JSON.parse(result!.body).currentWrestler).toBe('Free Text');
    expect(JSON.parse(result!.body).currentWrestlerId).toBeUndefined();
  });
});

// ─── updatePlayer FK transitions ─────────────────────────────────────

describe('updatePlayer FK transitions', () => {
  it('assigning a new currentWrestlerId releases the old one', async () => {
    const rock = await seedWrestler('The Rock');
    const cena = await seedWrestler('John Cena');
    const createRes = await createPlayer(
      makeEvent({ body: JSON.stringify({ name: 'X', currentWrestlerId: rock.wrestlerId }) }),
      ctx,
      cb,
    );
    const playerId = JSON.parse(createRes!.body).playerId;

    const result = await updatePlayer(
      makeEvent({
        httpMethod: 'PUT',
        pathParameters: { playerId },
        body: JSON.stringify({ currentWrestlerId: cena.wrestlerId }),
      }),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(200);
    const rockAfter = await repos.roster.wrestlers.findById(rock.wrestlerId);
    const cenaAfter = await repos.roster.wrestlers.findById(cena.wrestlerId);
    expect(rockAfter?.isInUse).toBe(false);
    expect(rockAfter?.assignedPlayerId).toBeUndefined();
    expect(cenaAfter?.isInUse).toBe(true);
    expect(cenaAfter?.assignedPlayerId).toBe(playerId);
  });

  it('clears currentWrestlerId when set to null and releases wrestler', async () => {
    const rock = await seedWrestler('The Rock');
    const createRes = await createPlayer(
      makeEvent({ body: JSON.stringify({ name: 'X', currentWrestlerId: rock.wrestlerId }) }),
      ctx,
      cb,
    );
    const playerId = JSON.parse(createRes!.body).playerId;

    const result = await updatePlayer(
      makeEvent({
        httpMethod: 'PUT',
        pathParameters: { playerId },
        body: JSON.stringify({ currentWrestlerId: null }),
      }),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(200);
    const rockAfter = await repos.roster.wrestlers.findById(rock.wrestlerId);
    expect(rockAfter?.isInUse).toBe(false);
  });

  it('rejects with 409 when trying to pick another player’s wrestler', async () => {
    const rock = await seedWrestler('The Rock');
    await createPlayer(
      makeEvent({ body: JSON.stringify({ name: 'Owner', currentWrestlerId: rock.wrestlerId }) }),
      ctx,
      cb,
    );
    const other = await repos.roster.players.create({ name: 'Other', currentWrestler: 'Tmp' });

    const result = await updatePlayer(
      makeEvent({
        httpMethod: 'PUT',
        pathParameters: { playerId: other.playerId },
        body: JSON.stringify({ currentWrestlerId: rock.wrestlerId }),
      }),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(409);
  });

  it('accepts the full ManagePlayers form payload with blank alternate/division/alignment', async () => {
    // Regression test for the devtest "Failed to Update Player" bug:
    // ManagePlayers sends a full object on every submit, including empty
    // strings for slots the admin left blank. The backend has to translate
    // those into REMOVEs on the underlying item — NOT SET-to-undefined,
    // which DynamoDB rejects as an invalid ExpressionAttributeValue.
    const rock = await seedWrestler('The Rock');
    const cena = await seedWrestler('John Cena');
    const createRes = await createPlayer(
      makeEvent({ body: JSON.stringify({ name: 'X', currentWrestlerId: rock.wrestlerId }) }),
      ctx,
      cb,
    );
    const playerId = JSON.parse(createRes!.body).playerId;

    const result = await updatePlayer(
      makeEvent({
        httpMethod: 'PUT',
        pathParameters: { playerId },
        body: JSON.stringify({
          name: 'Updated Name',
          currentWrestlerId: cena.wrestlerId,
          alternateWrestlerId: '',
          divisionId: '',
          alignment: '',
        }),
      }),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(200);
    const after = JSON.parse(result!.body);
    expect(after.name).toBe('Updated Name');
    expect(after.currentWrestlerId).toBe(cena.wrestlerId);
    // Cleared fields should not round-trip back as `undefined` keys on
    // the object; they should be absent.
    expect(after).not.toHaveProperty('alternateWrestlerId');
    expect(after).not.toHaveProperty('alternateWrestler');
    expect(after).not.toHaveProperty('divisionId');
    expect(after).not.toHaveProperty('alignment');
  });

  it('allows idempotent re-assignment of the same wrestler to same slot', async () => {
    const rock = await seedWrestler('The Rock');
    const createRes = await createPlayer(
      makeEvent({ body: JSON.stringify({ name: 'X', currentWrestlerId: rock.wrestlerId }) }),
      ctx,
      cb,
    );
    const playerId = JSON.parse(createRes!.body).playerId;

    const result = await updatePlayer(
      makeEvent({
        httpMethod: 'PUT',
        pathParameters: { playerId },
        body: JSON.stringify({ currentWrestlerId: rock.wrestlerId }),
      }),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(200);
  });
});

// ─── updatePlayer clears with no wrestler change ────────────────────

describe('updatePlayer clearing plain fields', () => {
  async function seedPlayer() {
    const division = await repos.leagueOps.divisions.create({ name: 'Raw' });
    const player = await repos.roster.players.create({ name: 'Plain', currentWrestler: 'Edge' });
    await repos.roster.players.update(player.playerId, {
      divisionId: division.divisionId,
      alignment: 'heel',
      alternateWrestler: 'Christian',
    });
    return player.playerId;
  }

  const save = (playerId: string, body: Record<string, unknown>) =>
    updatePlayer(
      makeEvent({ httpMethod: 'PUT', pathParameters: { playerId }, body: JSON.stringify(body) }),
      ctx,
      cb,
    );

  it.each([
    ['divisionId', ''],
    ['divisionId', null],
    ['alignment', ''],
    ['alignment', null],
    ['alternateWrestler', ''],
    ['alternateWrestler', null],
  ])('removes %s when sent %j', async (field, value) => {
    const playerId = await seedPlayer();

    const result = await save(playerId, { [field]: value });

    expect(result!.statusCode).toBe(200);
    expect(JSON.parse(result!.body)).not.toHaveProperty(field);
    expect(await repos.roster.players.findById(playerId)).not.toHaveProperty(field);
  });

  it('saves other fields alongside a clear and leaves the rest alone', async () => {
    const playerId = await seedPlayer();

    await save(playerId, { name: 'Renamed', divisionId: '' });

    const stored = await repos.roster.players.findById(playerId);
    expect(stored).toMatchObject({
      name: 'Renamed',
      alignment: 'heel',
      alternateWrestler: 'Christian',
      currentWrestler: 'Edge',
    });
    expect(stored).not.toHaveProperty('divisionId');
  });

  it('keeps a field that is not in the request', async () => {
    const playerId = await seedPlayer();

    await save(playerId, { name: 'Renamed' });

    expect(await repos.roster.players.findById(playerId)).toMatchObject({ alignment: 'heel' });
  });
});

// ─── deletePlayer releases wrestlers ────────────────────────────────

describe('deletePlayer releases assigned wrestlers', () => {
  it('releases both primary and alternate on player delete', async () => {
    const rock = await seedWrestler('The Rock');
    const cena = await seedWrestler('John Cena');
    const createRes = await createPlayer(
      makeEvent({
        body: JSON.stringify({
          name: 'X',
          currentWrestlerId: rock.wrestlerId,
          alternateWrestlerId: cena.wrestlerId,
        }),
      }),
      ctx,
      cb,
    );
    const playerId = JSON.parse(createRes!.body).playerId;

    const result = await deletePlayer(
      makeEvent({ httpMethod: 'DELETE', pathParameters: { playerId } }),
      ctx,
      cb,
    );
    expect(result!.statusCode).toBe(204);

    const rockAfter = await repos.roster.wrestlers.findById(rock.wrestlerId);
    const cenaAfter = await repos.roster.wrestlers.findById(cena.wrestlerId);
    expect(rockAfter?.isInUse).toBe(false);
    expect(cenaAfter?.isInUse).toBe(false);
  });
});

// ─── Stale wrestler FKs (ghost-row regression) ──────────────────────
//
// A player row can hold a wrestlerId whose roster row was deleted. Releasing
// it must be skipped — in DynamoDB an unconditioned release-update would
// upsert a ghost row ({wrestlerId, isInUse, updatedAt} only) that crashes
// the roster dropdowns in the frontend.

describe('stale wrestler FK handling', () => {
  it('filterExistingWrestlerIds drops ids with no roster row', async () => {
    const rock = await seedWrestler('The Rock');
    const result = await filterExistingWrestlerIds([rock.wrestlerId, 'deleted-id']);
    expect(result).toEqual([rock.wrestlerId]);
  });

  it('updatePlayer still swaps wrestlers when the old FK is stale', async () => {
    const cena = await seedWrestler('John Cena');
    const player = await repos.roster.players.create({ name: 'X', currentWrestler: 'Gone' });
    await repos.roster.players.update(player.playerId, { currentWrestlerId: 'deleted-id' });

    const result = await updatePlayer(
      makeEvent({
        httpMethod: 'PUT',
        pathParameters: { playerId: player.playerId },
        body: JSON.stringify({ currentWrestlerId: cena.wrestlerId }),
      }),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(200);
    expect(JSON.parse(result!.body).currentWrestlerId).toBe(cena.wrestlerId);
    // The stale id must not have been resurrected as a roster row.
    expect(await repos.roster.wrestlers.findById('deleted-id')).toBeNull();
  });

  it('deletePlayer succeeds when both FKs are stale', async () => {
    const player = await repos.roster.players.create({ name: 'X', currentWrestler: 'Gone' });
    await repos.roster.players.update(player.playerId, {
      currentWrestlerId: 'deleted-primary',
      alternateWrestlerId: 'deleted-alternate',
    });

    const result = await deletePlayer(
      makeEvent({ httpMethod: 'DELETE', pathParameters: { playerId: player.playerId } }),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(204);
    expect(await repos.roster.wrestlers.findById('deleted-primary')).toBeNull();
    expect(await repos.roster.wrestlers.findById('deleted-alternate')).toBeNull();
  });

  it('updatePlayer tolerates the form echoing an unchanged stale FK', async () => {
    // The ManagePlayers form submits the full payload on every save, so a
    // stale FK (roster row deleted) comes back unchanged even when the admin
    // only edited another field. That echo must not 404 the whole save.
    const player = await repos.roster.players.create({ name: 'X', currentWrestler: 'Samoa Joe' });
    await repos.roster.players.update(player.playerId, { alternateWrestlerId: 'deleted-id' });

    const result = await updatePlayer(
      makeEvent({
        httpMethod: 'PUT',
        pathParameters: { playerId: player.playerId },
        body: JSON.stringify({
          name: 'Renamed',
          alternateWrestlerId: 'deleted-id',
        }),
      }),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(200);
    expect(JSON.parse(result!.body).name).toBe('Renamed');
    // The stale FK is left as-is and no ghost roster row appears.
    expect(await repos.roster.wrestlers.findById('deleted-id')).toBeNull();
  });

  it('updateMyProfile tolerates the form echoing an unchanged stale FK', async () => {
    const player = await repos.roster.players.create({ name: 'Me', currentWrestler: 'Gone' });
    await repos.roster.players.update(player.playerId, {
      userId: 'user-sub-1',
      currentWrestlerId: 'deleted-id',
    });

    const result = await updateMyProfile(
      withWrestlerAuth(
        makeEvent({
          httpMethod: 'PUT',
          body: JSON.stringify({ name: 'Renamed', currentWrestlerId: 'deleted-id' }),
        }),
      ),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(200);
    expect(JSON.parse(result!.body).name).toBe('Renamed');
    expect(await repos.roster.wrestlers.findById('deleted-id')).toBeNull();
  });

  it('updateMyProfile still swaps wrestlers when the old FK is stale', async () => {
    const cena = await seedWrestler('John Cena');
    const player = await repos.roster.players.create({ name: 'Me', currentWrestler: 'Gone' });
    await repos.roster.players.update(player.playerId, {
      userId: 'user-sub-1',
      currentWrestlerId: 'deleted-id',
    });

    const result = await updateMyProfile(
      withWrestlerAuth(
        makeEvent({
          httpMethod: 'PUT',
          body: JSON.stringify({ currentWrestlerId: cena.wrestlerId }),
        }),
      ),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(200);
    expect(JSON.parse(result!.body).currentWrestlerId).toBe(cena.wrestlerId);
    expect(await repos.roster.wrestlers.findById('deleted-id')).toBeNull();
  });
});

// ─── updateMyProfile FK transitions ─────────────────────────────────

describe('updateMyProfile with FK fields', () => {
  it('allows self-service to swap primary wrestler via FK', async () => {
    const rock = await seedWrestler('The Rock');
    const cena = await seedWrestler('John Cena');
    const createRes = await createPlayer(
      makeEvent({ body: JSON.stringify({ name: 'X', currentWrestlerId: rock.wrestlerId }) }),
      ctx,
      cb,
    );
    const playerId = JSON.parse(createRes!.body).playerId;
    await repos.roster.players.update(playerId, { userId: 'user-sub-1' });

    const result = await updateMyProfile(
      withWrestlerAuth(
        makeEvent({
          httpMethod: 'PUT',
          body: JSON.stringify({ currentWrestlerId: cena.wrestlerId }),
        }),
      ),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(200);
    expect(JSON.parse(result!.body).currentWrestlerId).toBe(cena.wrestlerId);
    expect(JSON.parse(result!.body).currentWrestler).toBe('John Cena');

    const rockAfter = await repos.roster.wrestlers.findById(rock.wrestlerId);
    expect(rockAfter?.isInUse).toBe(false);
  });

  it('rejects when self-service tries to claim another player’s wrestler', async () => {
    const rock = await seedWrestler('The Rock');
    await createPlayer(
      makeEvent({ body: JSON.stringify({ name: 'Owner', currentWrestlerId: rock.wrestlerId }) }),
      ctx,
      cb,
    );

    const me = await repos.roster.players.create({ name: 'Me', currentWrestler: 'Tmp' });
    await repos.roster.players.update(me.playerId, { userId: 'user-sub-1' });

    const result = await updateMyProfile(
      withWrestlerAuth(
        makeEvent({
          httpMethod: 'PUT',
          body: JSON.stringify({ currentWrestlerId: rock.wrestlerId }),
        }),
      ),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(409);
  });
});

describe('assigning a wrestler with stale release state', () => {
  async function seedStaleRelease() {
    const wrestler = await repos.roster.wrestlers.create({
      promotion: 'WWE',
      name: 'Stale',
      overallCap: 90,
    });
    const holder = await repos.roster.players.create({ name: 'Holder', currentWrestler: 'Stale' });
    // The state an older release left behind: flagged free, still linked.
    await repos.roster.wrestlers.update(wrestler.wrestlerId, {
      isInUse: false,
      assignedPlayerId: holder.playerId,
      assignedSlot: 'primary',
    } as Parameters<typeof repos.roster.wrestlers.update>[1]);
    return { wrestler, holder };
  }

  it('rejects with 409 while the linked player still holds the wrestler', async () => {
    const { wrestler, holder } = await seedStaleRelease();
    await repos.roster.players.update(holder.playerId, { currentWrestlerId: wrestler.wrestlerId });

    const result = await createPlayer(
      makeEvent({ body: JSON.stringify({ name: 'New', currentWrestlerId: wrestler.wrestlerId }) }),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(409);
  });

  it('allows it once the linked player no longer holds the wrestler', async () => {
    const { wrestler } = await seedStaleRelease();

    const result = await createPlayer(
      makeEvent({ body: JSON.stringify({ name: 'New', currentWrestlerId: wrestler.wrestlerId }) }),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(201);
  });


  describe('players with a wrestler name but no FK', () => {
    async function seedLegacyPlayer() {
      const player = await repos.roster.players.create({ name: 'Adam', currentWrestler: 'Edge' });
      await repos.roster.players.update(player.playerId, {
        userId: 'user-sub-1',
        alternateWrestler: 'Christian',
      });
      return player.playerId;
    }

    function adminSave(playerId: string, body: Record<string, unknown>) {
      return updatePlayer(
        makeEvent({ httpMethod: 'PUT', pathParameters: { playerId }, body: JSON.stringify(body) }),
        ctx,
        cb,
      );
    }

    function selfSave(body: Record<string, unknown>) {
      return updateMyProfile(
        withWrestlerAuth(makeEvent({ httpMethod: 'PUT', body: JSON.stringify(body) })),
        ctx,
        cb,
      );
    }

    it.each([['an empty string', ''], ['null', null]])(
      'updatePlayer keeps both names when the form echoes %s for the FKs',
      async (_label, emptyId) => {
        const playerId = await seedLegacyPlayer();

        const result = await adminSave(playerId, {
          name: 'Renamed',
          currentWrestlerId: emptyId,
          alternateWrestlerId: emptyId,
        });

        expect(result!.statusCode).toBe(200);
        const after = await repos.roster.players.findById(playerId);
        expect(after?.name).toBe('Renamed');
        expect(after?.currentWrestler).toBe('Edge');
        expect(after?.alternateWrestler).toBe('Christian');
      },
    );

    it('updatePlayer keeps the current name when only that slot echoes empty', async () => {
      const playerId = await seedLegacyPlayer();

      await adminSave(playerId, { name: 'Renamed', currentWrestlerId: '' });

      expect((await repos.roster.players.findById(playerId))?.currentWrestler).toBe('Edge');
    });

    it('updatePlayer keeps the alternate name when only that slot echoes empty', async () => {
      const playerId = await seedLegacyPlayer();

      await adminSave(playerId, { name: 'Renamed', alternateWrestlerId: '' });

      expect((await repos.roster.players.findById(playerId))?.alternateWrestler).toBe('Christian');
    });

    it('updatePlayer clears a name-only primary slot on an explicit clear', async () => {
      const playerId = await seedLegacyPlayer();

      const result = await adminSave(playerId, { name: 'Renamed', clearCurrentWrestler: true });

      expect(result!.statusCode).toBe(200);
      const after = await repos.roster.players.findById(playerId);
      expect(after?.name).toBe('Renamed');
      expect(after?.currentWrestler).toBe(NEEDS_WRESTLER);
      expect(after?.alternateWrestler).toBe('Christian');
    });

    it('updatePlayer clears a name-only alternate slot on an explicit clear', async () => {
      const playerId = await seedLegacyPlayer();

      const result = await adminSave(playerId, { name: 'Renamed', clearAlternateWrestler: true });

      expect(result!.statusCode).toBe(200);
      const after = await repos.roster.players.findById(playerId);
      expect(after?.alternateWrestler).toBeUndefined();
      expect(after?.currentWrestler).toBe('Edge');
    });

    it('updatePlayer releases the roster row on an explicit clear of an FK slot', async () => {
      const rock = await seedWrestler('The Rock');
      const created = await createPlayer(
        makeEvent({ body: JSON.stringify({ name: 'X', currentWrestlerId: rock.wrestlerId }) }),
        ctx,
        cb,
      );
      const { playerId } = JSON.parse(created!.body);

      await adminSave(playerId, { clearCurrentWrestler: true });

      expect((await repos.roster.players.findById(playerId))?.currentWrestler).toBe(NEEDS_WRESTLER);
      expect((await repos.roster.wrestlers.findById(rock.wrestlerId))?.isInUse).toBe(false);
    });

    it('updatePlayer lets a wrestlerId win over an explicit clear on the same slot', async () => {
      const playerId = await seedLegacyPlayer();
      const rock = await seedWrestler('The Rock');

      await adminSave(playerId, { currentWrestlerId: rock.wrestlerId, clearCurrentWrestler: true });

      expect((await repos.roster.players.findById(playerId))?.currentWrestler).toBe('The Rock');
    });

    it('updatePlayer ignores a clear flag that is not literally true', async () => {
      const playerId = await seedLegacyPlayer();

      await adminSave(playerId, { name: 'Renamed', clearCurrentWrestler: 'true' });

      expect((await repos.roster.players.findById(playerId))?.currentWrestler).toBe('Edge');
    });

    it('updateMyProfile ignores the clear flags, which are for staff edits only', async () => {
      const playerId = await seedLegacyPlayer();

      await selfSave({ name: 'Renamed', clearCurrentWrestler: true, clearAlternateWrestler: true });

      const after = await repos.roster.players.findById(playerId);
      expect(after?.currentWrestler).toBe('Edge');
      expect(after?.alternateWrestler).toBe('Christian');
    });

    it('updatePlayer takes the text name when an empty FK echo sits beside it', async () => {
      const playerId = await seedLegacyPlayer();

      await adminSave(playerId, { currentWrestlerId: '', currentWrestler: 'Rhyno' });

      expect((await repos.roster.players.findById(playerId))?.currentWrestler).toBe('Rhyno');
    });

    it('updateMyProfile takes the text name when an empty FK echo sits beside it', async () => {
      const playerId = await seedLegacyPlayer();

      await selfSave({ currentWrestlerId: '', currentWrestler: 'Rhyno' });

      expect((await repos.roster.players.findById(playerId))?.currentWrestler).toBe('Rhyno');
    });

    it('updateMyProfile keeps both names when the form echoes empty FKs', async () => {
      const playerId = await seedLegacyPlayer();

      const result = await selfSave({ name: 'Renamed', currentWrestlerId: '', alternateWrestlerId: '' });

      expect(result!.statusCode).toBe(200);
      const after = await repos.roster.players.findById(playerId);
      expect(after?.currentWrestler).toBe('Edge');
      expect(after?.alternateWrestler).toBe('Christian');
    });

    it('updatePlayer still assigns a real wrestler over the legacy name', async () => {
      const playerId = await seedLegacyPlayer();
      const rock = await seedWrestler('The Rock');

      await adminSave(playerId, { currentWrestlerId: rock.wrestlerId });

      const after = await repos.roster.players.findById(playerId);
      expect(after?.currentWrestlerId).toBe(rock.wrestlerId);
      expect(after?.currentWrestler).toBe('The Rock');
    });

    it.each([
      ['current', 'currentWrestlerId', 'currentWrestler'],
      ['alternate', 'alternateWrestlerId', 'alternateWrestler'],
    ] as const)('updatePlayer still clears the %s slot when it holds an FK', async (_label, idField, nameField) => {
      const rock = await seedWrestler('The Rock');
      const created = await createPlayer(
        makeEvent({ body: JSON.stringify({ name: 'X', [idField]: rock.wrestlerId }) }),
        ctx,
        cb,
      );
      const { playerId } = JSON.parse(created!.body);

      const result = await adminSave(playerId, { [idField]: '' });

      expect(result!.statusCode).toBe(200);
      const after = await repos.roster.players.findById(playerId);
      expect(after?.[idField]).toBeFalsy();
      expect(after?.[nameField]).not.toBe('The Rock');
      expect((await repos.roster.wrestlers.findById(rock.wrestlerId))?.isInUse).toBe(false);
    });
  });
});

// ─── NICK-01: nicknames follow the slots ─────────────────────────────

describe('nicknames when wrestler slots change', () => {
  async function seedPlayerWithBothSlots(sub?: string) {
    const rock = await seedWrestler('The Rock');
    const foley = await seedWrestler('Mick Foley');
    const created = await createPlayer(
      makeEvent({
        body: JSON.stringify({
          name: 'John',
          currentWrestlerId: rock.wrestlerId,
          alternateWrestlerId: foley.wrestlerId,
        }),
      }),
      ctx,
      cb,
    );
    const { playerId } = JSON.parse(created!.body);
    await repos.roster.players.update(playerId, {
      nickname: 'The Great One',
      alternateNickname: 'Mrs. Foley\'s Baby Boy',
      ...(sub ? { userId: sub } : {}),
    });
    return playerId as string;
  }

  it('updateMyProfile keeps the nickname when the primary wrestler changes', async () => {
    const playerId = await seedPlayerWithBothSlots('user-sub-1');
    const austin = await seedWrestler('Stone Cold');

    const result = await updateMyProfile(
      withWrestlerAuth(makeEvent({ httpMethod: 'PUT', body: JSON.stringify({ currentWrestlerId: austin.wrestlerId }) })),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(200);
    const after = await repos.roster.players.findById(playerId);
    expect(after?.currentWrestler).toBe('Stone Cold');
    expect(after?.nickname).toBe('The Great One');
    expect(after?.alternateNickname).toBe('Mrs. Foley\'s Baby Boy');
  });

  it('updateMyProfile clears the alternate nickname when the alternate wrestler is removed', async () => {
    const playerId = await seedPlayerWithBothSlots('user-sub-1');

    const result = await updateMyProfile(
      withWrestlerAuth(makeEvent({ httpMethod: 'PUT', body: JSON.stringify({ alternateWrestlerId: '' }) })),
      ctx,
      cb,
    );

    expect(result!.statusCode).toBe(200);
    const after = await repos.roster.players.findById(playerId);
    expect(after).not.toHaveProperty('alternateWrestlerId');
    expect(after).not.toHaveProperty('alternateNickname');
    expect(after?.nickname).toBe('The Great One');
  });

  it('updatePlayer keeps the nickname when the primary wrestler changes', async () => {
    const playerId = await seedPlayerWithBothSlots();
    const austin = await seedWrestler('Stone Cold');

    await updatePlayer(
      makeEvent({ httpMethod: 'PUT', pathParameters: { playerId }, body: JSON.stringify({ currentWrestlerId: austin.wrestlerId }) }),
      ctx,
      cb,
    );

    expect((await repos.roster.players.findById(playerId))?.nickname).toBe('The Great One');
  });

  it('updatePlayer keeps the alternate nickname when the alternate is swapped, not removed', async () => {
    const playerId = await seedPlayerWithBothSlots();
    const kane = await seedWrestler('Kane');

    await updatePlayer(
      makeEvent({ httpMethod: 'PUT', pathParameters: { playerId }, body: JSON.stringify({ alternateWrestlerId: kane.wrestlerId }) }),
      ctx,
      cb,
    );

    const after = await repos.roster.players.findById(playerId);
    expect(after?.alternateWrestler).toBe('Kane');
    expect(after?.alternateNickname).toBe('Mrs. Foley\'s Baby Boy');
  });

  it('updatePlayer clears the alternate nickname when the alternate wrestler is removed', async () => {
    const playerId = await seedPlayerWithBothSlots();

    await updatePlayer(
      makeEvent({ httpMethod: 'PUT', pathParameters: { playerId }, body: JSON.stringify({ alternateWrestlerId: '' }) }),
      ctx,
      cb,
    );

    const after = await repos.roster.players.findById(playerId);
    expect(after).not.toHaveProperty('alternateNickname');
    expect(after?.nickname).toBe('The Great One');
  });
});
