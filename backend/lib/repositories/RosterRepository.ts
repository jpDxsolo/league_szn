import type { CrudRepository } from './CrudRepository';
import type {
  Player,
  PlayerDeactivation,
  PlayerStrike,
  TagTeam,
  TagTeamStatus,
  Stable,
  StableStatus,
  StableInvitation,
  WrestlerOverall,
  TransferRequest,
  Wrestler,
  WrestlerCreateInput,
  WrestlerPatch,
  WrestlerPromotion,
  WrestlerImportResult,
  WrestlerMove,
  WrestlerBuild,
} from './types';

// ─── Player input types ─────────────────────────────────────────────

export interface PlayerCreateInput {
  name: string;
  currentWrestler: string;
  alternateWrestler?: string;
  // P1 FK fields. When present, handlers validate the wrestler exists and is
  // available, then transactionally assign it. The denormalized name string
  // is populated from the wrestler's `name` so reads stay cheap.
  currentWrestlerId?: string;
  alternateWrestlerId?: string;
  imageUrl?: string;
  psnId?: string;
  divisionId?: string;
  /** Defaults to the create time when `divisionId` is set. */
  divisionJoinedAt?: string;
  /** Progression epoch (PRL-01); see `Player.progressionEpochAt`. */
  progressionEpochAt?: string;
  companyId?: string;
  alignment?: 'face' | 'heel' | 'neutral';
  bio?: string;
  signatures?: WrestlerMove[];
  finishers?: WrestlerMove[];
}

export interface PlayerPatch {
  name?: string;
  currentWrestler?: string;
  alternateWrestler?: string;
  currentWrestlerId?: string | null;
  alternateWrestlerId?: string | null;
  imageUrl?: string;
  psnId?: string;
  divisionId?: string;
  /** Set alongside `divisionId` whenever the division actually changes. */
  divisionJoinedAt?: string;
  /** Restarts every progression track for the player (PRL-01). */
  progressionEpochAt?: string;
  companyId?: string;
  stableId?: string | null;
  tagTeamId?: string | null;
  alignment?: 'face' | 'heel' | 'neutral';
  userId?: string;
  canUploadVideos?: boolean;
  hasWrestlerRole?: boolean;
  bio?: string;
  signatures?: WrestlerMove[];
  finishers?: WrestlerMove[];

  // NICK-01: undefined removes the attribute (staged write only).
  nickname?: string;
  alternateNickname?: string;

  // BLD-03: the whole build is replaced on save.
  build?: WrestlerBuild;
}

/** The only way to write discipline state. See `players.updateDiscipline`. */
export interface PlayerDisciplinePatch {
  strikes: PlayerStrike[];
  deactivations: PlayerDeactivation[];
  /** null removes the attribute. */
  deactivatedAt: string | null;
  /** Omitted leaves it unchanged. */
  signupGuardKey?: string;
}

// ─── Tag Team input types ───────────────────────────────────────────

export interface TagTeamCreateInput {
  name: string;
  player1Id: string;
  player2Id: string;
  imageUrl?: string;
  status?: TagTeamStatus;
}

export interface TagTeamPatch {
  name?: string;
  player1WrestlerName?: string;
  player2WrestlerName?: string;
  imageUrl?: string;
  status?: TagTeamStatus;
  wins?: number;
  losses?: number;
  draws?: number;
  dissolvedAt?: string;
}

// ─── Stable input types ─────────────────────────────────────────────

export interface StableCreateInput {
  name: string;
  leaderId: string;
  memberIds: string[];
  imageUrl?: string;
  status?: StableStatus;
}

export interface StablePatch {
  name?: string;
  leaderId?: string;
  imageUrl?: string;
  status?: StableStatus;
  memberIds?: string[];
  wins?: number;
  losses?: number;
  draws?: number;
  disbandedAt?: string;
}

export interface StableInvitationCreateInput {
  stableId: string;
  invitedPlayerId: string;
  invitedByPlayerId: string;
  message?: string;
  expiresAt: string;
}

// ─── Overalls input types ───────────────────────────────────────────

export interface OverallSubmitInput {
  playerId: string;
  mainOverall: number;
  alternateOverall?: number;
}

export interface JoinedOverall extends WrestlerOverall {
  playerName: string;
  wrestlerName: string;
}

// ─── Transfer input types ───────────────────────────────────────────

export interface TransferCreateInput {
  playerId: string;
  fromDivisionId: string;
  toDivisionId: string;
  reason: string;
}

export interface TransferReviewInput {
  status: 'approved' | 'rejected';
  reviewedBy: string;
  reviewNote?: string;
}

// ─── Sub-interfaces ─────────────────────────────────────────────────

export interface StablesMethods {
  findById(stableId: string): Promise<Stable | null>;
  list(): Promise<Stable[]>;
  listByStatus(status: StableStatus): Promise<Stable[]>;
  findByPlayer(playerId: string): Promise<Stable | null>;
  create(input: StableCreateInput): Promise<Stable>;
  update(stableId: string, patch: StablePatch): Promise<Stable>;
  delete(stableId: string): Promise<void>;

  // Invitations
  findInvitationById(invitationId: string): Promise<StableInvitation | null>;
  listInvitationsByStable(stableId: string): Promise<StableInvitation[]>;
  listInvitationsByPlayer(playerId: string): Promise<StableInvitation[]>;
  listPendingInvitationsByPlayer(playerId: string): Promise<StableInvitation[]>;
  createInvitation(input: StableInvitationCreateInput): Promise<StableInvitation>;
  updateInvitation(invitationId: string, patch: Partial<StableInvitation>): Promise<StableInvitation>;
  deleteInvitation(invitationId: string): Promise<void>;
  deleteInvitationsByStable(stableId: string): Promise<void>;
}

export interface OverallsMethods {
  findByPlayerId(playerId: string): Promise<WrestlerOverall | null>;
  listAll(): Promise<WrestlerOverall[]>;
  submit(input: OverallSubmitInput): Promise<WrestlerOverall>;
}

export interface TransfersMethods {
  findById(requestId: string): Promise<TransferRequest | null>;
  list(): Promise<TransferRequest[]>;
  listByStatus(status: string): Promise<TransferRequest[]>;
  listByPlayer(playerId: string): Promise<TransferRequest[]>;
  listPendingByPlayer(playerId: string): Promise<TransferRequest[]>;
  create(input: TransferCreateInput): Promise<TransferRequest>;
  review(requestId: string, input: TransferReviewInput): Promise<TransferRequest>;
}

export interface WrestlersMethods
  extends CrudRepository<Wrestler, WrestlerCreateInput, WrestlerPatch> {
  listByPromotion(promotion: WrestlerPromotion): Promise<Wrestler[]>;
  listAvailable(): Promise<Wrestler[]>;
  findByName(promotion: WrestlerPromotion, name: string): Promise<Wrestler | null>;
  bulkCreate(inputs: WrestlerCreateInput[]): Promise<WrestlerImportResult>;
}

// ─── Aggregate interface ────────────────────────────────────────────

export interface RosterRepository {
  /**
   * `findById`, `list`, `findByUserId` and `update` treat a soft-deleted player
   * (see `Player.deletedAt`) as missing, so a new consumer cannot pick one up by
   * accident. `delete` removes the row outright and is only for undoing a
   * player that was never completed.
   */
  players: CrudRepository<Player, PlayerCreateInput, PlayerPatch> & {
    findByUserId(userId: string): Promise<Player | null>;
    /** For resolving names on history only: the row even if soft-deleted. */
    findByIdWithDeleted(playerId: string): Promise<Player | null>;
    /** For resolving names on history only: every row, soft-deleted included. */
    listWithDeleted(): Promise<Player[]>;
    /**
     * Writes discipline state only if `disciplineVersion` still equals
     * `expectedVersion` (0 means the attribute is absent), then bumps it.
     * Throws `ConcurrencyError` when the version moved on or the player is
     * missing or soft-deleted.
     */
    updateDiscipline(playerId: string, patch: PlayerDisciplinePatch, expectedVersion: number): Promise<Player>;
  };
  tagTeams: CrudRepository<TagTeam, TagTeamCreateInput, TagTeamPatch> & {
    /** Every tag team of every status, including dissolved ones. Unsorted. */
    listAll(): Promise<TagTeam[]>;
    listByStatus(status: TagTeamStatus): Promise<TagTeam[]>;
    listByPlayer(playerId: string): Promise<TagTeam[]>;
  };
  stables: StablesMethods;
  overalls: OverallsMethods;
  transfers: TransfersMethods;
  wrestlers: WrestlersMethods;
}
