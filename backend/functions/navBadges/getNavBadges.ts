import { APIGatewayProxyHandler } from 'aws-lambda';
import { getAuthContext } from '../../lib/auth';
import { getRepositories } from '../../lib/repositories';
import { serverError, success, unauthorized } from '../../lib/response';
import { toNavBadgesResponse } from './navBadgesView';

/** GET /me/nav-badges (BDG-04, BDG-11): the caller's own badge state. */
export const handler: APIGatewayProxyHandler = async (event) => {
  const { sub } = getAuthContext(event);
  if (!sub) return unauthorized('Sign in to see menu badges');
  try {
    const state = await getRepositories().navBadges.get(sub);
    return success(toNavBadgesResponse(state));
  } catch (err) {
    console.error('Error loading nav badges:', err);
    return serverError('Failed to load menu badges');
  }
};
