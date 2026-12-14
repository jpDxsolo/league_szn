import { APIGatewayProxyHandler } from 'aws-lambda';
import { getAuthContext } from '../../lib/auth';
import { parseBody } from '../../lib/parseBody';
import { compareReleaseVersions, getRepositories, isReleaseVersion } from '../../lib/repositories';
import { badRequest, serverError, success, unauthorized } from '../../lib/response';
import { buildNavBadges, markPlayerSectionSeen } from './buildNavBadges';
import { NAV_BADGE_SEEN_KEYS, type NavBadgeSeenKey } from './navBadgesView';

interface MarkSeenBody {
  key?: unknown;
  version?: unknown;
}

/** Moves the seen release forward only, never back. */
async function markPatchNotesSeen(userId: string, version: string): Promise<void> {
  const { navBadges } = getRepositories();
  const stored = (await navBadges.get(userId))?.patchNotes?.version;
  if (stored !== undefined && isReleaseVersion(stored) && compareReleaseVersions(version, stored) <= 0) return;
  const now = new Date().toISOString();
  await navBadges.putSection(userId, 'patchNotes', { version, seenAt: now }, now);
}

const isSeenKey = (value: unknown): value is NavBadgeSeenKey =>
  typeof value === 'string' && (NAV_BADGE_SEEN_KEYS as readonly string[]).includes(value);

/**
 * POST /me/nav-badges/seen (BDG-04, BDG-11). Returns the fresh badges, same as GET.
 * - `{ key: 'patchNotes', version }` records that the caller has seen that
 *   release. An older version than the one stored (a tab left open on an old
 *   build) changes nothing, so a badge never comes back for releases already read.
 * - `{ key: 'standings' | 'contenders' | 'awards' | 'shop' }` stores what the
 *   player sees there now, which clears that badge. A caller without a player
 *   (or with the feature off) gets the badges back unchanged.
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  const caller = getAuthContext(event);
  const { sub } = caller;
  if (!sub) return unauthorized('Sign in to clear menu badges');
  const { data: body, error } = parseBody<MarkSeenBody>(event);
  if (error) return error;
  if (!isSeenKey(body.key)) return badRequest(`key must be one of ${NAV_BADGE_SEEN_KEYS.join(', ')}`);
  const { key, version } = body;
  if (key === 'patchNotes' && !isReleaseVersion(version)) {
    return badRequest('version must be MAJOR.MINOR.PATCH, like 1.8.0');
  }

  try {
    if (key !== 'patchNotes') {
      await markPlayerSectionSeen(caller, key);
    } else if (isReleaseVersion(version)) {
      await markPatchNotesSeen(sub, version);
    }
    return success(await buildNavBadges(caller));
  } catch (err) {
    console.error('Error marking nav badge seen:', err);
    return serverError('Failed to clear the menu badge');
  }
};
