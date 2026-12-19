import { APIGatewayProxyHandler } from 'aws-lambda';
import { getAuthContext } from '../../lib/auth';
import { parseBody } from '../../lib/parseBody';
import { created, serverError } from '../../lib/response';
import {
  contractLabel,
  loadOpenCounterForGm,
  notifyPlayer,
  recordCounter,
  type CounterBody,
} from './contractShared';

/**
 * POST /contracts/{contractId}/counter-back (Moderator/Admin, CTR-03).
 *
 * A GM answers the player's counter with new terms. Same body, round limit and
 * checks as the player's counter (`recordCounter`): the counter moves to
 * `countered` and a new `offered` row waits on the player, one round further
 * along, with the calling GM as `offeredBy`. The player is told.
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  try {
    const lookup = await loadOpenCounterForGm(event);
    if (!lookup.ok) return lookup.response;
    const { contract, player } = lookup;

    const { data: body, error: parseError } = parseBody<CounterBody>(event);
    if (parseError) return parseError;

    const { sub } = getAuthContext(event);
    const result = await recordCounter(contract, body, {
      awaiting: 'player',
      offeredBy: sub ?? contract.offeredBy,
      counteredBy: sub,
    });
    if (!result.ok) return result.response;

    await notifyPlayer(
      player,
      result.counter,
      'contract_offer',
      `A GM answered your counter with new ${contractLabel(contract)} terms: ${result.changes.join(', ')}.`,
    );

    return created(result.counter);
  } catch (err) {
    console.error('Error countering back on a contract offer:', err);
    return serverError('Failed to counter the offer');
  }
};
