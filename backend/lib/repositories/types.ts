import type { CoreStat, SimCategory, StyleId } from '../policies/buildRules';
import type { CurrentInjury, InjurySeverity } from './injuries'; // INJ-03, INJ-04
import type { PurchasableItem } from '../economy/effects'; // SHOP-01

export interface Division {
  divisionId: string;
  name: string;
  description?: string;
  /** Developmental (feeder) division, e.g. "Young Boys". Call-ups move players out of it. */
  isDevelopmental?: boolean;
  /** New sign-ups land here. At most one division carries this flag. */
  isDefaultForNewWrestlers?: boolean;
  /**
   * Ladder position, 1 = top. Same tier = siblings. Developmental divisions
   * rank below every tiered one. See lib/divisionTiers.ts.
   */
  tier?: number;
  /** DMV-07: top N of this division's standings form the promotion zone. Unset = 2, 0 disables. */
  promotionZoneSize?: number;
  /** DMV-07: bottom N of this division's standings form the relegation zone. Unset = 2, 0 disables. */
  relegationZoneSize?: number;
  createdAt: string;
  updatedAt: string;
}

export interface Stipulation {
  stipulationId: string;
  name: string;
  description?: string;
  /** BLD-16: sim category for the match sim and specialties. Missing = `standard`. */
  simCategory?: SimCategory;
  createdAt: string;
  updatedAt: string;
}

export interface MatchType {
  matchTypeId: string;
  name: string;
  description?: string;
  /** BLD-16: sim category for the match sim and specialties. Missing = `standard`. */
  simCategory?: SimCategory;
  createdAt: string;
  updatedAt: string;
}

export interface Video {
  videoId: string;
  title: string;
  description: string;
  videoUrl: string;
  thumbnailUrl: string;
  category: 'match' | 'highlight' | 'promo' | 'other';
  tags: string[];
  isPublished: string; // 'true' | 'false' — string for DynamoDB GSI
  uploadedBy: string;
  /** The episode this highlight belongs to, if any. Set by staff only. */
  episodeId?: string;
  createdAt: string;
  updatedAt: string;
}

/** Where an episode's video lives. Only single YouTube videos exist today. */
export type EpisodeSource = 'youtube';

/** A full show episode: a YouTube video embedded on the site. */
export interface Episode {
  episodeId: string;
  source: EpisodeSource;
  /** 11 characters, [A-Za-z0-9_-]. Watch, embed and thumbnail URLs are built from it. */
  youtubeVideoId: string;
  title: string;
  /** Plain text, never HTML. '' when unset. */
  description: string;
  /** Always https://i.ytimg.com/vi/<id>/hqdefault.jpg, built from the id. */
  thumbnailUrl: string;
  channelName?: string;
  /** YYYY-MM-DD. */
  airDate: string;
  /** Optional league event link (EventIndex, sparse). */
  eventId?: string;
  isPublished: string; // 'true' | 'false' — string for DynamoDB GSI
  /** Caller sub. Left out of public responses. */
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface Announcement {
  announcementId: string;
  title: string;
  body: string;
  priority: number;
  isActive: string; // 'true' | 'false' — string for DynamoDB GSI
  expiresAt?: string;
  videoUrl?: string;
  /** Also shown as a pop-up. Missing on older rows, which are News only. */
  showAsPopup?: boolean;
  /** 'feature' renders as a magazine-style story on News; missing means a standard post. */
  layout?: 'standard' | 'feature';
  /** Feature stories only (published with scripts/publish-news-story.ts). */
  heroImageUrl?: string;
  heroAlt?: string;
  kicker?: string;
  dek?: string;
  byline?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * A short GM message for the league ticker (TKR-02). Stored in the
 * Announcements table as a row with `kind: 'ticker'` and
 * `announcementId === messageId`, and without `isActive`, so it never
 * lands in the announcements ActiveIndex.
 */
export interface TickerMessage {
  messageId: string;
  /** 1-140 characters. */
  text: string;
  /** Optional link: a site path ("/events") or an http(s) URL. */
  href?: string;
  /** Pinned messages sort ahead of the rest. */
  pinned: boolean;
  startsAt: string;
  expiresAt: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface Company {
  companyId: string;
  name: string;
  abbreviation?: string;
  imageUrl?: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Show {
  showId: string;
  name: string;
  companyId: string;
  description?: string;
  schedule?: string;
  dayOfWeek?: string;
  ppvDate?: string;
  imageUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AppNotification {
  userId: string;
  createdAt: string;
  notificationId: string;
  type: string;
  title: string;
  message: string;
  isRead: boolean;
  linkUrl?: string;
  linkText?: string;
  metadata?: Record<string, unknown>;
  updatedAt: string;
}

export interface WrestlerOverall {
  playerId: string;
  mainOverall: number;
  alternateOverall?: number;
  submittedAt: string;
  updatedAt: string;
}

export interface Season {
  seasonId: string;
  name: string;
  startDate: string;
  endDate?: string;
  status: 'active' | 'completed';
  createdAt: string;
  updatedAt: string;
}

export interface SeasonAward {
  awardId: string;
  seasonId: string;
  name: string;
  awardType: string;
  playerId: string;
  playerName: string;
  description?: string | null;
  value?: string;
  autoGenerated?: boolean;
  createdAt?: string;
}

// ─── Wave 4 types ──────────────────────────────────────────────────

/** One strike on a player. Kept for good: clearing stamps it, nothing deletes it. */
export interface PlayerStrike {
  strikeId: string;
  /** ISO, server time. */
  issuedAt: string;
  /** Cognito sub. */
  issuedBy: string;
  /** Admin's player name, else username, else 'League Staff'. Older rows can hold a Cognito id. */
  issuedByName: string;
  reason: string;
  /** Set means it no longer counts. */
  clearedAt?: string;
  clearedBy?: string;
  clearedByName?: string;
  clearedReason?: string;
  clearedKind?: 'removed' | 'reactivated';
}

/** One deactivation on a player, open until the reactivated fields are set. */
export interface PlayerDeactivation {
  deactivatedAt: string;
  deactivatedBy: string;
  deactivatedByName: string;
  strikeId: string;
  /** The login was already disabled at strike 3, so reactivating must not enable it. */
  cognitoAlreadyDisabled?: boolean;
  reactivatedAt?: string;
  reactivatedBy?: string;
  reactivatedByName?: string;
  reactivationReason?: string;
}

export interface Player {
  playerId: string;
  userId?: string;
  /**
   * Denormalized copy of "this player's Cognito user is in the Wrestler
   * group". Public read paths (standings, roster pickers) are unauthenticated
   * and cannot call Cognito per request, so the flag is maintained by
   * postConfirmation / updateUserRole and backfilled by the sync-roles
   * endpoint.
   *
   * Tri-state on purpose:
   *   true      — confirmed Wrestler, always shown
   *   false     — confirmed non-Wrestler (or no linked account), hidden
   *   undefined — never synced; treated as shown, so deploying this filter
   *               cannot blank the roster before the backfill has run.
   */
  hasWrestlerRole?: boolean;
  /**
   * Set when the player is deleted. The row stays so history keeps the name,
   * but it reads as missing through every repository method except the
   * `...WithDeleted` name lookups.
   */
  deletedAt?: string;
  name: string;
  currentWrestler: string;
  alternateWrestler?: string;
  // FK to Wrestlers table (P1). The denormalized `currentWrestler` / `alternateWrestler`
  // string fields remain as a display cache so existing read paths (Standings, Dashboard,
  // PublicProfile) stay untouched.
  currentWrestlerId?: string;
  alternateWrestlerId?: string;
  /**
   * NICK-01: a nickname per character slot, at most 40 characters. `nickname`
   * stays when the primary wrestler changes; `alternateNickname` is cleared
   * when the alternate wrestler is removed.
   */
  nickname?: string;
  alternateNickname?: string;
  wins: number;
  losses: number;
  draws: number;
  // SREC-01: results settled by the official sim, kept apart from the official
  // record above. A missing field counts as 0.
  simWins?: number;
  simLosses?: number;
  simDraws?: number;
  imageUrl?: string;
  psnId?: string;
  divisionId?: string;
  /**
   * When the player joined `divisionId`. Set whenever the division changes;
   * older rows were backfilled to `createdAt`. Progression tracks with
   * `windowMode: 'sinceJoinedDivision'` count activity from this instant.
   */
  divisionJoinedAt?: string;
  /**
   * The progression epoch (PRL-01): when this player's promotion, relegation
   * and call-up goals last started over (a division move or a GM reset).
   * Every progression track ignores activity from before it. Absent on rows
   * written before the field shipped; readers fall back to `divisionJoinedAt`.
   * Never touches win/loss/draw totals or season standings.
   */
  progressionEpochAt?: string;
  companyId?: string;
  stableId?: string;
  tagTeamId?: string;
  alignment?: 'face' | 'heel' | 'neutral';
  mainOverall?: number;
  /** When true, this wrestler may submit videos via /my-videos. Admin-managed. */
  canUploadVideos?: boolean;
  /** Free-text intro shown on the profile and read out on commentary. */
  bio?: string;
  /** Up to MAX_MOVES signature moves; see lib/movesets.ts for the limits. */
  signatures?: WrestlerMove[];
  /** Up to MAX_MOVES finishers; see lib/movesets.ts for the limits. */
  finishers?: WrestlerMove[];

  // BLD-03
  /**
   * The player's saved build. Absent until the first save; readers fall back
   * to `defaultBuild()`. Move levels live on `signatures` / `finishers`.
   */
  build?: WrestlerBuild;

  /**
   * Discipline fields. These are not on `PlayerPatch`: write them only through
   * `players.updateDiscipline`, and read them only through `lib/discipline.ts`.
   */
  strikes?: PlayerStrike[];
  deactivations?: PlayerDeactivation[];
  /** Present only while deactivated. Copy of the open PlayerDeactivation record. */
  deactivatedAt?: string;
  /** Optimistic lock for discipline writes. Absent reads as 0. */
  disciplineVersion?: number;
  /** toSignupGuardKey(email), stored at any strike that blocks or deactivates. Only used while isSignupBlocked. */
  signupGuardKey?: string;
  /**
   * ECO-02: cached sum of the player's ledger entries; missing = 0, may be
   * negative. Written only by `tx.postLedgerEntry`; never on `PlayerPatch`.
   */
  balance?: number;

  // ECO-08
  /**
   * Shop effects the player bought and that have not been used up yet. Written
   * only through `tx.postLedgerEntry({ appendPlayerEffects })`, so the
   * purchase and its effect commit together; never on `PlayerPatch`. Private
   * to staff and the player.
   */
  effects?: PlayerEffect[];

  /**
   * ECO-03: the player's one active contract, denormalized so free-agent
   * checks need no Contracts query. Not on `PlayerPatch`: write it only
   * through `tx.setPlayerActiveContract` / `tx.clearPlayerActiveContract`.
   */
  activeContractId?: string;

  // INJ-03
  /**
   * Stamina, 0 to the tunable maximum. Missing means full (`currentStamina`
   * in lib/injuries). Private to staff and the player. Not on `PlayerPatch`:
   * write it only through `tx.updatePlayerCondition`.
   */
  stamina?: number;
  /**
   * Copy of the open row in the Injuries table, or absent. The player counts
   * as injured while `returnsAt` is in the future (`isInjured`). Not on
   * `PlayerPatch`: write it only through `tx.updatePlayerCondition`.
   */
  currentInjury?: CurrentInjury;

  createdAt: string;
  updatedAt: string;
}

/**
 * One signature or finisher. `gameName` is the move as WWE 2K labels it;
 * `customName` is what the player wants commentary to call it (may be
 * blank, in which case the UI falls back to `gameName`).
 */
export interface WrestlerMove {
  gameName: string;
  customName: string;
  /** BLD-02: move level 1..MOVE_LEVEL_MAX (lib/policies/buildRules.ts). Unset = 1. */
  level?: number;
}

// BLD-02: wrestler build (style, specialty, core stats). Priced and validated
// by lib/policies/wrestlerBuild.ts; move levels live on WrestlerMove.level.
export interface WrestlerBuild {
  style: StyleId;
  /** Must be one of the style's STYLE_SPECIALTIES; `standard` is never allowed. */
  specialty?: SimCategory;
  stats: Record<CoreStat, number>;
  updatedAt: string;
}

export type ChallengeStatus = 'pending' | 'accepted' | 'declined' | 'countered' | 'scheduled' | 'expired' | 'cancelled';

export interface Challenge {
  challengeId: string;
  challengerId: string;
  challengedId: string;
  matchType: string;
  stipulation?: string;
  championshipId?: string;
  message?: string;
  status: ChallengeStatus;
  responseMessage?: string;
  counteredChallengeId?: string;
  matchId?: string;
  /** The call-out promo this challenge came from. */
  promoId?: string;
  challengeMode?: 'singles' | 'tag_team';
  challengerTagTeamId?: string;
  challengedTagTeamId?: string;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export type TagTeamStatus = 'pending_partner' | 'pending_admin' | 'active' | 'dissolved';

export interface TagTeam {
  tagTeamId: string;
  name: string;
  player1Id: string;
  player2Id: string;
  player1WrestlerName?: string;
  player2WrestlerName?: string;
  imageUrl?: string;
  status: TagTeamStatus;
  wins: number;
  losses: number;
  draws: number;
  createdAt: string;
  updatedAt: string;
  dissolvedAt?: string;
  /** Why a pending request was closed without becoming active. */
  rejectionReason?: string;
}

export type StableStatus = 'pending' | 'approved' | 'active' | 'disbanded';

export interface Stable {
  stableId: string;
  name: string;
  leaderId: string;
  memberIds: string[];
  imageUrl?: string;
  status: StableStatus;
  wins: number;
  losses: number;
  draws: number;
  createdAt: string;
  updatedAt: string;
  disbandedAt?: string;
}

export type StableInvitationStatus = 'pending' | 'accepted' | 'declined' | 'expired';

export interface StableInvitation {
  invitationId: string;
  stableId: string;
  invitedPlayerId: string;
  invitedByPlayerId: string;
  status: StableInvitationStatus;
  message?: string;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

// ─── Wrestler (roster) types ────────────────────────────────────────
// Alphabetical with OTHER last; distinct from the Companies domain (which
// represents other leagues).
export const WRESTLER_PROMOTIONS = [
  'AAA',
  'AEW',
  'NJPW',
  'ROH',
  'TNA',
  'WCW',
  'WWE',
  'OTHER',
] as const;
export type WrestlerPromotion = (typeof WRESTLER_PROMOTIONS)[number];

export const OVERALL_CAP_MIN = 70;
export const OVERALL_CAP_MAX = 93;

export interface Wrestler {
  wrestlerId: string;
  promotion: WrestlerPromotion;
  name: string;
  overallCap: number;
  isInUse: boolean;
  assignedPlayerId?: string;
  assignedSlot?: 'primary' | 'alternate';
  createdAt: string;
  updatedAt: string;
}

export interface WrestlerCreateInput {
  promotion: WrestlerPromotion;
  name: string;
  overallCap: number;
}

export interface WrestlerPatch {
  promotion?: WrestlerPromotion;
  name?: string;
  overallCap?: number;
  isInUse?: boolean;
  // P1 assignment fields. Null clears the field (REMOVE).
  assignedPlayerId?: string | null;
  assignedSlot?: 'primary' | 'alternate' | null;
}

export interface WrestlerImportResult {
  created: number;
  skipped: number;
  errors: Array<{ row: number; reason: string }>;
}

export type TransferRequestStatus = 'pending' | 'approved' | 'rejected';

export interface TransferRequest {
  requestId: string;
  playerId: string;
  fromDivisionId: string;
  toDivisionId: string;
  reason: string;
  status: TransferRequestStatus;
  createdAt: string;
  updatedAt: string;
  reviewedBy?: string;
  reviewNote?: string;
}

export type StorylineRequestType = 'storyline' | 'backstage_attack' | 'rivalry';
export type StorylineRequestStatus = 'pending' | 'acknowledged' | 'declined';

export interface StorylineRequest {
  requestId: string;
  requesterId: string;
  targetPlayerIds: string[];
  requestType: StorylineRequestType;
  description: string;
  status: StorylineRequestStatus;
  gmNote?: string;
  reviewedBy?: string;
  createdAt: string;
  updatedAt: string;
}

export type EventType = 'ppv' | 'weekly' | 'special' | 'house';
export type EventStatus = 'upcoming' | 'in-progress' | 'completed' | 'cancelled';
export type MatchDesignation = 'pre-show' | 'opener' | 'midcard' | 'co-main' | 'main-event';

export interface MatchCardEntry {
  position: number;
  matchId: string;
  designation: MatchDesignation;
  notes?: string;
}

export interface LeagueEvent {
  eventId: string;
  name: string;
  eventType: EventType;
  date: string;
  venue?: string;
  locationId?: string;
  description?: string;
  imageUrl?: string;
  themeColor?: string;
  status: EventStatus;
  seasonId?: string;
  companyIds?: string[];
  showId?: string;
  matchCards: MatchCardEntry[];
  attendance?: number;
  rating?: number;
  // When true, players cannot create or change their check-in for this event.
  // Independent of `status`: admins can lock sign-ups while the event is still
  // upcoming (e.g. to close the roster once it's filled).
  checkInsLocked?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Location {
  locationId: string;
  name: string;
  city?: string;
  state?: string;
  country?: string;
  capacity?: number;
  latitude?: number;
  longitude?: number;
  imageUrl?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export type EventCheckInStatus = 'available' | 'tentative' | 'unavailable';

export interface EventCheckIn {
  eventId: string;
  playerId: string;
  status: EventCheckInStatus;
  checkedInAt: string;
  ttl?: number;
}

export type PromoType = 'open-mic' | 'call-out' | 'response' | 'pre-match' | 'post-match' | 'championship' | 'return' | 'rivalry';
export type ReactionType = 'fire' | 'mic' | 'trash' | 'mind-blown' | 'clap';

export interface Promo {
  promoId: string;
  playerId: string;
  promoType: PromoType;
  title?: string;
  content: string;
  targetPlayerId?: string;
  targetPromoId?: string;
  matchId?: string;
  championshipId?: string;
  /** The challenge this call-out produced. Older call-outs don't have one. */
  challengeId?: string;
  imageUrl?: string;
  challengeMode?: 'singles' | 'tag_team';
  challengerTagTeamName?: string;
  targetTagTeamName?: string;
  /** Optional pointer to the rivalry this promo is part of (RIV-06). */
  rivalryId?: string;
  reactions: Record<string, ReactionType>;
  reactionCounts: Record<ReactionType, number>;
  isPinned: boolean;
  isHidden: boolean;
  createdAt: string;
  updatedAt: string;
}

// ─── Wave 6 types ──────────────────────────────────────────────────

export interface ContenderRanking {
  championshipId: string;
  /**
   * The ranked entity's id. On a tag title (`entityType: 'tagTeam'`) this is
   * the tagTeamId, so the table key (`championshipId`, `playerId`) works
   * without a migration. Readers must branch on `entityType`.
   */
  playerId: string;
  rank: number;
  rankingScore: number;
  winPercentage: number;
  currentStreak: number;
  qualityScore?: number;
  recencyScore?: number;
  matchesInPeriod: number;
  winsInPeriod: number;
  previousRank?: number | null;
  peakRank?: number;
  weeksAtTop?: number;
  lastTopWeek?: string;
  isOverridden?: boolean;
  overrideType?: string | null;
  organicRank?: number | null;
  /** `'tagTeam'` on tag-title rows. Rows written before tag rankings have none: read as `'player'`. */
  entityType?: 'player' | 'tagTeam';
  /** Set on tag-team rows, equal to `playerId`. */
  tagTeamId?: string;
  calculatedAt: string;
  updatedAt: string;
}

export type OverrideType = 'bump_to_top' | 'send_to_bottom';

export interface ContenderOverride {
  championshipId: string;
  /**
   * The overridden entity's id. On a tag title (`entityType: 'tagTeam'`) this
   * is the tagTeamId, matching the contender rankings table.
   */
  playerId: string;
  /** `'tagTeam'` on tag-title overrides. Overrides written before tag overrides have none: read as `'player'`. */
  entityType?: 'player' | 'tagTeam';
  /** Set on tag-team overrides, equal to `playerId`. */
  tagTeamId?: string;
  overrideType: OverrideType;
  reason: string;
  createdBy: string;
  createdAt: string;
  expiresAt?: string;
  active: boolean;
  removedAt?: string;
  removedReason?: string;
}

export interface RankingHistoryEntry {
  /**
   * The ranked entity's id: a tagTeamId when `entityType` is `'tagTeam'`.
   */
  playerId: string;
  weekKey: string;
  championshipId: string;
  rank: number;
  rankingScore: number;
  movement: number;
  isOverridden?: boolean;
  overrideType?: string | null;
  organicRank?: number | null;
  /** `'tagTeam'` on tag-title rows. Rows written before tag rankings have none: read as `'player'`. */
  entityType?: 'player' | 'tagTeam';
  /** Set on tag-team rows, equal to `playerId`. */
  tagTeamId?: string;
  createdAt: string;
}

export interface FantasyConfig {
  configKey: string;
  defaultBudget: number;
  defaultPicksPerDivision: number;
  baseWinPoints: number;
  championshipBonus: number;
  titleWinBonus: number;
  titleDefenseBonus: number;
  costFluctuationEnabled: boolean;
  costChangePerWin: number;
  costChangePerLoss: number;
  costResetStrategy: string;
  underdogMultiplier: number;
  perfectPickBonus: number;
  streakBonusThreshold: number;
  streakBonusPoints: number;
  [key: string]: unknown;
}

export interface PointBreakdown {
  points: number;
  basePoints: number;
  multipliers: string[];
  matchId?: string;
  reason: string;
}

export interface FantasyPick {
  eventId: string;
  fantasyUserId: string;
  username?: string;
  picks: Record<string, string[]>;
  totalSpent?: number;
  pointsEarned?: number;
  breakdown?: Record<string, PointBreakdown>;
  createdAt: string;
  updatedAt: string;
}

export interface CostHistoryEntry {
  date: string;
  cost: number;
  reason: string;
}

export interface WrestlerCost {
  playerId: string;
  currentCost: number;
  baseCost: number;
  costHistory: CostHistoryEntry[];
  winRate30Days: number;
  recentRecord: string;
  updatedAt: string;
}

// ─── Wave 5 types ──────────────────────────────────────────────────

export type MatchStatus = 'scheduled' | 'completed' | 'cancelled' | 'open-signups';

export interface MatchSlot {
  slotId: string;
  position: number;
  playerId?: string;
  claimedAt?: string;
  lockedByAdmin?: boolean;
  teamLabel?: string;
  /**
   * Which wrestler the player is bringing to this match: their main
   * (`currentWrestler`) or alternate (`alternateWrestler`). Set at claim
   * time, or by an admin force-assign. Only meaningful when `playerId` is
   * set.
   */
  wrestlerChoice?: 'main' | 'alternate';
  /**
   * Denormalized display name of the chosen wrestler at the moment the slot
   * was claimed/assigned. Pinned so a later rename of the player's wrestler
   * fields doesn't retroactively change what was billed for this match.
   * Hydration falls back to `player.currentWrestler` when this is unset
   * (legacy slots predating MSL-03).
   */
  wrestlerNameSnapshot?: string;
}

// ECO-05
/**
 * What match pay did for one participant (`lib/economy/matchPay.ts`). Holds no
 * amounts (match rows are public; the money lives on the ledger), only what a
 * revert needs: which contract the match counted against.
 */
export interface MatchPaySettlementPlayer {
  /** The active contract this match counted against; absent for a free agent. */
  contractId?: string;
  /** True when this match was the contract's last one and completed it. */
  completedContract?: boolean;
  /** Set once a revert reversed this player's pay and contract count. */
  reversedAt?: string;
}

// ECO-05
/** Match pay bookkeeping on a completed match. A player listed here was settled. */
export interface MatchPaySettlement {
  settledAt: string;
  players: Record<string, MatchPaySettlementPlayer>;
}

// INJ-04
/**
 * What one result did to one participant's condition (`lib/injuries/applyMatchCondition.ts`).
 * Staff only: stamina is private, so public match reads drop the report.
 */
export interface MatchConditionEntry {
  playerId: string;
  staminaBefore: number;
  staminaAfter: number;
  drain: number;
  /** Injury chance used, after band, category risk, cap and any reduction. */
  chance: number;
  /** The seeded draw in [0, 1); an injury when roll < chance. */
  roll: number;
  /** The injury this result caused, if any. */
  injuryId?: string;
  severity?: InjurySeverity;
  weeks?: number;
  returnsAt?: string;
  /**
   * The roll came up but the player was already injured (e.g. a GM storyline
   * injury), so no second injury was created.
   */
  alreadyInjured?: boolean;

  // ECO-10
  /** An injury shield from the shop cut `chance`; one of its matches was used. */
  shielded?: boolean;
}

export interface Match {
  matchId: string;
  date: string;
  matchFormat?: string;
  matchType?: string; // legacy field name
  stipulationId?: string;
  participants: string[];
  teams?: string[][];
  winners?: string[];
  losers?: string[];
  isDraw?: boolean;
  isChampionship?: boolean;
  /** Set when a championship result is recorded: true when the champion retained. */
  isTitleDefense?: boolean;
  championshipId?: string;
  tournamentId?: string;
  seasonId?: string;
  eventId?: string;
  /** Optional pointer to the rivalry this match advances (RIV-06). */
  /** The challenge this match was booked from. */
  challengeId?: string;
  rivalryId?: string;
  status: MatchStatus;
  slots?: MatchSlot[];
  slotsRequired?: number;
  /** Average of user ratings, rounded to the nearest 0.5. Computed from MatchRatings on each rating submit (RIV-23+). */
  starRating?: number;
  /** Raw mean of user ratings (un-rounded). Drives rivalry heat calculations. */
  ratingAverage?: number;
  /** Number of user ratings submitted for this match. */
  ratingsCount?: number;
  matchOfTheNight?: boolean;
  /** ECO-05: per-player match pay record; written after the result commits. */
  paySettlement?: MatchPaySettlement;
  /**
   * ISO time the result was recorded (PRL-02). Set once by recordResult;
   * older matches are backfilled from `updatedAt`. Read via `matchResultTime`.
   */
  completedAt?: string;

  // ECO-07
  /**
   * Every time a GM marked a participant as a no-show, oldest first. Undoing
   * a mark stamps `undoneAt` instead of removing it, so the n-th mark for a
   * player always has its own fine key. Active marks are the ones without
   * `undoneAt` (see `activeNoShows` in lib/fines.ts). The fine amount and the
   * GM's note live on the ledger entry, not here: match rows are public.
   */
  noShows?: MatchNoShow[];
  // ECO-08
  /** Sim interference bought by participants; one per player. Consumed by the sim (ECO-10). */
  simBoosts?: SimBoost[];

  // BLD-10
  /** How the result was settled. Unset means a hand-entered (manual) result. */
  resultSource?: StoredResultSource;
  /** The official sim that settled the match, when `resultSource` is `simulation`. */
  simulation?: MatchSimulation;

  // INJ-04
  /** Drain and injury roll per participant, written with the result. Staff only. */
  conditionReport?: MatchConditionEntry[];
  /** The injury tunables version the report was computed under. */
  tunablesVersion?: number;
  // INJ-06
  /** Injured players a GM booked anyway with `allowInjured`, oldest first. */
  injuryOverrides?: InjuryOverride[];

  createdAt: string;
  updatedAt?: string;
}

// INJ-06
/** A GM booking an injured player on purpose. `by` is the GM's Cognito sub. */
export interface InjuryOverride {
  playerId: string;
  by: string;
  at: string;
}

// BLD-10
export type StoredResultSource = 'manual' | 'simulation';

/** One play-by-play beat: an i18n key (`sim.beats.*`) and its params. */
export interface MatchSimulationBeat {
  key: string;
  params: Record<string, string>;
}

/** A side's win chance in the sim. Staff only: never in public payloads. */
export interface MatchSimulationOdds {
  sideId: string;
  playerIds: string[];
  /** Percent, one decimal place. */
  pct: number;
}

/**
 * The official sim stored on a match (BLD-10), enough to replay and audit it:
 * the same `seed` with inputs matching `inputsDigest` under the same
 * `rulesVersion` gives the same winner and play-by-play. Public payloads get
 * `toPublicMatchSimulation` (lib/sim/publicSimulation.ts), which drops the odds
 * and the audit fields.
 */
export interface MatchSimulation {
  seed: number;
  category: SimCategory;
  rulesVersion: number;
  inputsDigest: string;
  winnerSideId: string;
  /** Staff only. */
  probabilities: MatchSimulationOdds[];
  playByPlay: MatchSimulationBeat[];
  /** Players fighting in their specialty. */
  specialtyHits: string[];
  /** Staff only: players whose over-budget build was scaled down. */
  scaledPlayerIds: string[];

  // ECO-10
  /** Staff only: players whose bought sim boost (`Match.simBoosts`) this sim used. */
  simBoostedPlayerIds?: string[];

  /** Staff only: the matches the form score was read from. */
  formWindow: { kind: 'season'; seasonId: string } | { kind: 'recent'; matchLimit: number };
  simulatedAt: string;
  /** Staff only: the GM who ran it (Cognito sub). */
  simulatedBy?: string;
}

// ECO-07
/** One no-show mark on a match. Public: carries no amount, note or actor. */
export interface MatchNoShow {
  playerId: string;
  markedAt: string;
  undoneAt?: string;
}

// ECO-08
/** Fields every bought shop effect carries. */
interface PlayerEffectBase {
  /** Unique id, so a consumer (ECO-10) can remove or update exactly this effect. */
  effectId: string;
  purchasedAt: string;
  /** Idempotency key of the `purchase` ledger entry that paid for it. */
  purchaseKey: string;
}

/** Cuts the injury chance by `reduction` (0-1) for the next `matchesLeft` matches. */
export interface InjuryShieldEffect extends PlayerEffectBase {
  kind: 'injuryShield';
  reduction: number;
  matchesLeft: number;
}

/** Waiting to take `weeksOff` weeks off the player's active injury (ECO-10). */
export interface RehabEffect extends PlayerEffectBase {
  kind: 'rehab';
  weeksOff: number;
}

/** Waiting to add `amount` stamina, capped at the maximum (ECO-10). */
export interface StaminaTopUpEffect extends PlayerEffectBase {
  kind: 'staminaTopUp';
  amount: number;
}

export type PlayerEffect = InjuryShieldEffect | RehabEffect | StaminaTopUpEffect;
export type PlayerEffectKind = PlayerEffect['kind'];

/** A participant's paid run-in for a simulated match. */
export interface SimBoost {
  playerId: string;
  /** `shop.simInterference.ratingBoost` at purchase time; ECO-10 applies it. */
  boost: number;
  purchasedAt: string;
  /** Idempotency key of the `purchase` ledger entry; the refund key derives from it. */
  purchaseKey: string;
  /**
   * SHOP-03: the inventory item that was used for this boost. A boost with an
   * item is never refunded as money: the item goes back to `unused`.
   */
  itemId?: string;
}

/**
 * One user-submitted rating per match (RIV-20). Star scale is 0.5–5 in
 * half-step increments, validated by the calling handler before reaching
 * the repository.
 */
export interface MatchRating {
  matchId: string;
  userId: string;
  rating: number;
  createdAt: string;
}

export interface Championship {
  championshipId: string;
  name: string;
  type: 'singles' | 'tag';
  currentChampion?: string | string[];
  /**
   * Tag titles only: the tag team the current champions hold the title as.
   * Absent for singles titles, a vacant title, or a random pairing that is
   * not a registered team (TTC-10).
   */
  currentTagTeamId?: string;
  divisionId?: string;
  imageUrl?: string;
  isActive?: boolean;
  defenses?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChampionshipHistoryEntry {
  championshipId: string;
  wonDate: string;
  champion: string | string[];
  /** Tag reigns only: the tag team that won this reign, resolved at `wonDate` (TTC-10). */
  tagTeamId?: string;
  lostDate?: string;
  daysHeld?: number;
  defenses?: number;
  matchId?: string;
  updatedAt?: string;
}

export interface Tournament {
  tournamentId: string;
  name: string;
  type: 'single-elimination' | 'round-robin';
  status: string;
  participants?: string[];
  brackets?: unknown;
  standings?: unknown;
  winner?: string;
  /** INJ-06: injured entrants a GM entered anyway with `allowInjured`. */
  injuryOverrides?: InjuryOverride[];
  createdAt: string;
  updatedAt?: string;
}

export interface SeasonStanding {
  seasonId: string;
  playerId: string;
  wins: number;
  losses: number;
  draws: number;
  // SREC-01: this season's sim results, kept apart from the official record.
  // A missing field counts as 0.
  simWins?: number;
  simLosses?: number;
  simDraws?: number;
  updatedAt: string;
}

// ─── Progression (Young Boys Call-Ups / division movement) ──────────────────

export type ProgressionKind = 'callup' | 'promotion' | 'relegation';

export type ProgressionMetric =
  | 'matchesCompeted'
  | 'wins'
  | 'winPct'
  | 'avgStarRating'
  | 'promosCut'
  | 'promosWithReactions'
  | 'totalPromoReactions'
  | 'matchOfTheNight'
  | 'challengesIssued'
  | 'currentWinStreak'
  // DMV-02: division movement metrics. Relegation ones skip hot-angle losses.
  | 'lossPct'
  | 'currentLossStreak'
  | 'daysSinceLastMatch'
  | 'avgStarRatingBelow'
  | 'contenderRankBest'
  // PRL-03: relegation metrics. Both skip hot-angle losses.
  | 'losses'
  | 'currentWinlessStreak';

export type ProgressionWindowMode = 'allTime' | 'season' | 'sinceJoinedDivision';

export type ProgressionGoalDirection = 'atLeast' | 'atMost';

export interface ProgressionGoalParams {
  /** avgStarRating: minimum number of rated matches before the metric counts. */
  minRatedMatches?: number;
  /** promosWithReactions: minimum reactions (from other users) a promo needs to count. */
  minReactions?: number;
  /**
   * winPct / lossPct: measure over the player's most recent N matches only,
   * and stay uncomputable (null) until N matches exist.
   */
  lastMatches?: number;
}

export interface ProgressionGoal {
  goalId: string;
  metric: ProgressionMetric;
  threshold: number;
  weight: number;
  /** Defaults to 'atLeast'. 'atMost' is used by relegation tracks. */
  direction?: ProgressionGoalDirection;
  params?: ProgressionGoalParams;
  labelKey?: string;
}

export interface ProgressionTrack {
  trackId: string;
  kind: ProgressionKind;
  name: string;
  fromDivisionId: string;
  toDivisionId?: string;
  goals: ProgressionGoal[];
  windowMode: ProgressionWindowMode;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PlayerProgressionGoalStatus {
  goalId: string;
  /** null when the metric is not yet computable (e.g. avgStarRating below minRatedMatches). */
  current: number | null;
  threshold: number;
  met: boolean;
}

export interface ProgressionConsideration {
  status: 'considering';
  markedBy: string;
  markedAt: string;
  note?: string;
}

export interface PlayerProgression {
  playerId: string;
  trackId: string;
  /** 0–100 */
  progressPct: number;
  goals: PlayerProgressionGoalStatus[];
  consideration?: ProgressionConsideration;
  computedAt: string;
  /**
   * CUP-11 milestone dedupe (new, optional). Progress thresholds (50/75/100)
   * and goalIds already announced on this track. Both only grow, are written
   * by `recordNotifiedMilestones`, and survive `upsertPlayerProgression`.
   */
  notifiedThresholds?: number[];
  notifiedGoalIds?: string[];
}

/**
 * `goals_reset` (PRL-05): a GM restarted the player's goals without moving
 * them. One event is logged per track out of the player's current division.
 */
export type ProgressionEventType = 'consideration_added' | 'consideration_removed' | 'executed' | 'goals_reset';

export interface ProgressionEvent {
  eventId: string;
  playerId: string;
  trackId: string;
  kind: ProgressionKind;
  type: ProgressionEventType;
  fromDivisionId: string;
  toDivisionId?: string;
  actorUserId: string;
  createdAt: string;
  /**
   * DMV-09: set on `executed` events when the GM opted in to a News
   * announcement. A relegation reaches the public activity feed only then.
   */
  announced?: boolean;
  /** PRL-05: the GM's optional note on a `goals_reset` event. */
  note?: string;
}

/** DMV-03: what a GM can do with a player at the end of a season. */
export type SeasonMovementChoice = 'promote' | 'relegate' | 'stay';

/**
 * DMV-03: one player's promotion / relegation standing, snapshotted when a
 * season ends. Stored in ProgressionEvents under the partition
 * `seasonReview#<seasonId>` with the playerId as sort key.
 */
export interface SeasonMovementReview {
  seasonId: string;
  playerId: string;
  /** The player's division when the snapshot was taken. */
  divisionId: string;
  /** Best active promotion track out of the division (highest progress). */
  promotionTrackId?: string;
  /** 0-100; 0 when the player has no row on a promotion track. */
  promotionPct: number;
  /** Best active relegation track out of the division (highest progress). */
  relegationTrackId?: string;
  /** 0-100. Protected (hot-angle) losses are already excluded by the recompute. */
  relegationPct: number;
  /** 1-based rank in the division's season standings; absent without a season match. */
  seasonRank?: number;
  /** A GM marked the player under consideration on one of the tracks. */
  flagged: boolean;
  recommendation: SeasonMovementChoice;
  decision?: SeasonMovementChoice;
  decidedBy?: string;
  decidedAt?: string;
  /** Set when an applied promote / relegate moved the player. */
  toDivisionId?: string;
  createdAt: string;
}

// ─── Contracts (ECO-03) ──────────────────────────────────────────────

/**
 * - `tryout`: a few matches (per-match pay only allowed).
 * - `matches`: a fixed number of matches.
 * - `season`: runs until its season ends.
 */
export type ContractType = 'tryout' | 'matches' | 'season';

/**
 * Lifecycle (see `canTransition` in `lib/policies/contracts.ts`):
 * offered -> active | declined | withdrawn | expired | countered;
 * active -> completed | released. Every other status is terminal.
 */
export type ContractStatus =
  | 'offered'
  | 'active'
  | 'declined'
  | 'withdrawn'
  | 'expired'
  | 'completed'
  | 'released'
  /** CTR-01: answered with a counter offer, which carries the negotiation on. */
  | 'countered';

/** CTR-01: who has to answer an open offer next. */
export type ContractAwaiting = 'player' | 'gm';

/** Why a contract or offer left the offered/active states. */
export type ContractEndReason =
  | 'offerDeclined'
  | 'offerWithdrawn'
  /** Withdrawn automatically because the player accepted another offer. */
  | 'otherOfferAccepted'
  | 'offerExpired'
  | 'matchesCompleted'
  | 'seasonEnded'
  | 'released'
  /** CTR-01: replaced by a counter offer. */
  | 'countered';

export interface Contract {
  contractId: string;
  playerId: string;
  type: ContractType;
  status: ContractStatus;
  /** Required for `tryout` and `matches`; absent for `season`. */
  matchesTotal?: number;
  matchesPlayed: number;
  /** Required for `season` contracts. */
  seasonId?: string;
  perMatchPay: number;
  weeklySalary: number;
  winBonus: number;
  /** userId (Cognito sub) of the GM who made the offer. */
  offeredBy: string;
  offeredAt: string;
  offerExpiresAt: string;
  startedAt?: string;
  endedAt?: string;
  endReason?: ContractEndReason;
  note?: string;
  /**
   * CTR-01: who has to answer this offer. Missing reads as `'player'`, so
   * offers made before counter offers behave as they always did.
   */
  awaiting?: ContractAwaiting;
  /** CTR-01: the offer this one counters. Missing on a GM's first offer. */
  parentContractId?: string;
  /** CTR-01: the first offer's contractId, shared by the whole chain. Missing = this contract's own id. */
  negotiationId?: string;
  /** CTR-01: counter round, 0 for the GM's first offer. Missing reads as 0. */
  round?: number;
  /** CTR-01: userId of whoever countered this offer (set once it is `countered`). */
  counteredBy?: string;
  /** Same as `offeredAt`; the PlayerIndex sort key. */
  createdAt: string;
  updatedAt: string;
}

/** Fields a contract write may change after creation. `null` removes the attribute. */
export interface ContractPatch {
  status?: ContractStatus;
  matchesPlayed?: number;
  startedAt?: string | null;
  endedAt?: string | null;
  endReason?: ContractEndReason | null;
  note?: string | null;
  /** CTR-01: set when the offer is countered. */
  counteredBy?: string | null;
}

// ─── Inventory (SHOP-01) ─────────────────────────────────────────────

/**
 * - `unused`: bought, waiting in the player's inventory.
 * - `applied`: used once; `appliedAt` and `outcome` say when and what it did.
 * - `refunded`: the money went back (`refundedAt`).
 */
export type InventoryItemStatus = 'unused' | 'applied' | 'refunded';

/** What using an item did, recorded on the item for the admin history. Keyed by `item`. */
export type PurchaseOutcome =
  | { item: 'rehab'; previousReturnsAt: string; returnsAt: string; healed: boolean }
  | { item: 'staminaTopUp'; previousStamina: number; stamina: number }
  | { item: 'injuryShield'; matchesLeft: number; reduction: number }
  | { item: 'simInterference'; matchId: string; ratingBoost: number };

/** A row in the InventoryItems table (PK `playerId`, SK `itemId`). */
export interface InventoryItem {
  playerId: string;
  /** Sort key; unique per bought item. */
  itemId: string;
  item: PurchasableItem;
  status: InventoryItemStatus;
  /** StatusIndex sort key. */
  purchasedAt: string;
  /** Idempotency key of the `purchase` ledger entry that paid for it. */
  purchaseKey: string;
  /** What was charged, at purchase time. */
  price: number;
  appliedAt?: string;
  /** The match it was used on, for items used on a match. */
  appliedTarget?: string;
  outcome?: PurchaseOutcome;
  refundedAt?: string;
}
// ─── end Inventory (SHOP-01) ─────────────────────────────────────────
