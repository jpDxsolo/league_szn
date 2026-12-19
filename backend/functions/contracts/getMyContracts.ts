import { APIGatewayProxyHandler } from 'aws-lambda';
import { getAuthContext } from '../../lib/auth';
import { isOfferExpired } from '../../lib/policies/contracts';
import { getRepositories, type Contract } from '../../lib/repositories';
import { notFound, serverError, success } from '../../lib/response';
import { withOfferChain } from './contractShared';

export interface MyContractsResponse {
  playerId: string;
  /** Cached ledger balance; missing on the player row means 0. */
  balance: number;
  activeContract: Contract | null;
  /** Offers still open, soonest to expire first. */
  offers: Contract[];
  /** Everything else, newest first. */
  pastContracts: Contract[];
  /**
   * Counter offers allowed per negotiation, from the same economy settings
   * the counter routes check for `ROUND_LIMIT`. 0 means counters are off.
   */
  maxCounterRounds: number;
}

/**
 * GET /players/me/contracts (the signed-in player): their contract, open
 * offers and history, with the money. An offer past its expiry that the
 * hourly sweep hasn't reached yet is listed as expired. Every row carries its
 * counter `round`, and each open offer says who it is `awaiting` (CTR-01).
 * `maxCounterRounds` lets the page hide Counter at the limit (CTR-04).
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  try {
    const { sub } = getAuthContext(event);
    const { roster: { players }, contracts, user: { siteConfig } } = getRepositories();
    const player = sub ? await players.findByUserId(sub) : null;
    if (!player) return notFound('No player profile found for this user');

    const now = new Date();
    const [all, settings] = await Promise.all([
      contracts.listByPlayer(player.playerId),
      siteConfig.getEconomySettings(),
    ]);
    const shown = all.map((contract): Contract => withOfferChain(isOfferExpired(contract, now)
      ? { ...contract, status: 'expired', endReason: 'offerExpired' }
      : contract));

    const response: MyContractsResponse = {
      playerId: player.playerId,
      balance: player.balance ?? 0,
      activeContract: shown.find((contract) => contract.status === 'active') ?? null,
      offers: shown
        .filter((contract) => contract.status === 'offered')
        .sort((a, b) => a.offerExpiresAt.localeCompare(b.offerExpiresAt)),
      pastContracts: shown.filter((contract) => contract.status !== 'active' && contract.status !== 'offered'),
      maxCounterRounds: settings.maxCounterRounds,
    };
    return success(response);
  } catch (err) {
    console.error('Error fetching own contracts:', err);
    return serverError('Failed to fetch contracts');
  }
};
