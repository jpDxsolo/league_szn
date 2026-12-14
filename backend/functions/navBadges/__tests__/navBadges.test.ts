import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { APIGatewayProxyEvent } from 'aws-lambda';

vi.mock('../../../lib/authenticate', async () => {
  const { fakeAuthenticate } = await import('../../__tests__/visibilityTestHelpers');
  return { authenticate: fakeAuthenticate };
});

const standingsMocks = vi.hoisted(() => ({ computeStandings: vi.fn() }));
vi.mock('../../../lib/standings/computeStandings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/standings/computeStandings')>()),
  computeStandings: standingsMocks.computeStandings,
}));

const contenderMocks = vi.hoisted(() => ({ contenderRanksFor: vi.fn() }));
vi.mock('../../../lib/contenders/rankedContenders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/contenders/rankedContenders')>()),
  contenderRanksFor: contenderMocks.contenderRanksFor,
}));

import { buildInMemoryRepositories } from '../../../lib/repositories/inMemory';
import type { InMemoryRosterRepository } from '../../../lib/repositories/inMemory/InMemoryRosterRepository';
import type { InMemoryCompetitionRepository } from '../../../lib/repositories/inMemory/InMemoryCompetitionRepository';
import type { FeatureFlags } from '../../../lib/repositories';
import {
  compareReleaseVersions,
  isReleaseVersion,
  resetRepositoriesForTesting,
  setRepositoriesForTesting,
  type Repositories,
} from '../../../lib/repositories';
import { bearer, call, makeEvent } from '../../__tests__/visibilityTestHelpers';
import { handler as navBadgesRouter } from '../handler';
import type { NavBadgesResponse } from '../navBadgesView';
import { resetStandingsCacheForTesting } from '../currentBadgeState';

type Auth = Pick<APIGatewayProxyEvent, 'headers'>;
type Body = NavBadgesResponse & { message?: string };

const WRESTLER = bearer('wrestler-sub', 'Wrestler');
const MODERATOR = bearer('mod-sub', 'Moderator');

let repos: Repositories;

const getBadges = (auth: Auth | Record<string, never> = WRESTLER) =>
  call<Body>(navBadgesRouter, makeEvent({ ...auth, httpMethod: 'GET', resource: '/me/nav-badges', path: '/me/nav-badges' }));

const markSeen = (body: unknown, auth: Auth | Record<string, never> = WRESTLER) =>
  call<Body>(navBadgesRouter, makeEvent({
    ...auth,
    httpMethod: 'POST',
    resource: '/me/nav-badges/seen',
    path: '/me/nav-badges/seen',
    body: JSON.stringify(body),
  }));

interface StandingsRowSeed {
  playerId: string;
  rank: number;
  divisionId?: string;
  divisionRank?: number;
}

/** What computeStandings returns for the next call (only the fields the badge reads). */
function standingsTable(rows: StandingsRowSeed[]): void {
  resetStandingsCacheForTesting();
  standingsMocks.computeStandings.mockResolvedValue({
    players: rows.map((row) => ({
      playerId: row.playerId,
      rank: row.rank,
      ...(row.divisionId && { divisionId: row.divisionId }),
      divisionRecord: { rank: row.divisionRank ?? row.rank },
    })),
  });
}

/** A player owned by the WRESTLER caller. */
async function seedPlayer(divisionId?: string): Promise<string> {
  const player = await repos.roster.players.create({ name: 'Wrestler One', currentWrestler: 'The Rock', ...(divisionId && { divisionId }) });
  const stored = (repos.roster as InMemoryRosterRepository).playersStore.get(player.playerId);
  if (stored) stored.userId = 'wrestler-sub';
  return player.playerId;
}

const setFeatures = (patch: Partial<FeatureFlags>) => repos.user.siteConfig.updateFeatures(patch);

beforeEach(() => {
  repos = buildInMemoryRepositories();
  setRepositoriesForTesting(repos);
  standingsTable([]);
  contenderMocks.contenderRanksFor.mockReset();
  contenderMocks.contenderRanksFor.mockResolvedValue({});
});

afterEach(() => {
  resetRepositoriesForTesting();
  vi.restoreAllMocks();
});

describe('GET /me/nav-badges', () => {
  it('returns nothing seen for a new user', async () => {
    const res = await getBadges();
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({});
  });

  it('needs a signed-in caller', async () => {
    const res = await getBadges({});
    expect(res.statusCode).toBe(401);
  });

  it('works for staff without a player', async () => {
    await markSeen({ key: 'patchNotes', version: '1.8.0' }, MODERATOR);
    const res = await getBadges(MODERATOR);
    expect(res.body).toEqual({ patchNotesSeen: '1.8.0', staff: { factions: 0, tagTeams: 0 } });
  });
});

describe('POST /me/nav-badges/seen', () => {
  it('stores the release and returns the fresh state', async () => {
    const res = await markSeen({ key: 'patchNotes', version: '1.8.0' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ patchNotesSeen: '1.8.0' });
    expect((await getBadges()).body).toEqual({ patchNotesSeen: '1.8.0' });
  });

  it('keeps each user separate', async () => {
    await markSeen({ key: 'patchNotes', version: '1.8.0' });
    expect((await getBadges(MODERATOR)).body).not.toHaveProperty('patchNotesSeen');
  });

  it('moves forward to a newer release', async () => {
    await markSeen({ key: 'patchNotes', version: '1.8.0' });
    const res = await markSeen({ key: 'patchNotes', version: '1.10.0' });
    expect(res.body).toEqual({ patchNotesSeen: '1.10.0' });
  });

  it('never moves back to an older release', async () => {
    await markSeen({ key: 'patchNotes', version: '1.9.0' });
    const res = await markSeen({ key: 'patchNotes', version: '1.8.2' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ patchNotesSeen: '1.9.0' });
  });

  it('rejects an unknown key', async () => {
    const res = await markSeen({ key: 'bogus', version: '1.8.0' });
    expect(res.statusCode).toBe(400);
  });

  it.each(['v1.8.0', '1.8', '1.8.0-beta', '01.8.0', 180, null])('rejects the version %s', async (version) => {
    const res = await markSeen({ key: 'patchNotes', version });
    expect(res.statusCode).toBe(400);
  });

  it('needs a signed-in caller', async () => {
    const res = await markSeen({ key: 'patchNotes', version: '1.8.0' }, {});
    expect(res.statusCode).toBe(401);
  });
});

describe('player badges (BDG-04)', () => {
  let playerId: string;

  beforeEach(async () => {
    playerId = await seedPlayer();
    await repos.season.seasons.create({ name: 'Season 1', startDate: '2026-11-01' });
    await setFeatures({ economy: true, contenders: true });
    standingsTable([{ playerId, rank: 5 }]);
    contenderMocks.contenderRanksFor.mockResolvedValue({ world: 3, tag: null });
  });

  it('baselines every section on the first call, all zero', async () => {
    const putSection = vi.spyOn(repos.navBadges, 'putSection');
    vi.spyOn(repos.inventory, 'countUnused').mockResolvedValue(2);

    const res = await getBadges();

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      standings: { movement: 0 },
      contenders: { count: 0 },
      awards: { count: 0 },
      shop: { count: 0 },
      unusedInventory: 2,
    });
    expect(putSection.mock.calls.map(([, key]) => key).sort()).toEqual(['awards', 'contenders', 'shop', 'standings']);
    const stored = await repos.navBadges.get('wrestler-sub');
    expect(stored?.standings).toMatchObject({ divisionId: null, rank: 5 });
    expect(stored?.contenders?.ranks).toEqual({ world: 3, tag: null });
    expect(stored?.shop?.itemKeys).toHaveLength(5);
  });

  it('does not overwrite a stored snapshot on later calls', async () => {
    await getBadges();
    const putSection = vi.spyOn(repos.navBadges, 'putSection');
    standingsTable([{ playerId, rank: 3 }]);
    await getBadges();
    await getBadges();
    expect(putSection).not.toHaveBeenCalled();
  });

  it('reports moving up 2 places and clears it on POST seen', async () => {
    await getBadges();
    standingsTable([{ playerId, rank: 3 }]);

    expect((await getBadges()).body.standings).toEqual({ movement: 2 });

    const res = await markSeen({ key: 'standings' });
    expect(res.statusCode).toBe(200);
    expect(res.body.standings).toEqual({ movement: 0 });
    expect((await getBadges()).body.standings).toEqual({ movement: 0 });
  });

  it('compares the rank inside the player\'s division table', async () => {
    await repos.roster.players.update(playerId, { divisionId: 'div-a' });
    standingsTable([{ playerId, rank: 9, divisionId: 'div-a', divisionRank: 4 }]);
    await getBadges();
    expect((await repos.navBadges.get('wrestler-sub'))?.standings).toMatchObject({ divisionId: 'div-a', rank: 4 });

    standingsTable([{ playerId, rank: 12, divisionId: 'div-a', divisionRank: 1 }]);
    expect((await getBadges()).body.standings).toEqual({ movement: 3 });
  });

  it('re-baselines without a badge after a division move', async () => {
    standingsTable([{ playerId, rank: 9, divisionId: 'div-a', divisionRank: 6 }]);
    await getBadges();
    standingsTable([{ playerId, rank: 9, divisionId: 'div-b', divisionRank: 1 }]);
    expect((await getBadges()).body.standings).toEqual({ movement: 0 });
    expect((await repos.navBadges.get('wrestler-sub'))?.standings).toMatchObject({ divisionId: 'div-b', rank: 1 });
  });

  it('reuses the computed standings table for a minute', async () => {
    standingsMocks.computeStandings.mockClear();
    await getBadges();
    await getBadges();
    expect(standingsMocks.computeStandings).toHaveBeenCalledTimes(1);
  });

  it('counts contender lists that changed and clears them on POST seen', async () => {
    await getBadges();
    contenderMocks.contenderRanksFor.mockResolvedValue({ world: 1, tag: 4 });
    expect((await getBadges()).body.contenders).toEqual({ count: 2 });
    expect((await markSeen({ key: 'contenders' })).body.contenders).toEqual({ count: 0 });
  });

  it('counts shop items put back on sale and clears them on POST seen', async () => {
    const settings = await repos.user.siteConfig.getEconomySettings();
    settings.shop.rehab.enabled = false;
    await repos.user.siteConfig.saveEconomySettings(settings, 'gm');
    await getBadges();

    settings.shop.rehab.enabled = true;
    await repos.user.siteConfig.saveEconomySettings(settings, 'gm');
    expect((await getBadges()).body.shop).toEqual({ count: 1 });
    expect((await markSeen({ key: 'shop' })).body.shop).toEqual({ count: 0 });
  });

  it('counts season awards the player now leads and clears them on POST seen', async () => {
    await getBadges();
    const [season] = await repos.season.seasons.list();
    (repos.competition as InMemoryCompetitionRepository).matchesStore.set('m1', {
      matchId: 'm1',
      date: '2026-12-01T20:00:00.000Z',
      participants: [playerId, 'opponent'],
      winners: [playerId],
      losers: ['opponent'],
      seasonId: season.seasonId,
      status: 'completed',
      createdAt: '2026-12-01T20:00:00.000Z',
    });
    // Most wins (MVP) and most matches (Iron Man, first on a tie).
    expect((await getBadges()).body.awards).toEqual({ count: 2 });
    expect((await markSeen({ key: 'awards' })).body.awards).toEqual({ count: 0 });
    expect((await repos.navBadges.get('wrestler-sub'))?.awards?.awardTypes.sort()).toEqual(['iron_man', 'mvp']);
  });

  it('leaves out contenders when the feature is off', async () => {
    await setFeatures({ contenders: false });
    const res = await getBadges();
    expect(res.body).not.toHaveProperty('contenders');
    expect(contenderMocks.contenderRanksFor).not.toHaveBeenCalled();
    expect((await repos.navBadges.get('wrestler-sub'))?.contenders).toBeUndefined();
  });

  it('leaves out the shop and inventory when the economy is off', async () => {
    await setFeatures({ economy: false });
    const res = await getBadges();
    expect(res.body).not.toHaveProperty('shop');
    expect(res.body).not.toHaveProperty('unusedInventory');
  });

  it('leaves out awards when no season is active', async () => {
    const [season] = await repos.season.seasons.list();
    await repos.season.seasons.update(season.seasonId, { status: 'completed' });
    expect((await getBadges()).body).not.toHaveProperty('awards');
  });

  it('keeps the other badges when one fails to load', async () => {
    contenderMocks.contenderRanksFor.mockRejectedValue(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await getBadges();
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toHaveProperty('contenders');
    expect(res.body.standings).toEqual({ movement: 0 });
  });

  it('keeps the patch notes behaviour alongside the player blocks', async () => {
    const res = await markSeen({ key: 'patchNotes', version: '1.8.0' });
    expect(res.body).toMatchObject({ patchNotesSeen: '1.8.0', standings: { movement: 0 } });
  });
});

describe('callers without a player (BDG-04)', () => {
  it('gives staff without a player no player blocks', async () => {
    await setFeatures({ economy: true });
    await markSeen({ key: 'patchNotes', version: '1.8.0' }, MODERATOR);
    const res = await getBadges(MODERATOR);
    expect(res.body).not.toHaveProperty('standings');
    expect(res.body).not.toHaveProperty('shop');
    expect(res.body).not.toHaveProperty('unusedInventory');
    expect(res.body.patchNotesSeen).toBe('1.8.0');
  });

  it('treats a player key as a no-op', async () => {
    const putSection = vi.spyOn(repos.navBadges, 'putSection');
    const res = await markSeen({ key: 'standings' }, MODERATOR);
    expect(res.statusCode).toBe(200);
    expect(putSection).not.toHaveBeenCalled();
  });
});

describe('staff approval counts (BDG-05)', () => {
  const ADMIN = bearer('admin-sub', 'Admin');
  const WRESTLER_MODERATOR = bearer('wrestler-sub', 'Wrestler,Moderator');

  beforeEach(async () => {
    const { stables, tagTeams } = repos.roster;
    await stables.create({ name: 'Pending One', leaderId: 'p1', memberIds: ['p1', 'p2'], status: 'pending' });
    await stables.create({ name: 'Pending Two', leaderId: 'p3', memberIds: ['p3', 'p4'], status: 'pending' });
    await stables.create({ name: 'Approved', leaderId: 'p5', memberIds: ['p5', 'p6'], status: 'approved' });
    await tagTeams.create({ name: 'Waiting On Staff', player1Id: 'p1', player2Id: 'p2', status: 'pending_admin' });
    await tagTeams.create({ name: 'Waiting On Partner', player1Id: 'p3', player2Id: 'p4', status: 'pending_partner' });
    await tagTeams.create({ name: 'Active', player1Id: 'p5', player2Id: 'p6', status: 'active' });
  });

  it('counts pending factions and tag teams awaiting staff for a Moderator', async () => {
    const res = await getBadges(MODERATOR);
    expect(res.body.staff).toEqual({ factions: 2, tagTeams: 1 });
  });

  it('counts them for an Admin too', async () => {
    expect((await getBadges(ADMIN)).body.staff).toEqual({ factions: 2, tagTeams: 1 });
  });

  it('gives a Wrestler no staff block', async () => {
    expect((await getBadges(WRESTLER)).body).not.toHaveProperty('staff');
  });

  it('gives a Wrestler who is also a Moderator both blocks', async () => {
    await seedPlayer();
    const res = await getBadges(WRESTLER_MODERATOR);
    expect(res.body.staff).toEqual({ factions: 2, tagTeams: 1 });
    expect(res.body.standings).toEqual({ movement: 0 });
  });

  it('leaves out staff when factions and tag teams are off', async () => {
    await setFeatures({ stables: false });
    expect((await getBadges(MODERATOR)).body).not.toHaveProperty('staff');
  });

  it('returns the staff block from POST seen as well', async () => {
    const res = await markSeen({ key: 'patchNotes', version: '1.8.0' }, MODERATOR);
    expect(res.body).toEqual({ patchNotesSeen: '1.8.0', staff: { factions: 2, tagTeams: 1 } });
  });
});

describe('release versions', () => {
  it('compares numerically, not as text', () => {
    expect(compareReleaseVersions('1.10.0', '1.9.0')).toBeGreaterThan(0);
    expect(compareReleaseVersions('1.8.0', '1.8.0')).toBe(0);
    expect(compareReleaseVersions('1.8.0', '2.0.0')).toBeLessThan(0);
    expect(isReleaseVersion('0.0.1')).toBe(true);
  });
});
