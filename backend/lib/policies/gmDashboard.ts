/**
 * GM Dashboard rules (GMD-01). Pure: no I/O, and the clock is always passed in.
 *
 * The dashboard handler (GMD-02) loads rows and asks these functions which of
 * them a GM needs to look at: contracts running out, offers waiting on someone,
 * contracts that just ended, free agents who are active this season, and
 * players who cannot be booked right now.
 */
import { computeDiscipline } from '../discipline';
import { isInjured } from '../injuries';
import { isPlayerVisible } from '../needsWrestler';
import type {
  Contract,
  ContractStatus,
  EventCheckInStatus,
  Player,
  Season,
} from '../repositories/types';
import { isFreeAgent, offerAwaiting } from './contracts';

/** A match-based contract with this many matches left, or fewer, is expiring soon. */
export const EXPIRING_MATCHES_LEFT = 2;
/** A season contract is expiring soon once the active season ends within this many days. */
export const EXPIRING_SEASON_DAYS = 14;
/** How far back an ended contract stays on the dashboard. */
export const RECENTLY_ENDED_DAYS = 14;
/** An open offer that expires within this many hours is flagged. */
export const OFFER_EXPIRING_HOURS = 24;
/** With no active season, how recent a match or check-in must be to count as active. */
export const ACTIVE_FALLBACK_DAYS = 14;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Statuses that count as "recently ended". `countered` and `withdrawn` are left out (see `recentlyEnded`). */
export const RECENTLY_ENDED_STATUSES: readonly ContractStatus[] = ['expired', 'completed', 'released', 'declined'];

const ACTIVE_CHECK_IN_STATUSES: readonly EventCheckInStatus[] = ['available', 'tentative'];

type ActiveSeason = Pick<Season, 'seasonId' | 'endDate'> | null;

// ─── Contracts running out ────────────────────────────────────────────

export interface ContractExpiry {
  expiringSoon: boolean;
  /** Match-based contracts: `matchesTotal - matchesPlayed`, never below 0. */
  matchesLeft?: number;
  /** Season contracts: the active season's end date, when it has one. */
  seasonEndsAt?: string;
}

/**
 * Whether an active contract is about to run out.
 * - tryout / matches: `EXPIRING_MATCHES_LEFT` or fewer matches left.
 * - season: the active season's `endDate` is within `EXPIRING_SEASON_DAYS`
 *   (or already past while the season is still open). No end date, no active
 *   season, or a contract for another season: not expiring.
 * Anything that is not `active` is never expiring.
 */
export function contractExpiry(
  contract: Pick<Contract, 'type' | 'status' | 'matchesTotal' | 'matchesPlayed' | 'seasonId'>,
  activeSeason: ActiveSeason,
  now: Date,
): ContractExpiry {
  if (contract.status !== 'active') return { expiringSoon: false };

  if (contract.type !== 'season') {
    if (contract.matchesTotal === undefined) return { expiringSoon: false };
    const matchesLeft = Math.max(0, contract.matchesTotal - (contract.matchesPlayed ?? 0));
    return { expiringSoon: matchesLeft <= EXPIRING_MATCHES_LEFT, matchesLeft };
  }

  if (!activeSeason?.endDate) return { expiringSoon: false };
  if (contract.seasonId && contract.seasonId !== activeSeason.seasonId) return { expiringSoon: false };
  const endsAt = Date.parse(activeSeason.endDate);
  if (Number.isNaN(endsAt)) return { expiringSoon: false };
  return {
    expiringSoon: endsAt - now.getTime() <= EXPIRING_SEASON_DAYS * DAY_MS,
    seasonEndsAt: activeSeason.endDate,
  };
}

// ─── Open offers ──────────────────────────────────────────────────────

type OfferFields = Pick<Contract, 'status' | 'awaiting' | 'offerExpiresAt'>;

export type BucketedOffer<T extends OfferFields> = T & { expiresSoon: boolean };

export interface OfferBuckets<T extends OfferFields> {
  /** Counter offers from players: status 'offered' and awaiting 'gm'. */
  waitingOnGm: BucketedOffer<T>[];
  /** Offers the player still has to answer (awaiting 'player', or missing). */
  waitingOnPlayer: BucketedOffer<T>[];
}

/**
 * Split open offers by who has to answer next, soonest expiry first. Rows that
 * are not `offered`, and offers whose `offerExpiresAt` has already passed (the
 * expiry job just has not run yet), are left out.
 */
export function offerBuckets<T extends OfferFields>(offers: readonly T[], now: Date): OfferBuckets<T> {
  const nowMs = now.getTime();
  const open = offers
    .filter((offer) => offer.status === 'offered' && Date.parse(offer.offerExpiresAt) > nowMs)
    .sort((a, b) => Date.parse(a.offerExpiresAt) - Date.parse(b.offerExpiresAt))
    .map((offer): BucketedOffer<T> => ({
      ...offer,
      expiresSoon: Date.parse(offer.offerExpiresAt) - nowMs <= OFFER_EXPIRING_HOURS * HOUR_MS,
    }));
  return {
    waitingOnGm: open.filter((offer) => offerAwaiting(offer) === 'gm'),
    waitingOnPlayer: open.filter((offer) => offerAwaiting(offer) === 'player'),
  };
}

// ─── Recently ended ───────────────────────────────────────────────────

type EndedFields = Pick<Contract, 'playerId' | 'status' | 'endedAt'>;

/**
 * Contracts that ended in the last `RECENTLY_ENDED_DAYS` for players who are
 * still free agents, latest first, one row per player (their latest).
 *
 * Statuses: expired, completed, released, declined. `countered` is left out
 * because the negotiation carries on in a newer row, and `withdrawn` because
 * the GM pulled it (or the player took another offer, so is signed).
 * Players missing from `players` are left out too.
 */
export function recentlyEnded<T extends EndedFields>(
  contracts: readonly T[],
  players: readonly Pick<Player, 'playerId' | 'activeContractId'>[],
  now: Date,
): T[] {
  const freeAgentIds = new Set(players.filter(isFreeAgent).map((player) => player.playerId));
  const nowMs = now.getTime();
  const cutoff = nowMs - RECENTLY_ENDED_DAYS * DAY_MS;

  const latestByPlayer = new Map<string, T>();
  for (const contract of contracts) {
    if (!RECENTLY_ENDED_STATUSES.includes(contract.status) || !contract.endedAt) continue;
    if (!freeAgentIds.has(contract.playerId)) continue;
    const endedMs = Date.parse(contract.endedAt);
    if (!(endedMs >= cutoff && endedMs <= nowMs)) continue;
    const current = latestByPlayer.get(contract.playerId);
    if (!current || endedMs > Date.parse(current.endedAt as string)) {
      latestByPlayer.set(contract.playerId, contract);
    }
  }
  return [...latestByPlayer.values()].sort(
    (a, b) => Date.parse(b.endedAt as string) - Date.parse(a.endedAt as string),
  );
}

// ─── Free agents active this season ───────────────────────────────────

export type FreeAgentReason = 'played' | 'checkedIn';

/** One check-in answer, with the season of the event it was for. */
export interface CheckInSignal {
  status: EventCheckInStatus;
  checkedInAt: string;
  /** The event's season, if it has one. */
  seasonId?: string;
}

export interface FreeAgentActivity {
  /** The player has a SeasonStanding row in the active season. */
  hasSeasonStanding: boolean;
  /** The player's check-ins (any status; the rule filters them). */
  checkIns: readonly CheckInSignal[];
  /** Date of the player's last completed match. */
  lastMatchDate?: string;
}

/**
 * Why a player counts as an active free agent; empty means they do not.
 *
 * The player must be a free agent (no active contract) and visible (has a
 * wrestler, not deactivated). Then:
 * - Active season: `played` with a SeasonStanding row in it; `checkedIn` with
 *   an available/tentative check-in for an event in it.
 * - No active season: `played` with a completed match in the last
 *   `ACTIVE_FALLBACK_DAYS`; `checkedIn` with an available/tentative check-in
 *   made in that window.
 */
export function activeFreeAgentReasons(
  player: Pick<Player, 'activeContractId' | 'currentWrestler' | 'deactivatedAt'>,
  activity: FreeAgentActivity,
  activeSeason: ActiveSeason,
  now: Date,
): FreeAgentReason[] {
  if (!isFreeAgent(player) || !isPlayerVisible(player)) return [];

  const reasons: FreeAgentReason[] = [];
  const answered = activity.checkIns.filter((checkIn) => ACTIVE_CHECK_IN_STATUSES.includes(checkIn.status));

  if (activeSeason) {
    if (activity.hasSeasonStanding) reasons.push('played');
    if (answered.some((checkIn) => checkIn.seasonId === activeSeason.seasonId)) reasons.push('checkedIn');
    return reasons;
  }

  const cutoff = now.getTime() - ACTIVE_FALLBACK_DAYS * DAY_MS;
  const isRecent = (iso: string | undefined): boolean => iso !== undefined && Date.parse(iso) >= cutoff;
  if (isRecent(activity.lastMatchDate)) reasons.push('played');
  if (answered.some((checkIn) => isRecent(checkIn.checkedInAt))) reasons.push('checkedIn');
  return reasons;
}

// ─── Unavailable players ──────────────────────────────────────────────

export type UnavailableReason = 'injured' | 'deactivated' | 'cooldown' | 'signup-blocked';

/**
 * Why a player cannot be used right now, or null. A warned player is still
 * available. One reason is returned, by precedence:
 * deactivated > injured > signup-blocked > cooldown.
 * Deactivation lasts until staff undo it, so it wins; an injury keeps a
 * player off cards outright, so it beats the strike-based blocks.
 */
export function unavailableReason(
  player: Pick<Player, 'deactivatedAt' | 'strikes' | 'currentInjury' | 'stamina'>,
  now: Date,
): UnavailableReason | null {
  const { status } = computeDiscipline(player, now);
  if (status === 'deactivated') return 'deactivated';
  if (isInjured(player, now)) return 'injured';
  if (status === 'signup-blocked' || status === 'cooldown') return status;
  return null;
}
