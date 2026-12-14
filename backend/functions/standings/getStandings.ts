import { APIGatewayProxyHandler } from 'aws-lambda';
import { success, serverError } from '../../lib/response';
import { getVerifiedCaller } from '../../lib/optionalCaller';
import { rejectOverlongQuery } from '../../lib/router';
import { computeStandings } from '../../lib/standings/computeStandings';

export const handler: APIGatewayProxyHandler = rejectOverlongQuery(async (event) => {
  try {
    const seasonId = event.queryStringParameters?.seasonId;
    return success(await computeStandings({ seasonId, caller: getVerifiedCaller(event) }));
  } catch (err) {
    console.error('Error fetching standings:', err);
    return serverError('Failed to fetch standings');
  }
});
