import { APIGatewayProxyHandler } from 'aws-lambda';
import { getAuthContext } from '../../lib/auth';
import { parseBody } from '../../lib/parseBody';
import { created, refused, serverError } from '../../lib/response';
import {
  OFFER_EXPIRED_MESSAGE,
  contractLabel,
  loadOwnOpenOffer,
  notifyStaff,
  playerLabel,
  recordCounter,
  type CounterBody,
} from './contractShared';

export const NOT_AWAITING_YOU_MESSAGE = 'This offer is waiting on a GM, so you cannot counter it';

/**
 * POST /contracts/{contractId}/counter (the player the offer was made to, CTR-02).
 *
 * The player answers an open offer that is waiting on them with their own
 * terms. `recordCounter` moves the offer to `countered` and creates the counter
 * waiting on the GM, one round further along the same negotiation. The GM who
 * made the first offer stays `offeredBy`; the player is recorded as
 * `counteredBy` on the offer they answered.
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  try {
    const lookup = await loadOwnOpenOffer(event, {
      awaitingGm: () => refused(409, 'NOT_AWAITING_YOU', NOT_AWAITING_YOU_MESSAGE),
      expired: () => refused(409, 'EXPIRED', OFFER_EXPIRED_MESSAGE),
    });
    if (!lookup.ok) return lookup.response;
    const { contract, player } = lookup;

    const { data: body, error: parseError } = parseBody<CounterBody>(event);
    if (parseError) return parseError;

    const { sub } = getAuthContext(event);
    const result = await recordCounter(contract, body, {
      awaiting: 'gm',
      offeredBy: contract.offeredBy,
      counteredBy: sub,
    });
    if (!result.ok) return result.response;

    await notifyStaff(
      result.counter,
      'contract_offer_countered',
      `${playerLabel(player)} countered a ${contractLabel(contract)} offer: ${result.changes.join(', ')}.`,
    );

    return created(result.counter);
  } catch (err) {
    console.error('Error countering contract offer:', err);
    return serverError('Failed to counter the offer');
  }
};
