/**
 * Shared pieces of the contracts routes (ECO-04): the public contract view,
 * notification wording and the offer-owner lookup used by accept / decline.
 */
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { v4 as uuidv4 } from 'uuid';
import { getAuthContext } from '../../lib/auth';
import { createNotification, createNotifications, type NotificationType } from '../../lib/notifications';
import { wrestlerDisplayName } from '../../lib/playerDisplayName';
import {
  isOfferExpired,
  negotiationIdOf,
  offerAwaiting,
  offerRound,
  validateOffer,
  type ContractOfferInput,
} from '../../lib/policies/contracts';
import {
  buildContract,
  getRepositories,
  ConcurrencyError,
  type Contract,
  type ContractAwaiting,
  type Player,
} from '../../lib/repositories';
import { badRequest, conflict, errorWithDetails, forbidden, notFound, refused } from '../../lib/response';
import { listStaffUserIds } from '../../lib/staffUsers';

/** Longest GM note on an offer or a release. */
export const CONTRACT_NOTE_MAX_LENGTH = 500;

export const OFFER_EXPIRED_MESSAGE = 'This offer has expired';

export const AWAITING_GM_MESSAGE = 'This offer is waiting on a GM, not on you';

/**
 * A contract as the money-carrying reads (GET /contracts, GET /players/me/contracts)
 * return it (CTR-01): `round` is always set (0 for a first offer) and an open
 * offer always says who it is `awaiting`, so rows from before counter offers read
 * as a first offer waiting on the player. `parentContractId` is passed through
 * when the row has one.
 */
export function withOfferChain(contract: Contract): Contract {
  return {
    ...contract,
    round: offerRound(contract),
    ...(contract.status === 'offered' && { awaiting: offerAwaiting(contract) }),
  };
}

/**
 * What anyone may see of a contract: its kind, state and how it ends. Money
 * (pay, salary, bonus), the offering GM and notes stay with staff and the player.
 */
export interface PublicContract {
  contractId: string;
  playerId: string;
  type: Contract['type'];
  status: Contract['status'];
  matchesTotal?: number;
  matchesPlayed: number;
  seasonId?: string;
  startedAt?: string;
  endedAt?: string;
}

export function toPublicContract(contract: Contract): PublicContract {
  return {
    contractId: contract.contractId,
    playerId: contract.playerId,
    type: contract.type,
    status: contract.status,
    ...(contract.matchesTotal !== undefined && { matchesTotal: contract.matchesTotal }),
    matchesPlayed: contract.matchesPlayed,
    ...(contract.seasonId !== undefined && { seasonId: contract.seasonId }),
    ...(contract.startedAt !== undefined && { startedAt: contract.startedAt }),
    ...(contract.endedAt !== undefined && { endedAt: contract.endedAt }),
  };
}

const CONTRACT_TYPE_LABELS: Record<Contract['type'], string> = {
  tryout: 'tryout',
  matches: 'match',
  season: 'season',
};

export function contractLabel(contract: Pick<Contract, 'type'>): string {
  return `${CONTRACT_TYPE_LABELS[contract.type]} contract`;
}

/**
 * How a contract notice names the player: their wrestler with the nickname
 * (NICK-04), or their own name while they are on the Needs Wrestler placeholder.
 */
export function playerLabel(player: Pick<Player, 'name' | 'currentWrestler' | 'nickname'>): string {
  return wrestlerDisplayName(player).trim() || player.name;
}

/** One notification to the player's account. A player without an account gets none. */
export async function notifyPlayer(
  player: Pick<Player, 'userId'>,
  contract: Pick<Contract, 'contractId'>,
  type: NotificationType,
  message: string,
): Promise<void> {
  if (!player.userId) return;
  await createNotification({
    userId: player.userId,
    type,
    message,
    sourceId: contract.contractId,
    sourceType: 'contract',
  });
}

/** One notification to every Admin and Moderator. Never throws. */
export async function notifyStaff(
  contract: Pick<Contract, 'contractId'>,
  type: NotificationType,
  message: string,
): Promise<void> {
  const staffIds = await listStaffUserIds();
  await createNotifications(staffIds.map((userId) => ({
    userId,
    type,
    message,
    sourceId: contract.contractId,
    sourceType: 'contract' as const,
  })));
}

/**
 * Best-effort move of an overdue offer to `expired`, so a lazy check and the
 * hourly sweep agree. Returns true when this call made the change.
 */
export async function expireOffer(contract: Contract, now: Date = new Date()): Promise<boolean> {
  try {
    await getRepositories().contracts.update(contract.contractId, {
      status: 'expired',
      endedAt: now.toISOString(),
      endReason: 'offerExpired',
    }, 'offered');
    return true;
  } catch (err) {
    if (err instanceof ConcurrencyError) return false;
    throw err;
  }
}

export type OwnOfferLookup =
  | { ok: true; contract: Contract; player: Player }
  | { ok: false; response: APIGatewayProxyResult };

/** How `loadOwnOpenOffer` answers an offer that is waiting on the GM or has expired. */
export interface OwnOfferRefusals {
  awaitingGm: () => APIGatewayProxyResult;
  expired: () => APIGatewayProxyResult;
}

/** Accept and decline: `AWAITING_GM` and a plain 409 for an expired offer. */
const ANSWER_REFUSALS: OwnOfferRefusals = {
  awaitingGm: () => refused(409, 'AWAITING_GM', AWAITING_GM_MESSAGE),
  expired: () => conflict(OFFER_EXPIRED_MESSAGE),
};

/**
 * The offer named in the path, if the caller is the player it was made to and
 * it is still open. An offer past its expiry is expired on the spot. An offer
 * waiting on the GM (the player's own counter, CTR-01) is refused with 409
 * `AWAITING_GM`. `refusals` lets a route (the counter, CTR-02) answer those
 * two cases with its own codes.
 */
export async function loadOwnOpenOffer(
  event: APIGatewayProxyEvent,
  refusals: OwnOfferRefusals = ANSWER_REFUSALS,
): Promise<OwnOfferLookup> {
  const contractId = event.pathParameters?.contractId;
  if (!contractId) return { ok: false, response: notFound('Contract not found') };

  const { contracts, roster: { players } } = getRepositories();
  const contract = await contracts.findById(contractId);
  if (!contract) return { ok: false, response: notFound('Contract not found') };

  const player = await players.findById(contract.playerId);
  const { sub } = getAuthContext(event);
  if (!player || !sub || player.userId !== sub) {
    return { ok: false, response: forbidden('Only the player this offer was made to can answer it') };
  }

  if (contract.status !== 'offered') {
    return { ok: false, response: conflict(`This offer is ${contract.status}`) };
  }
  if (offerAwaiting(contract) === 'gm') {
    return { ok: false, response: refusals.awaitingGm() };
  }
  if (isOfferExpired(contract)) {
    await expireOffer(contract);
    return { ok: false, response: refusals.expired() };
  }
  return { ok: true, contract, player };
}

/** Reads an optional note: a trimmed string up to the limit, or an error message. */
export function readNote(value: unknown, required: boolean): { note?: string; error?: string } {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    return required ? { error: 'note is required' } : {};
  }
  if (typeof value !== 'string') return { error: 'note must be a string' };
  if (value.length > CONTRACT_NOTE_MAX_LENGTH) {
    return { error: `note must be at most ${CONTRACT_NOTE_MAX_LENGTH} characters` };
  }
  return { note: value.trim() };
}

// ─── Opening an offer the GM has to answer (CTR-03) ───────────────────

export const AWAITING_PLAYER_MESSAGE = 'This offer is waiting on the player, not on a GM';

export type GmOfferLookup =
  | { ok: true; contract: Contract; player: Player }
  | { ok: false; response: APIGatewayProxyResult };

/**
 * The offer named in the path, if it is still open and waiting on a GM (the
 * player's counter, CTR-02). The route's role check has already made the caller
 * staff. An offer waiting on the player is refused with 409 `AWAITING_PLAYER`;
 * one past its expiry is expired on the spot and refused with 409 `EXPIRED`.
 */
export async function loadOpenCounterForGm(event: APIGatewayProxyEvent): Promise<GmOfferLookup> {
  const contractId = event.pathParameters?.contractId;
  if (!contractId) return { ok: false, response: notFound('Contract not found') };

  const { contracts, roster: { players } } = getRepositories();
  const contract = await contracts.findById(contractId);
  if (!contract) return { ok: false, response: notFound('Contract not found') };

  if (contract.status !== 'offered') {
    return { ok: false, response: conflict(`This offer is ${contract.status}`) };
  }
  if (offerAwaiting(contract) !== 'gm') {
    return { ok: false, response: refused(409, 'AWAITING_PLAYER', AWAITING_PLAYER_MESSAGE) };
  }
  if (isOfferExpired(contract)) {
    await expireOffer(contract);
    return { ok: false, response: refused(409, 'EXPIRED', OFFER_EXPIRED_MESSAGE) };
  }

  const player = await players.findById(contract.playerId);
  if (!player) return { ok: false, response: notFound('Player not found') };
  return { ok: true, contract, player };
}

// ─── Accepting an offer (ECO-04, CTR-03) ──────────────────────────────

export type ActivationResult =
  | { ok: true; contract: Contract | null; withdrawnOfferIds: string[] }
  | { ok: false; reason: 'seasonEnded' | 'alreadyUnderContract' | 'offersChanged' };

export const SEASON_ENDED_MESSAGE = 'The season this contract was for is no longer active';

/**
 * The accept transaction, shared by the player's accept and the GM's
 * accept-counter. The caller has already checked that the player has no active
 * contract. One transaction: the contract becomes active, `player.activeContractId`
 * is set only if the player has none (`attribute_not_exists`), and every other
 * open offer to the player is withdrawn. Any of those guards failing rolls the
 * whole thing back; the result says why so each route can word its own 409.
 */
export async function activateContract(contract: Contract, now: Date = new Date()): Promise<ActivationResult> {
  const repos = getRepositories();
  if (contract.type === 'season') {
    const activeSeason = await repos.season.seasons.findActive();
    if (activeSeason?.seasonId !== contract.seasonId) return { ok: false, reason: 'seasonEnded' };
  }

  const otherOffers = (await repos.contracts.listByPlayer(contract.playerId))
    .filter((other) => other.status === 'offered' && other.contractId !== contract.contractId);
  const nowIso = now.toISOString();

  try {
    await repos.runInTransaction(async (tx) => {
      tx.updateContract(contract.contractId, { status: 'active', startedAt: nowIso }, 'offered');
      tx.setPlayerActiveContract(contract.playerId, contract.contractId);
      for (const other of otherOffers) {
        tx.updateContract(other.contractId, {
          status: 'withdrawn',
          endedAt: nowIso,
          endReason: 'otherOfferAccepted',
        }, 'offered');
      }
    });
  } catch (err) {
    if (!(err instanceof ConcurrencyError)) throw err;
    const current = await repos.roster.players.findById(contract.playerId);
    if (current?.activeContractId) return { ok: false, reason: 'alreadyUnderContract' };
    return { ok: false, reason: 'offersChanged' };
  }

  return {
    ok: true,
    contract: await repos.contracts.findById(contract.contractId),
    withdrawnOfferIds: otherOffers.map((other) => other.contractId),
  };
}

// ─── Countering an offer (CTR-02, CTR-03) ─────────────────────────────

export const ROUND_LIMIT_MESSAGE = 'This negotiation has used all its counter rounds';
export const NO_CHANGE_MESSAGE = 'A counter offer has to change at least one term';

export interface CounterBody {
  perMatchPay?: unknown;
  weeklySalary?: unknown;
  winBonus?: unknown;
  matchesTotal?: unknown;
  note?: unknown;
}

/** The terms a counter can change, with how a notice names them. */
const COUNTER_TERMS = [
  ['perMatchPay', 'per-match pay'],
  ['weeklySalary', 'weekly salary'],
  ['winBonus', 'win bonus'],
  ['matchesTotal', 'matches'],
] as const;

type CounterTerm = (typeof COUNTER_TERMS)[number][0];

/**
 * The offer's terms with the counter's changes laid over them. A term the body
 * leaves out is copied from the offer; `validateOffer` then checks the result,
 * so a non-number term is refused there rather than silently replaced.
 */
export function resolveCounterInput(body: CounterBody, offer: Contract): ContractOfferInput {
  const pick = (term: CounterTerm): number | undefined =>
    (body[term] === undefined ? offer[term] : body[term] as number);
  const input: ContractOfferInput = {
    playerId: offer.playerId,
    type: offer.type,
    perMatchPay: pick('perMatchPay') as number,
    weeklySalary: pick('weeklySalary') as number,
    winBonus: pick('winBonus') as number,
  };
  const matchesTotal = pick('matchesTotal');
  if (matchesTotal !== undefined) input.matchesTotal = matchesTotal;
  if (offer.seasonId !== undefined) input.seasonId = offer.seasonId;
  return input;
}

/** Each term the counter changes, as "per-match pay 300 → 400". Empty when nothing changed. */
export function describeCounterChanges(offer: Contract, input: ContractOfferInput): string[] {
  return COUNTER_TERMS
    .filter(([term]) => input[term] !== offer[term])
    .map(([term, label]) => `${label} ${offer[term] ?? 'none'} → ${input[term] ?? 'none'}`);
}

export type CounterResult =
  | { ok: true; counter: Contract; changes: string[] }
  | { ok: false; response: APIGatewayProxyResult };

export interface CounterSide {
  /** Who the new row is waiting on. */
  awaiting: ContractAwaiting;
  /** `offeredBy` on the new row. */
  offeredBy: string;
  /** `counteredBy` on the offer being answered: the caller's sub. */
  counteredBy?: string;
}

/**
 * Answers an open offer with a counter, for either side. Checks the note, the
 * round limit (409 `ROUND_LIMIT`), that at least one term changes (409
 * `NO_CHANGE`) and the offer rules (400). Then one transaction moves the offer
 * to `countered` (only while it is still `offered`) and creates the counter: a
 * new `offered` row one round further along the same negotiation, with a fresh
 * expiry. Nothing is written when any check fails.
 */
export async function recordCounter(offer: Contract, body: CounterBody, side: CounterSide): Promise<CounterResult> {
  const { note, error: noteError } = readNote(body.note, false);
  if (noteError) return { ok: false, response: badRequest(noteError) };

  const repos = getRepositories();
  const [settings, activeSeason] = await Promise.all([
    repos.user.siteConfig.getEconomySettings(),
    repos.season.seasons.findActive(),
  ]);

  const round = offerRound(offer);
  if (round >= settings.maxCounterRounds) {
    return { ok: false, response: refused(409, 'ROUND_LIMIT', ROUND_LIMIT_MESSAGE) };
  }

  const input = resolveCounterInput(body, offer);
  const changes = describeCounterChanges(offer, input);
  if (changes.length === 0) return { ok: false, response: refused(409, 'NO_CHANGE', NO_CHANGE_MESSAGE) };
  if (note !== undefined) input.note = note;

  const now = new Date();
  const validation = validateOffer(input, settings, { activeSeasonId: activeSeason?.seasonId, now });
  if (!validation.ok) {
    return {
      ok: false,
      response: errorWithDetails(400, 'The counter offer is not valid', { errors: validation.errors }),
    };
  }

  const nowIso = now.toISOString();
  const counter = buildContract(uuidv4(), {
    ...validation.offer,
    offeredBy: side.offeredBy,
    awaiting: side.awaiting,
    parentContractId: offer.contractId,
    negotiationId: negotiationIdOf(offer),
    round: round + 1,
  }, nowIso);

  try {
    await repos.runInTransaction(async (tx) => {
      tx.updateContract(offer.contractId, {
        status: 'countered',
        endedAt: nowIso,
        endReason: 'countered',
        counteredBy: side.counteredBy,
      }, 'offered');
      tx.createContract(counter);
    });
  } catch (err) {
    if (err instanceof ConcurrencyError) return { ok: false, response: conflict('This offer is no longer open') };
    throw err;
  }

  return { ok: true, counter, changes };
}
