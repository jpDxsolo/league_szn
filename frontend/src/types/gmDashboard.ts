/*
 * GM Dashboard (GMD-03): the response of `GET /admin/gm-dashboard`. Mirrors
 * `backend/functions/gmDashboard/types.ts`; keep the two in step.
 *
 * A section whose feature is off is left out. A section that failed to load is
 * `{ error: true }`, and the rest of the dashboard still loads.
 */

export interface GmDashboardSectionError {
  error: true;
}

export type GmDashboardSection<T> = T | GmDashboardSectionError;

export interface GmDashboardPlayer {
  playerId: string;
  name: string;
  /** Null when the player has no wrestler yet. */
  currentWrestler: string | null;
  imageUrl?: string;
}

export type GmDashboardContractType = 'tryout' | 'matches' | 'season';

export interface GmDashboardOfferTerms {
  contractId: string;
  type: GmDashboardContractType;
  matchesTotal?: number;
  perMatchPay: number;
  weeklySalary: number;
  winBonus: number;
}

export interface GmDashboardOffer extends GmDashboardOfferTerms {
  negotiationId: string;
  player: GmDashboardPlayer;
  seasonId?: string;
  offeredAt: string;
  offerExpiresAt: string;
  /** Expires within 24 hours. */
  expiresSoon: boolean;
  /** Counter round, 0 for the GM's first offer. */
  round: number;
  note?: string;
  /** waitingOnGm only: the offer this counter answers, when it can be found. */
  previousOffer?: GmDashboardOfferTerms;
}

export interface GmDashboardExpiringContract {
  contractId: string;
  player: GmDashboardPlayer;
  type: GmDashboardContractType;
  /** tryout / matches contracts. */
  matchesLeft?: number;
  matchesTotal?: number;
  /** season contracts: the active season's end date. */
  seasonEndsAt?: string;
}

export type GmDashboardEndedStatus = 'expired' | 'completed' | 'released' | 'declined';

export interface GmDashboardEndedContract {
  contractId: string;
  player: GmDashboardPlayer;
  type: GmDashboardContractType;
  status: GmDashboardEndedStatus;
  endReason?: string;
  endedAt: string;
}

export interface GmDashboardContracts {
  /** Player counter offers the GM has to answer, soonest expiry first. */
  waitingOnGm: GmDashboardOffer[];
  /** Offers the player has not answered yet, soonest expiry first. */
  waitingOnPlayer: GmDashboardOffer[];
  /** Active contracts that are about to run out. Fewest matches left first, then soonest season end. */
  expiringSoon: GmDashboardExpiringContract[];
  /** Ended in the last 14 days and the player is still unsigned. Latest first, one per player. */
  recentlyEnded: GmDashboardEndedContract[];
}

export interface GmDashboardInjured {
  player: GmDashboardPlayer;
  injuryId: string;
  severity: string;
  source: string;
  startedAt: string;
  returnsAt: string;
  /** `returnsAt` has passed but the weekly recovery job has not closed the injury yet. */
  pastReturnDate: boolean;
}

export type GmDashboardSuspensionStatus = 'deactivated' | 'cooldown' | 'signup-blocked';

export interface GmDashboardSuspended {
  player: GmDashboardPlayer;
  status: GmDashboardSuspensionStatus;
  activeStrikeCount: number;
  cooldownEndsAt: string | null;
  signupBlockedUntil: string | null;
  deactivatedAt: string | null;
}

export interface GmDashboardUnavailable {
  /** Open injuries, soonest return first. Left out while the injuries feature is off. */
  injured?: GmDashboardInjured[];
  /** Deactivated, then sign-up blocked, then in cooldown. A warned player is not listed. */
  suspended: GmDashboardSuspended[];
}

export type GmDashboardFreeAgentReason = 'played' | 'checkedIn';

export type GmDashboardUnavailableReason = 'injured' | 'deactivated' | 'cooldown' | 'signup-blocked';

export interface GmDashboardFreeAgent {
  player: GmDashboardPlayer;
  lastMatchDate?: string;
  /** From the player's SeasonStanding row in the active season, when there is one. */
  seasonRecord?: { wins: number; losses: number; draws: number };
  reasons: GmDashboardFreeAgentReason[];
  /** Why the player cannot be booked right now, if anything (injured beats a strike block). */
  unavailableReason: GmDashboardUnavailableReason | null;
}

export interface GmDashboardFreeAgents {
  /** The active season the list is for; null means the 14-day fallback was used. */
  seasonId: string | null;
  /** By name. */
  players: GmDashboardFreeAgent[];
}

export type GmDashboardQueueKey =
  | 'factions'
  | 'tagTeams'
  | 'transfers'
  | 'storylineRequests'
  | 'gmInterference'
  | 'rivalries'
  | 'videos'
  | 'considerations';

/** One approval queue. A queue that failed to load has `count: null` and `error: true`. */
export type GmDashboardQueue =
  | { key: GmDashboardQueueKey; count: number }
  | { key: GmDashboardQueueKey; count: null; error: true };

export interface GmDashboardMatchParticipant {
  playerId: string;
  name: string;
}

export interface GmDashboardOverdueMatch {
  matchId: string;
  date: string;
  matchType?: string;
  participants: GmDashboardMatchParticipant[];
  eventId?: string;
  eventName?: string;
}

export interface GmDashboardNextEvent {
  eventId: string;
  name: string;
  date: string;
  checkInsLocked: boolean;
  /** Same buckets as `GET /events/{eventId}/check-ins`. */
  available: number;
  tentative: number;
  unavailable: number;
  noResponse: number;
}

export interface GmDashboardMatchDay {
  /** Scheduled matches whose date has passed, oldest first. */
  overdue: GmDashboardOverdueMatch[];
  /** The earliest upcoming or in-progress event from today on, if any. */
  nextEvent: GmDashboardNextEvent | null;
}

export interface GmDashboardResponse {
  generatedAt: string;
  /** Left out while the economy feature is off. */
  contracts?: GmDashboardSection<GmDashboardContracts>;
  unavailable: GmDashboardSection<GmDashboardUnavailable>;
  /** Left out while the economy feature is off. */
  freeAgents?: GmDashboardSection<GmDashboardFreeAgents>;
  /** Only the queues whose feature is on. */
  queues: GmDashboardSection<GmDashboardQueue[]>;
  matchDay: GmDashboardSection<GmDashboardMatchDay>;
}

/** True when a section failed to load on the server. */
export function isSectionError<T extends object>(section: GmDashboardSection<T> | undefined): section is GmDashboardSectionError {
  return section !== undefined && 'error' in section && section.error === true;
}
