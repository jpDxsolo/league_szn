import { APIGatewayProxyHandler } from 'aws-lambda';
import { getAuthContext } from '../../lib/auth';
import { parseBody } from '../../lib/parseBody';
import { compareReleaseVersions, getRepositories, isReleaseVersion } from '../../lib/repositories';
import { badRequest, serverError, success, unauthorized } from '../../lib/response';
import { toNavBadgesResponse } from './navBadgesView';

interface MarkSeenBody {
  key?: unknown;
  version?: unknown;
}

/**
 * POST /me/nav-badges/seen (BDG-04, BDG-11): `{ key: 'patchNotes', version }`
 * records that the caller has seen that release. An older version than the one
 * stored (a tab left open on an old build) changes nothing, so a badge never
 * comes back for releases already read.
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  const { sub } = getAuthContext(event);
  if (!sub) return unauthorized('Sign in to clear menu badges');
  const { data: body, error } = parseBody<MarkSeenBody>(event);
  if (error) return error;
  if (body.key !== 'patchNotes') return badRequest("key must be 'patchNotes'");
  if (!isReleaseVersion(body.version)) return badRequest('version must be MAJOR.MINOR.PATCH, like 1.8.0');

  try {
    const { navBadges } = getRepositories();
    const current = await navBadges.get(sub);
    const stored = current?.patchNotes?.version;
    if (stored !== undefined && isReleaseVersion(stored) && compareReleaseVersions(body.version, stored) <= 0) {
      return success(toNavBadgesResponse(current));
    }
    const now = new Date().toISOString();
    await navBadges.putSection(sub, 'patchNotes', { version: body.version, seenAt: now }, now);
    return success(toNavBadgesResponse(await navBadges.get(sub)));
  } catch (err) {
    console.error('Error marking nav badge seen:', err);
    return serverError('Failed to clear the menu badge');
  }
};
