import { APIGatewayProxyHandler } from 'aws-lambda';
import { offerAwaiting } from '../../lib/policies/contracts';
import { getRepositories, ConcurrencyError } from '../../lib/repositories';
import { conflict, notFound, serverError, success } from '../../lib/response';
import { contractLabel, notifyPlayer } from './contractShared';

/**
 * POST /contracts/{contractId}/withdraw (Moderator/Admin): take back an open
 * offer. Any `offered` row in a negotiation can be withdrawn, whichever side it
 * is waiting on (CTR-03), so a GM can also close the player's counter. The
 * player is told.
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  try {
    const contractId = event.pathParameters?.contractId;
    if (!contractId) return notFound('Contract not found');

    const { contracts, roster: { players } } = getRepositories();
    const contract = await contracts.findById(contractId);
    if (!contract) return notFound('Contract not found');
    if (contract.status !== 'offered') {
      return conflict(`Only an open offer can be withdrawn; this one is ${contract.status}`);
    }

    let withdrawn;
    try {
      withdrawn = await contracts.update(contractId, {
        status: 'withdrawn',
        endedAt: new Date().toISOString(),
        endReason: 'offerWithdrawn',
      }, 'offered');
    } catch (err) {
      if (err instanceof ConcurrencyError) return conflict('This offer is no longer open');
      throw err;
    }

    const player = await players.findById(contract.playerId);
    if (player) {
      const label = contractLabel(contract);
      await notifyPlayer(
        player,
        contract,
        'contract_offer_withdrawn',
        offerAwaiting(contract) === 'gm'
          ? `A GM closed the negotiation on your ${label} counter offer.`
          : `A GM withdrew a ${label} offer.`,
      );
    }

    return success(withdrawn);
  } catch (err) {
    console.error('Error withdrawing contract offer:', err);
    return serverError('Failed to withdraw the offer');
  }
};
