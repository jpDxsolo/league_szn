import { APIGatewayProxyHandler } from 'aws-lambda';
import { getAuthContext } from '../../lib/auth';
import { serverError, success, unauthorized } from '../../lib/response';
import { buildNavBadges } from './buildNavBadges';

/**
 * GET /me/nav-badges (BDG-04, BDG-11): the caller's own badges. Sections seen
 * for the first time are stored as the baseline, so they badge from the next call.
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  const caller = getAuthContext(event);
  if (!caller.sub) return unauthorized('Sign in to see menu badges');
  try {
    return success(await buildNavBadges(caller));
  } catch (err) {
    console.error('Error loading nav badges:', err);
    return serverError('Failed to load menu badges');
  }
};
