import { getRepositories, type Contract, type Player } from '../../../lib/repositories';
import { negotiationIdOf, offerRound } from '../../../lib/policies/contracts';
import { contractExpiry, offerBuckets, recentlyEnded, type BucketedOffer } from '../../../lib/policies/gmDashboard';
import { toDashboardPlayer, type DashboardContext } from '../context';
import type {
  GmDashboardContracts,
  GmDashboardEndedContract,
  GmDashboardEndedStatus,
  GmDashboardExpiringContract,
  GmDashboardOffer,
  GmDashboardOfferTerms,
} from '../types';

function toTerms(contract: Contract): GmDashboardOfferTerms {
  return {
    contractId: contract.contractId,
    type: contract.type,
    ...(contract.matchesTotal !== undefined && { matchesTotal: contract.matchesTotal }),
    perMatchPay: contract.perMatchPay,
    weeklySalary: contract.weeklySalary,
    winBonus: contract.winBonus,
  };
}

function toOffer(
  offer: BucketedOffer<Contract>,
  player: Player,
  previous: Contract | undefined,
): GmDashboardOffer {
  return {
    ...toTerms(offer),
    negotiationId: negotiationIdOf(offer),
    player: toDashboardPlayer(player),
    ...(offer.seasonId !== undefined && { seasonId: offer.seasonId }),
    offeredAt: offer.offeredAt,
    offerExpiresAt: offer.offerExpiresAt,
    expiresSoon: offer.expiresSoon,
    round: offerRound(offer),
    ...(offer.note !== undefined && { note: offer.note }),
    ...(previous && { previousOffer: toTerms(previous) }),
  };
}

/** Fewest matches left first, then soonest season end. */
function compareExpiring(a: GmDashboardExpiringContract, b: GmDashboardExpiringContract): number {
  const aMatches = a.matchesLeft ?? Number.POSITIVE_INFINITY;
  const bMatches = b.matchesLeft ?? Number.POSITIVE_INFINITY;
  if (aMatches !== bMatches) return aMatches - bMatches;
  return (a.seasonEndsAt ?? '').localeCompare(b.seasonEndsAt ?? '');
}

/** Offers waiting on someone, contracts running out, and contracts that just ended (economy). */
export async function buildContractsSection(ctx: DashboardContext): Promise<GmDashboardContracts> {
  const [contracts, playersById, activeSeason] = await Promise.all([
    getRepositories().contracts.list(),
    ctx.playersById(),
    ctx.activeSeason(),
  ]);
  const byId = new Map(contracts.map((contract) => [contract.contractId, contract]));
  // A contract for a player who is gone (deleted) is nothing a GM can act on.
  const withPlayer = contracts.filter((contract) => playersById.has(contract.playerId));
  const playerOf = (contract: Pick<Contract, 'playerId'>): Player => playersById.get(contract.playerId) as Player;

  const buckets = offerBuckets(withPlayer, ctx.now);
  const waitingOnGm = buckets.waitingOnGm.map((offer) =>
    toOffer(offer, playerOf(offer), offer.parentContractId ? byId.get(offer.parentContractId) : undefined));
  const waitingOnPlayer = buckets.waitingOnPlayer.map((offer) => toOffer(offer, playerOf(offer), undefined));

  const expiringSoon: GmDashboardExpiringContract[] = [];
  for (const contract of withPlayer) {
    const expiry = contractExpiry(contract, activeSeason, ctx.now);
    if (!expiry.expiringSoon) continue;
    expiringSoon.push({
      contractId: contract.contractId,
      player: toDashboardPlayer(playerOf(contract)),
      type: contract.type,
      ...(expiry.matchesLeft !== undefined && { matchesLeft: expiry.matchesLeft }),
      ...(contract.matchesTotal !== undefined && { matchesTotal: contract.matchesTotal }),
      ...(expiry.seasonEndsAt !== undefined && { seasonEndsAt: expiry.seasonEndsAt }),
    });
  }
  expiringSoon.sort(compareExpiring);

  const ended: GmDashboardEndedContract[] = recentlyEnded(withPlayer, [...playersById.values()], ctx.now)
    .map((contract) => ({
      contractId: contract.contractId,
      player: toDashboardPlayer(playerOf(contract)),
      type: contract.type,
      status: contract.status as GmDashboardEndedStatus,
      ...(contract.endReason !== undefined && { endReason: contract.endReason }),
      endedAt: contract.endedAt as string,
    }));

  return { waitingOnGm, waitingOnPlayer, expiringSoon, recentlyEnded: ended };
}
