import { APIGatewayProxyHandler } from 'aws-lambda';
import { v4 as uuidv4 } from 'uuid';
import { getAuthContext } from '../../lib/auth';
import { parseBody } from '../../lib/parseBody';
import {
  negotiationIdOf,
  offerRound,
  validateOffer,
  type ContractOfferInput,
} from '../../lib/policies/contracts';
import { buildContract, getRepositories, ConcurrencyError, type Contract } from '../../lib/repositories';
import {
  badRequest,
  conflict,
  created,
  errorWithDetails,
  refused,
  serverError,
} from '../../lib/response';
import {
  OFFER_EXPIRED_MESSAGE,
  contractLabel,
  loadOwnOpenOffer,
  notifyStaff,
  playerLabel,
  readNote,
} from './contractShared';

export const NOT_AWAITING_YOU_MESSAGE = 'This offer is waiting on a GM, so you cannot counter it';
export const ROUND_LIMIT_MESSAGE = 'This negotiation has used all its counter rounds';
export const NO_CHANGE_MESSAGE = 'A counter offer has to change at least one term';

interface CounterBody {
  perMatchPay?: unknown;
  weeklySalary?: unknown;
  winBonus?: unknown;
  matchesTotal?: unknown;
  note?: unknown;
}

/** The terms a counter can change, with how the staff notice names them. */
const COUNTER_TERMS = [
  ['perMatchPay', 'per-match pay'],
  ['weeklySalary', 'weekly salary'],
  ['winBonus', 'win bonus'],
  ['matchesTotal', 'matches'],
] as const;

type CounterTerm = (typeof COUNTER_TERMS)[number][0];

/**
 * The offer's terms with the player's changes laid over them. A term the body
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

/**
 * POST /contracts/{contractId}/counter (the player the offer was made to, CTR-02).
 *
 * The player answers an open offer that is waiting on them with their own
 * terms. One transaction moves the offer to `countered` (only while it is
 * still `offered`) and creates the counter: a new `offered` row waiting on the
 * GM, one round further along the same negotiation, with a fresh expiry. The
 * GM who made the first offer stays `offeredBy`; the player is recorded as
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
    const { note, error: noteError } = readNote(body.note, false);
    if (noteError) return badRequest(noteError);

    const repos = getRepositories();
    const [settings, activeSeason] = await Promise.all([
      repos.user.siteConfig.getEconomySettings(),
      repos.season.seasons.findActive(),
    ]);

    const round = offerRound(contract);
    if (round >= settings.maxCounterRounds) {
      return refused(409, 'ROUND_LIMIT', ROUND_LIMIT_MESSAGE);
    }

    const input = resolveCounterInput(body, contract);
    const changes = describeCounterChanges(contract, input);
    if (changes.length === 0) return refused(409, 'NO_CHANGE', NO_CHANGE_MESSAGE);
    if (note !== undefined) input.note = note;

    const now = new Date();
    const validation = validateOffer(input, settings, { activeSeasonId: activeSeason?.seasonId, now });
    if (!validation.ok) {
      return errorWithDetails(400, 'The counter offer is not valid', { errors: validation.errors });
    }

    const { sub } = getAuthContext(event);
    const nowIso = now.toISOString();
    const counter = buildContract(uuidv4(), {
      ...validation.offer,
      offeredBy: contract.offeredBy,
      awaiting: 'gm',
      parentContractId: contract.contractId,
      negotiationId: negotiationIdOf(contract),
      round: round + 1,
    }, nowIso);

    try {
      await repos.runInTransaction(async (tx) => {
        tx.updateContract(contract.contractId, {
          status: 'countered',
          endedAt: nowIso,
          endReason: 'countered',
          counteredBy: sub,
        }, 'offered');
        tx.createContract(counter);
      });
    } catch (err) {
      if (err instanceof ConcurrencyError) return conflict('This offer is no longer open');
      throw err;
    }

    await notifyStaff(
      counter,
      'contract_offer_countered',
      `${playerLabel(player)} countered a ${contractLabel(contract)} offer: ${changes.join(', ')}.`,
    );

    return created(counter);
  } catch (err) {
    console.error('Error countering contract offer:', err);
    return serverError('Failed to counter the offer');
  }
};
