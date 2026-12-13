import type { SimCategory } from '../constants/simCategories';
import type { MatchResultSource, StoredMatchSimulation } from './sim';
import type { PublicCurrentInjury } from './injury'; // INJ-12

export interface Player {
  playerId: string;
  /** Sent only to staff and to the player themselves. */
  userId?: string;
  /** Whether a user account is linked; sent to everyone. */
  hasLinkedAccount?: boolean;
  name: string;
  currentWrestler: string;
  alternateWrestler?: string;
  /** FK to Wrestlers table (P1 of #294). Denormalized name fields above remain as the display cache. */
  currentWrestlerId?: string;
  alternateWrestlerId?: string;
  /** NICK-01: nickname for the primary slot (max 40 characters). */
  nickname?: string;
  /** NICK-01: nickname for the alternate slot; cleared when the alternate is removed. */
  alternateNickname?: string;
  wins: number;
  losses: number;
  draws: number;
  /** SREC-01: results settled by the official sim, apart from the record above. Missing means 0. */
  simWins?: number;
  simLosses?: number;
  simDraws?: number;
  imageUrl?: string;
  psnId?: string;
  divisionId?: string;
  stableId?: string;
  tagTeamId?: string;
  alignment?: 'face' | 'heel' | 'neutral';
  mainOverall?: number;
  /** Admin-managed flag granting access to wrestler video submissions. */
  canUploadVideos?: boolean;
  /**
   * Mirror of the linked Cognito user's Wrestler group membership. `false`
   * hides the player from roster screens; `undefined` means never synced and
   * is treated as visible.
   */
  hasWrestlerRole?: boolean;
  /** Free-text intro shown on the profile and read out on commentary. */
  bio?: string;
  /** Up to 5 signature moves. */
  signatures?: WrestlerMove[];
  /** Up to 5 finishers. */
  finishers?: WrestlerMove[];
  createdAt: string;
  updatedAt: string;
  /** Last 5 match results (newest first): W win, L loss, D draw */
  recentForm?: ('W' | 'L' | 'D')[];
  /** Current consecutive result streak from most recent match */
  currentStreak?: { type: 'W' | 'L' | 'D'; count: number };
  /** When the player joined their current division (set on promotion/relegation). */
  divisionJoinedAt?: string;
  /** Standings only (PRL-09): record since the player joined their current division. */
  divisionRecord?: DivisionRecord;
  /** Standings only (STR-03): league points for the season or all-time view. */
  points?: number;
  qualityWins?: number;
  streakBonuses?: number;
  /** Strength of schedule: mean points per match of the opponents faced. */
  sos?: number;
  /** 1-based league rank in the standings response; tied rows share a rank. */
  rank?: number;
  /** Sent only to staff and to the player themselves. */
  discipline?: PlayerDisciplineSummary;

  // INJ-12
  /** Sent only to staff and to the player themselves; missing means full. */
  stamina?: number;
  /** Public: the open injury. Can still be set after `returnsAt` until the weekly recovery clears it. */
  currentInjury?: PublicCurrentInjury;
  /** Staff only, with `?withActivity=true`: the latest completed match. Missing means none. */
  lastMatchDate?: string;
}

/** A player's W-L-D, form and streak counting only results since they joined their division. */
export interface DivisionRecord {
  wins: number;
  losses: number;
  draws: number;
  recentForm: ('W' | 'L' | 'D')[];
  currentStreak: { type: 'W' | 'L' | 'D'; count: number };
  /** The join time the record counts from; absent when the player has never moved division. */
  since?: string;
  /** League points (STR-03) counting only results since joining, judged within the division. */
  points?: number;
  qualityWins?: number;
  streakBonuses?: number;
  sos?: number;
  /** 1-based rank within the division. */
  rank?: number;
}

export type DisciplineStatus = 'clear' | 'warned' | 'signup-blocked' | 'cooldown' | 'deactivated';
export type StrikeOutcome = 'warned' | 'signup-blocked' | 'deactivated';

/** What the player and staff read. Issuer identity is left out on purpose. */
export interface ActiveStrikeView {
  strikeId: string;
  issuedAt: string;
  reason: string;
}

export interface PlayerDisciplineSummary {
  status: DisciplineStatus;
  activeStrikeCount: number;
  /** Oldest first. */
  activeStrikes: ActiveStrikeView[];
  cooldownEndsAt: string | null;
  /** Non-null only while status is 'signup-blocked'. */
  signupBlockedUntil: string | null;
  deactivatedAt: string | null;
}

export interface PlayerStrike {
  strikeId: string;
  issuedAt: string;
  issuedBy: string;
  issuedByName: string;
  reason: string;
  clearedAt?: string;
  clearedBy?: string;
  clearedByName?: string;
  clearedReason?: string;
  clearedKind?: 'removed' | 'reactivated';
}

export interface PlayerDeactivation {
  deactivatedAt: string;
  deactivatedBy: string;
  deactivatedByName: string;
  strikeId: string;
  cognitoAlreadyDisabled?: boolean;
  reactivatedAt?: string;
  reactivatedBy?: string;
  reactivatedByName?: string;
  reactivationReason?: string;
}

/** What a deactivated player still holds. Nothing here is changed automatically. */
export interface DisciplineHoldings {
  titles: { championshipId: string; name: string }[];
  matches: {
    matchId: string;
    date: string;
    status: 'scheduled' | 'open-signups';
    matchFormat?: string;
    /** Names of the other side. Empty while the other spots are open. */
    opponents: string[];
    eventId?: string;
    tournamentId?: string;
  }[];
  challenges: { challengeId: string; opponentName: string }[];
  tournaments: { tournamentId: string; name: string; status: string }[];
}

/** GET /players/{playerId}/discipline. Staff only. */
export interface PlayerDisciplineDetail {
  playerId: string;
  /** Send back as expectedVersion. */
  version: number;
  summary: PlayerDisciplineSummary;
  /** Send back as expectedOutcome. Null while deactivated. */
  nextStrikeOutcome: StrikeOutcome | null;
  /** Full history, newest first. */
  strikes: PlayerStrike[];
  /** Newest first. */
  deactivations: PlayerDeactivation[];
  hasLinkedAccount: boolean;
  /** Null on a Cognito error. */
  isStaffAccount: boolean | null;
  /** Null when unlinked or on a Cognito error. */
  accountEnabled: boolean | null;
  holdings: DisciplineHoldings;
}

export interface DisciplineActionResult {
  playerId: string;
  version: number;
  summary: PlayerDisciplineSummary;
  accountSync: 'ok' | 'failed' | 'not-linked' | 'not-needed';
  softHoldsCleared: boolean;
  /** Filled only when the action deactivated the player. */
  holdings: DisciplineHoldings;
}

/**
 * One signature or finisher. `gameName` is the move as WWE 2K labels it;
 * `customName` is what the player wants commentary to call it (blank means
 * "use the in-game name").
 */
export interface WrestlerMove {
  gameName: string;
  customName: string;
  /** BLD-03: move level 1-5; unset reads as 1. Set through the build, not the moveset editor. */
  level?: number;
}

/** Max signatures / max finishers per player (each list). Mirrors backend/lib/movesets.ts. */
export const MAX_MOVES = 5;
export const MAX_MOVE_NAME_LENGTH = 60;
export const MAX_BIO_LENGTH = 500;
/** NICK-01: per-slot nickname limit. Mirrors backend/functions/players/nicknameFields.ts. */
export const MAX_NICKNAME_LENGTH = 40;

/** GET /players/booking-summary — per-player booking recency and streak (staff only). */
export interface PlayerBookingInfo {
  /** ISO date of the most recent match the player is on; null = never booked. */
  lastBookedAt: string | null;
  lastBookedMatchId?: string;
  lastBookedEventId?: string;
  /** Current run of identical results, newest first. count 0 = no completed matches. */
  currentStreak: { type: 'W' | 'L' | 'D'; count: number };
  /** W-L-D in the requested (or active) season; absent when there is no season. */
  seasonRecord?: PlayerSeasonRecord;
}

export interface PlayerSeasonRecord {
  seasonId: string;
  seasonName: string;
  wins: number;
  losses: number;
  draws: number;
}

export type MatchStatus = 'scheduled' | 'completed' | 'cancelled' | 'open-signups';

export interface MatchSlot {
  slotId: string;
  position: number;
  playerId?: string;
  claimedAt?: string;
  lockedByAdmin?: boolean;
  teamLabel?: string;
  /** Which wrestler the player is bringing: main (`currentWrestler`) or alternate. */
  wrestlerChoice?: 'main' | 'alternate';
  /** Display name of the chosen wrestler, pinned at claim time. */
  wrestlerNameSnapshot?: string;
}

/**
 * Slot enriched by the backend read paths (getEvent / getMatches).
 * playerName + wrestlerName are present only when the slot is filled.
 */
export interface HydratedMatchSlot extends MatchSlot {
  playerName?: string;
  wrestlerName?: string;
  /** Live PSN gamertag from the player record; undefined when unset. */
  psnId?: string;
}

/** Input for one slot when scheduling a match in slot mode. */
export interface SlotInput {
  position: number;
  playerId?: string;
  lockedByAdmin?: boolean;
  teamLabel?: string;
}

/** The registered tag team a side was on the match date (TTB-01). */
export interface SideTagTeam {
  tagTeamId: string;
  name: string;
  imageUrl?: string;
}

export interface Match {
  matchId: string;
  date: string;
  matchFormat: string; // "singles", "tag", "triple-threat", etc.
  stipulationId?: string; // References Stipulations table
  participants: string[]; // playerIds
  teams?: string[][]; // Array of teams, each team is an array of playerIds (for tag team matches)
  /** Tag team per side, aligned with `teams`; null for a side that is not a team (TTB-01). */
  sideTagTeams?: (SideTagTeam | null)[];
  winners?: string[]; // playerIds
  losers?: string[]; // playerIds
  isDraw?: boolean;
  winningTeam?: number; // Index of winning team (for tag team matches)
  isChampionship: boolean;
  isTitleDefense?: boolean;
  championshipId?: string;
  tournamentId?: string;
  seasonId?: string;
  /** Optional pointer to the rivalry this match advances (RIV-06). */
  rivalryId?: string;
  status: MatchStatus;
  slots?: MatchSlot[];
  slotsRequired?: number;
  createdAt: string;
  challengeId?: string;
  promoId?: string;
  /** Average of user ratings, rounded to the nearest 0.5 (RIV-22+). */
  starRating?: number;
  /** Raw mean of user ratings (un-rounded). Drives rivalry heat (RIV-22+). */
  ratingAverage?: number;
  /** Number of user ratings submitted for this match (RIV-22+). */
  ratingsCount?: number;
  /** True if the calling user has already rated this match (populated by RIV-24). */
  userHasRated: boolean;
  /** This user's rating for the match, if any (populated by RIV-24). */
  userRating: number | null;
  matchOfTheNight?: boolean;
  // ECO-14
  /** Set when the result was recorded. */
  completedAt?: string;
  /** No-show marks (ECO-07). A mark with `undoneAt` was undone. */
  noShows?: MatchNoShow[];
  /** Sim interference bought by participants (ECO-08), one per player. */
  simBoosts?: MatchSimBoost[];
  // BLD-14
  /** `simulation` when a GM settled the match with the sim (BLD-10). */
  resultSource?: MatchResultSource;
  /** The official sim; odds only for staff. */
  simulation?: StoredMatchSimulation;
}

// ECO-14
/** One no-show mark on a match. Public: no amount, note or actor. */
export interface MatchNoShow {
  playerId: string;
  markedAt: string;
  undoneAt?: string;
}

/** A participant's sim interference on a match (ECO-08). */
export interface MatchSimBoost {
  playerId: string;
  boost: number;
  purchasedAt: string;
}

// Input type for scheduling a new match (uses new field names, backend handles legacy fields)
// Either supply legacy `participants` OR the slot-mode pair (`slots` + `slotsRequired`).
// Mixed payloads are rejected by the backend.
export interface ScheduleMatchInput {
  date?: string;
  matchFormat: string;
  stipulationId?: string;
  participants?: string[];
  slots?: SlotInput[];
  slotsRequired?: number;
  teams?: string[][];
  isChampionship: boolean;
  championshipId?: string;
  tournamentId?: string;
  seasonId?: string;
  eventId?: string;
  designation?: string;
  status: 'scheduled';
  challengeId?: string;
  promoId?: string;

  // INJ-11
  /** Staff only: book injured players anyway (the save then returns `injuryWarnings`). */
  allowInjured?: boolean;
}

export interface Championship {
  championshipId: string;
  name: string;
  type: 'singles' | 'tag';
  currentChampion?: string | string[]; // playerId or array for tag teams
  /** Tag titles only: the registered team holding the title (absent for a random pairing). */
  currentTagTeamId?: string;
  /** Name of currentTagTeamId, added by the API. */
  currentTagTeamName?: string;
  divisionId?: string;
  imageUrl?: string;
  createdAt: string;
  isActive: boolean;
}

export interface ChampionshipReign {
  championshipId: string;
  champion: string | string[];
  /** Tag reigns only: the registered team that won this reign. */
  tagTeamId?: string;
  /** Name of tagTeamId, added by the API. */
  tagTeamName?: string;
  wonDate: string;
  lostDate?: string;
  matchId: string;
  daysHeld?: number;
  defenses?: number;
}

export interface Tournament {
  tournamentId: string;
  name: string;
  type: 'single-elimination' | 'round-robin';
  status: 'upcoming' | 'in-progress' | 'completed';
  participants: string[]; // playerIds
  brackets?: TournamentBracket; // for single-elimination
  standings?: Record<string, Omit<RoundRobinStanding, 'playerId'>>; // for round-robin
  winner?: string;
  createdAt: string;
}

export interface TournamentBracket {
  rounds: BracketRound[];
}

export interface BracketRound {
  roundNumber: number;
  matches: BracketMatch[];
}

export interface BracketMatch {
  matchId?: string;
  participant1?: string;
  participant2?: string;
  winner?: string;
}

export interface RoundRobinStanding {
  playerId: string;
  wins: number;
  losses: number;
  draws: number;
  points: number; // 2 for win, 1 for draw
}

export interface Standings {
  players: Player[];
  seasonId?: string;
  /** Present from STR-03: rows are in league points order. */
  rankedBy?: 'points';
  /** Always false from STR-03; kept for one release. */
  sortedByWins: boolean;
}

/** Dashboard API response types */
export interface DashboardChampion {
  championshipId: string;
  championshipName: string;
  championName: string;
  championImageUrl?: string;
  /** The title's own picture, usually the belt. */
  championshipImageUrl?: string;
  playerId: string;
  wonDate?: string;
  defenses?: number;
}

export interface DashboardEvent {
  eventId: string;
  name: string;
  date: string;
  eventType: string;
  venue?: string;
  matchCount?: number;
}

export interface DashboardMatch {
  matchId: string;
  date: string;
  matchType: string;
  stipulation?: string;
  isChampionship?: boolean;
  championshipName?: string;
  championshipImageUrl?: string;
  starRating?: number;
  ratingsCount?: number;
  matchOfTheNight?: boolean;
  winnerName: string;
  winnerImageUrl?: string;
  loserName: string;
  loserImageUrl?: string;
  isDraw?: boolean;
  /** Everyone in a drawn match, as "A vs B". Only set when `isDraw` is true. */
  participantsName?: string;
  eventId?: string;
  /** Player ids per side, as booked. Only set when the match has sides. */
  teams?: string[][];
  /** Winning player ids. Only set with `teams`, to tell which side won (TTB-02). */
  winners?: string[];
  /** Tag team per side, aligned with `teams` (TTB-01). */
  sideTagTeams?: (SideTagTeam | null)[];
}

export interface DashboardSeason {
  seasonId: string;
  name: string;
  startDate?: string;
  endDate?: string;
  status: string;
  matchesPlayed?: number;
}

export interface DashboardQuickStats {
  totalPlayers: number;
  totalMatches: number;
  activeChampionships: number;
  mostWinsPlayer?: { name: string; wins: number };
}

export interface DashboardData {
  currentChampions: DashboardChampion[];
  upcomingEvents: DashboardEvent[];
  inProgressEvents: DashboardEvent[];
  recentResults: DashboardMatch[];
  seasonInfo: DashboardSeason | null;
  quickStats: DashboardQuickStats;
  activeChallengesCount: number;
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

export interface Division {
  divisionId: string;
  name: string;
  description?: string;
  /** Developmental (feeder) division, e.g. Young Boys. */
  isDevelopmental?: boolean;
  /** New sign-ups land here. At most one division carries this flag. */
  isDefaultForNewWrestlers?: boolean;
  /** Ladder position, 1 = top. Same tier = siblings; developmental ranks below all tiers. */
  tier?: number;
  /** Top N of the division's standings form the promotion zone. Unset = 2, 0 disables. */
  promotionZoneSize?: number;
  /** Bottom N of the division's standings form the relegation zone. Unset = 2, 0 disables. */
  relegationZoneSize?: number;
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

export type DayOfWeek = 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday';

export interface Show {
  showId: string;
  name: string;
  companyId: string;
  description?: string;
  schedule?: 'weekly' | 'ppv' | 'special';
  dayOfWeek?: DayOfWeek;
  ppvDate?: string;
  imageUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Stipulation {
  stipulationId: string;
  name: string;
  description?: string;
  /** BLD-16: sim category; missing = `standard`. */
  simCategory?: SimCategory;
  createdAt: string;
  updatedAt: string;
}

export interface MatchType {
  matchTypeId: string;
  name: string;
  description?: string;
  /** BLD-16: sim category; missing = `standard`. */
  simCategory?: SimCategory;
  createdAt: string;
  updatedAt: string;
}

export type SeasonAwardType = 'mvp' | 'longest_win_streak' | 'iron_man' | 'best_win_pct' | 'most_title_defenses' | 'custom';

export interface SeasonAward {
  awardId: string;
  seasonId: string;
  name: string;
  awardType: SeasonAwardType;
  playerId: string;
  playerName?: string;
  description?: string;
  value?: string;
  createdAt: string;
}

export interface MatchFilters {
  status?: string;
  playerId?: string;
  matchType?: string;
  stipulationId?: string;
  championshipId?: string;
  seasonId?: string;
  dateFrom?: string;
  dateTo?: string;
  rivalryId?: string;
}

/** Activity feed item from GET /activity */
export type ActivityItemType =
  | 'match_result'
  | 'championship_change'
  | 'season_event'
  | 'tournament_result'
  | 'challenge_event'
  | 'promo_posted'
  | 'callup_consideration'
  | 'callup_executed'
  | 'promotion_watch'
  /** Only returned to Moderator+, or to everyone when publicRelegationWatch is on. */
  | 'relegation_watch'
  | 'division_promotion'
  | 'division_relegation';

export interface ActivityItem {
  id: string;
  type: ActivityItemType;
  timestamp: string;
  summary: string;
  metadata: Record<string, unknown>;
}

export interface ActivityFeedResponse {
  items: ActivityItem[];
  nextCursor: string | null;
}

export interface Announcement {
  announcementId: string;
  title: string;
  body: string;          // HTML content
  createdBy?: string;    // Admin lists only; public reads leave it out
  isActive: boolean;
  priority: number;      // 1=low, 2=medium, 3=high
  expiresAt?: string;
  videoUrl?: string;     // Optional attached video URL
  showAsPopup?: boolean; // Also shown as a pop-up; missing means News only
  /** 'feature' renders as a magazine-style story; missing means a standard news post. */
  layout?: AnnouncementLayout;
  /** Feature stories: wide image above the headline (absolute URL or site path). */
  heroImageUrl?: string;
  heroAlt?: string;
  /** Feature stories: small label above the headline, e.g. "Mayhem Monday Results". */
  kicker?: string;
  /** Feature stories: the standfirst under the headline. */
  dek?: string;
  /** Feature stories: author line, e.g. "By the League Wire Desk". */
  byline?: string;
  createdAt: string;
  updatedAt: string;
}

export type AnnouncementLayout = 'standard' | 'feature';

/** A short GM message shown in the league ticker until it expires. */
export interface TickerMessage {
  messageId: string;
  text: string;          // 1-140 characters
  href?: string;         // Site path ("/events") or http(s) URL
  pinned: boolean;
  startsAt: string;
  expiresAt: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type VideoCategory = 'match' | 'highlight' | 'promo' | 'other';

export interface Video {
  videoId: string;
  title: string;
  description: string;
  videoUrl: string;
  thumbnailUrl?: string;
  category: VideoCategory;
  tags: string[];
  isPublished: boolean;
  uploadedBy?: string;   // Admin lists only; public reads leave it out
  /** Full episode this highlight belongs to, if staff linked one. */
  episodeId?: string;
  createdAt: string;
  updatedAt: string;
}

/** Where an episode's video lives. Only single YouTube videos for now. */
export type EpisodeSource = 'youtube';

/** A full episode: a YouTube video, optionally linked to a league event. */
export interface Episode {
  episodeId: string;
  source: EpisodeSource;
  /** 11-character YouTube id. Watch, embed and thumbnail URLs are built from it. */
  youtubeVideoId: string;
  title: string;
  /** Plain text, never HTML. */
  description: string;
  thumbnailUrl: string;
  channelName?: string;
  /** YYYY-MM-DD. */
  airDate: string;
  eventId?: string;
  /** Normalised from the stored 'true' | 'false' string in `episodes.api.ts`. */
  isPublished: boolean;
  /** Admin lists only; public reads leave it out. */
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
}

/** `GET /episodes/{episodeId}`: the episode plus its published highlights. */
export interface EpisodeDetail {
  episode: Episode;
  highlights: Video[];
}

/** `POST /admin/episodes/youtube-lookup` reply. */
export interface YoutubeLookupResult {
  youtubeVideoId: string;
  /** '' when oEmbed was unavailable. */
  title: string;
  channelName?: string;
  thumbnailUrl: string;
  /** False when YouTube gave no details (private, embedding disabled, or unreachable). */
  oembedAvailable: boolean;
  /** Set when this video is already an episode. */
  existingEpisodeId?: string;
}

/** `GET /live-stream`: the Twitch stream a GM marked live by hand. */
export interface LiveStream {
  /** Twitch login, lowercase. '' when not set up. */
  channel: string;
  /** Already passed through the backend's 8-hour stale guard. */
  isLive: boolean;
  title?: string;
  /** ISO timestamp of when the GM went live. */
  liveSince?: string;
  /** Present on the admin reply only. */
  updatedAt?: string;
}

/** `PUT /admin/live-stream` body. */
export interface LiveStreamPatch {
  channel?: string;
  isLive?: boolean;
  title?: string;
}

export type NotificationType = 'promo_mention' | 'challenge_received' | 'match_scheduled' | 'announcement' | 'stable_invitation' | 'tag_team_invitation' | 'tag_team_formed' | 'transfer_reviewed' | 'rivalry_reviewed' | 'rivalry_message' | 'rivalry_request' | 'rivalry_status_change' | 'strike_issued' | 'strike_removed' | 'account_reactivated'
  // ECO-13: contracts and the league economy
  | 'contract_offer' | 'contract_offer_accepted' | 'contract_offer_declined' | 'contract_offer_expired' | 'contract_released' | 'contract_completed'
  | 'no_show_marked' | 'fine_issued' | 'fine_rescinded' | 'balance_negative' | 'bonus_issued' | 'bonus_rescinded'
  | 'progression_consideration' | 'progression_executed' | 'progression_milestone' | 'progression_goals_reset'
  // INJ-04: a recorded result injured the player
  | 'injury_sustained'
  // INJ-12: the Sunday recovery cleared the player (INJ-05); GM injury and stamina changes (INJ-08)
  | 'injury_recovered' | 'injury_healed' | 'injury_updated' | 'injury_added' | 'stamina_adjusted'
  // BLD-04: a division move left the build over a smaller budget
  | 'build_over_budget'

  // INJ-11: staff notice that an injury affects scheduled matches or titles
  | 'injury_staff_notice';

export interface AppNotification {
  notificationId: string;
  userId: string;
  type: NotificationType | GmInterferenceNotificationType | ShopNotificationType;
  message: string;
  sourceId: string;
  sourceType: 'promo' | 'challenge' | 'match' | 'announcement' | 'stable' | 'tag_team' | 'transfer' | 'rivalry' | 'storyline_request' | 'discipline' | 'progression' | 'contract' | 'economy' | 'build'
    // INJ-11, INJ-12
    | 'injury';
  isRead: boolean;
  createdAt: string;
}

// ECO-14
export type GmInterferenceNotificationType = 'gm_interference_requested' | 'gm_interference_resolved';

// SHOP-04: staff hear when a player buys or uses a shop item.
export type ShopNotificationType = 'shop_purchase' | 'shop_item_applied';

export interface WrestlerOverall {
  playerId: string;
  mainOverall: number;
  alternateOverall?: number;
  submittedAt: string;
  updatedAt: string;
}

export interface WrestlerOverallWithPlayer extends WrestlerOverall {
  playerName: string;
  wrestlerName: string;
}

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
  /** Display name for `reviewedBy`, which is a raw account id. */
  reviewedByName?: string;
  reviewNote?: string;
}

export interface TransferRequestWithDetails extends TransferRequest {
  playerName: string;
  fromDivisionName: string;
  toDivisionName: string;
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
  /** Display name for `reviewedBy`, which is a raw account id. */
  reviewedByName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MyStorylineRequest extends StorylineRequest {
  targetPlayerNames: string[];
}

export interface StorylineRequestWithDetails extends StorylineRequest {
  requesterName: string;
  targetPlayerNames: string[];
}

export * from './location';
export * from './factionMessage';
export * from './rivalry';
export * from './progression';
// BLD-14
export * from './sim';
