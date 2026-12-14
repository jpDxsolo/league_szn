import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { APIGatewayProxyEvent } from 'aws-lambda';

vi.mock('../../../lib/authenticate', async () => {
  const { fakeAuthenticate } = await import('../../__tests__/visibilityTestHelpers');
  return { authenticate: fakeAuthenticate };
});

import { buildInMemoryRepositories } from '../../../lib/repositories/inMemory';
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

beforeEach(() => {
  repos = buildInMemoryRepositories();
  setRepositoriesForTesting(repos);
});

afterEach(() => {
  resetRepositoriesForTesting();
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
    expect(res.body).toEqual({ patchNotesSeen: '1.8.0' });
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
    expect((await getBadges(MODERATOR)).body).toEqual({});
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
    const res = await markSeen({ key: 'standings', version: '1.8.0' });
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

describe('release versions', () => {
  it('compares numerically, not as text', () => {
    expect(compareReleaseVersions('1.10.0', '1.9.0')).toBeGreaterThan(0);
    expect(compareReleaseVersions('1.8.0', '1.8.0')).toBe(0);
    expect(compareReleaseVersions('1.8.0', '2.0.0')).toBeLessThan(0);
    expect(isReleaseVersion('0.0.1')).toBe(true);
  });
});
