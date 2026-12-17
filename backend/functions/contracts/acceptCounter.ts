import { APIGatewayProxyHandler } from 'aws-lambda';
import { conflict, serverError, success } from '../../lib/response';
import {
  SEASON_ENDED_MESSAGE,
  activateContract,
  contractLabel,
  loadOpenCounterForGm,
  notifyPlayer,
} from './contractShared';

export const PLAYER_UNDER_CONTRACT_MESSAGE = 'This player already has an active contract';

/**
 * POST /contracts/{contractId}/accept-counter (Moderator/Admin, CTR-03).
 *
 * A GM accepts the player's counter: the offer must be open and waiting on a
 * GM. It runs the same transaction as the player's accept (`activateContract`),
 * so the player's other open offers are withdrawn and a player who meanwhile
 * signed elsewhere is refused with 409. The player is told.
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  try {
    const lookup = await loadOpenCounterForGm(event);
    if (!lookup.ok) return lookup.response;
    const { contract, player } = lookup;

    if (player.activeContractId) return conflict(PLAYER_UNDER_CONTRACT_MESSAGE);

    const result = await activateContract(contract);
    if (!result.ok) {
      if (result.reason === 'seasonEnded') return conflict(SEASON_ENDED_MESSAGE);
      if (result.reason === 'alreadyUnderContract') return conflict(PLAYER_UNDER_CONTRACT_MESSAGE);
      return conflict("The player's offers changed while saving. Reload and try again.");
    }

    await notifyPlayer(
      player,
      contract,
      'contract_counter_accepted',
      `A GM accepted your counter offer. Your ${contractLabel(contract)} is now active.`,
    );

    return success({
      contract: result.contract,
      withdrawnOfferIds: result.withdrawnOfferIds,
    });
  } catch (err) {
    console.error('Error accepting counter offer:', err);
    return serverError('Failed to accept the counter offer');
  }
};
