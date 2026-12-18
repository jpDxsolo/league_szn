import { APIGatewayProxyHandler } from 'aws-lambda';
import { conflict, serverError, success } from '../../lib/response';
import {
  SEASON_ENDED_MESSAGE,
  activateContract,
  contractLabel,
  loadOwnOpenOffer,
  notifyStaff,
  playerLabel,
} from './contractShared';

export const ALREADY_UNDER_CONTRACT_MESSAGE = 'You already have an active contract';

/**
 * POST /contracts/{contractId}/accept (the player the offer was made to).
 *
 * `activateContract` runs the accept transaction: the contract becomes active,
 * `player.activeContractId` is set only if the player has none, and every other
 * open offer to the player is withdrawn. Any of those guards failing rolls the
 * whole thing back and answers 409.
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  try {
    const lookup = await loadOwnOpenOffer(event);
    if (!lookup.ok) return lookup.response;
    const { contract, player } = lookup;

    if (player.activeContractId) return conflict(ALREADY_UNDER_CONTRACT_MESSAGE);

    const result = await activateContract(contract);
    if (!result.ok) {
      if (result.reason === 'seasonEnded') return conflict(SEASON_ENDED_MESSAGE);
      if (result.reason === 'alreadyUnderContract') return conflict(ALREADY_UNDER_CONTRACT_MESSAGE);
      return conflict('Your offers changed while saving. Reload and try again.');
    }

    await notifyStaff(
      contract,
      'contract_offer_accepted',
      `${playerLabel(player)} accepted a ${contractLabel(contract)} offer.`,
    );

    return success({
      contract: result.contract,
      withdrawnOfferIds: result.withdrawnOfferIds,
    });
  } catch (err) {
    console.error('Error accepting contract offer:', err);
    return serverError('Failed to accept the offer');
  }
};
