import { APIGatewayProxyHandler } from 'aws-lambda';
import { CONTRACT_AWAITING, CONTRACT_STATUSES, CONTRACT_TYPES, offerAwaiting } from '../../lib/policies/contracts';
import {
  getRepositories,
  type Contract,
  type ContractAwaiting,
  type ContractStatus,
  type ContractType,
} from '../../lib/repositories';
import { badRequest, serverError, success } from '../../lib/response';
import { withOfferChain } from './contractShared';

/**
 * GET /contracts?status=&playerId=&type=&awaiting= (Moderator/Admin): contracts
 * and offers with their money, newest first. Every filter is optional.
 * `awaiting` (CTR-01) keeps only open offers waiting on that side, so
 * `?awaiting=gm` is the counters staff still have to answer. Every row carries
 * its counter `round`, and each open offer says who it is `awaiting`.
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  try {
    const { status, playerId, type, awaiting } = event.queryStringParameters ?? {};
    if (status !== undefined && !(CONTRACT_STATUSES as readonly string[]).includes(status)) {
      return badRequest(`status must be one of ${CONTRACT_STATUSES.join(', ')}`);
    }
    if (type !== undefined && !(CONTRACT_TYPES as readonly string[]).includes(type)) {
      return badRequest(`type must be one of ${CONTRACT_TYPES.join(', ')}`);
    }
    if (awaiting !== undefined && !(CONTRACT_AWAITING as readonly string[]).includes(awaiting)) {
      return badRequest(`awaiting must be one of ${CONTRACT_AWAITING.join(', ')}`);
    }
    const statusFilter = status as ContractStatus | undefined;
    const typeFilter = type as ContractType | undefined;
    const awaitingFilter = awaiting as ContractAwaiting | undefined;
    const matchesAwaiting = (contract: Contract) => awaitingFilter === undefined
      || (contract.status === 'offered' && offerAwaiting(contract) === awaitingFilter);

    const { contracts } = getRepositories();
    const rows = playerId
      ? (await contracts.listByPlayer(playerId)).filter((contract) =>
        (statusFilter === undefined || contract.status === statusFilter)
        && (typeFilter === undefined || contract.type === typeFilter))
      : await contracts.list({ status: statusFilter, type: typeFilter });
    return success(rows.filter(matchesAwaiting).map(withOfferChain));
  } catch (err) {
    console.error('Error listing contracts:', err);
    return serverError('Failed to list contracts');
  }
};
