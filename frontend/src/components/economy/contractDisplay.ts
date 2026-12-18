import type { TFunction } from 'i18next';
import type { Contract, ContractType } from '../../services/api/contracts.api';
import { matchesLeft } from './offerForm';

/*
 * Wording for a contract's length and badge (ECO-12). Money never appears
 * here: the badge is public.
 */

interface ContractLength {
  type: ContractType;
  matchesTotal?: number;
  matchesPlayed: number;
  seasonId?: string;
}

/** "3 of 5 matches left" or "Through Season 4". */
export function contractLengthLabel(
  contract: ContractLength,
  seasonNames: ReadonlyMap<string, string>,
  t: TFunction,
): string {
  const left = matchesLeft(contract);
  if (left !== undefined) {
    return t('contracts.length.matches', {
      defaultValue: '{{left}} of {{total}} matches left',
      left,
      total: contract.matchesTotal,
    });
  }
  const season = contract.seasonId ? seasonNames.get(contract.seasonId) : undefined;
  return season
    ? t('contracts.length.season', { defaultValue: 'Through {{season}}', season })
    : t('contracts.length.seasonUnknown', 'Until the season ends');
}

/** Who put a round of a negotiation on the table (CTR-04). */
export type RoundProposer = 'gm' | 'player';

/**
 * Who proposed this round: a row waiting on the GM is the player's counter, a
 * row waiting on the player is the GM's. Rows that no longer say (older or
 * closed ones) fall back to the turn order: round 0 is the GM's first offer
 * and the sides then take turns.
 */
export function roundProposer(contract: Pick<Contract, 'awaiting' | 'round'>): RoundProposer {
  if (contract.awaiting === 'gm') return 'player';
  if (contract.awaiting === 'player') return 'gm';
  return (contract.round ?? 0) % 2 === 1 ? 'player' : 'gm';
}

/**
 * The negotiation an offer belongs to, first round first, found by following
 * `parentContractId` back through the player's contracts. A parent the list
 * doesn't hold ends the walk, as does a loop.
 */
export function negotiationRounds(offer: Contract, contracts: readonly Contract[]): Contract[] {
  const byId = new Map(contracts.map((contract) => [contract.contractId, contract]));
  const chain: Contract[] = [offer];
  const seen = new Set([offer.contractId]);
  let parentId = offer.parentContractId;
  while (parentId && !seen.has(parentId)) {
    const parent = byId.get(parentId);
    if (!parent) break;
    chain.push(parent);
    seen.add(parentId);
    parentId = parent.parentContractId;
  }
  return chain.reverse();
}

/** The public profile badge: "Season contract, through Season 4" or "Free agent". */
export function contractBadgeLabel(
  contract: ContractLength | null,
  seasonNames: ReadonlyMap<string, string>,
  t: TFunction,
): string {
  if (!contract) return t('contracts.badge.freeAgent', 'Free agent');
  const type = t(`contracts.types.${contract.type}`, contract.type);
  if (contract.type === 'season') {
    const season = contract.seasonId ? seasonNames.get(contract.seasonId) : undefined;
    return season
      ? t('contracts.badge.season', { defaultValue: '{{type}}, through {{season}}', type, season })
      : type;
  }
  return t('contracts.badge.matches', {
    defaultValue: '{{type}}, {{left}} of {{total}} matches left',
    type,
    left: matchesLeft(contract),
    total: contract.matchesTotal,
  });
}
