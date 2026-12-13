import type { DivisionPatch } from './LeagueOpsRepository';
import type { FactionMessage, FactionDirectMessage } from './factionMessages';
import type { PostLedgerEntryInput, StagedLedgerEntry } from './ledger';
import type { GmInterferenceRequest, GmInterferenceResolution } from './gmInterference'; // ECO-09
import type { Injury, InjuryPatch, PlayerConditionGuard, PlayerConditionPatch } from './injuries'; // INJ-03
import type { InventoryItemApplication } from './inventory'; // SHOP-01
import type { InventoryItem } from './types'; // SHOP-01
import type {
  Rivalry,
  RivalryMessage,
  RivalryNote,
  RivalryParticipant,
  RivalryPatch,
} from './rivalries';
import type {
  ChallengeStatus,
  Contract,
  ContractPatch,
  ContractStatus,
  PlayerProgression,
  ProgressionConsideration,
  ProgressionEvent,
  TagTeam,
} from './types';

/** Computed fields used to create a PlayerProgression row that does not exist yet. */
export type ProgressionConsiderationSeed = Pick<PlayerProgression, 'progressPct' | 'goals' | 'computedAt'>;

/**
 * Record delta for player/season standings.
 * Positive values increment; negative decrement.
 */
export interface RecordDelta {
  wins?: number;
  losses?: number;
  draws?: number;
}

/**
 * Write-time guard for `updateMatch`. A failed guard fails the whole unit of
 * work with `ConcurrencyError`. Both kinds also require the match to exist.
 *
 * - `notCompleted`: the stored status is not `completed`.
 * - `unchangedSince`: the stored `updatedAt` still equals the value the caller
 *   read. Pass `undefined` for a legacy row that has no `updatedAt`.
 */
export type MatchWriteCondition =
  | { kind: 'notCompleted' }
  | { kind: 'unchangedSince'; updatedAt: string | undefined };

/**
 * Refuse the write unless every given field still holds the expected value:
 * - `disciplineVersion`: the stored version (a missing attribute counts as 0).
 * - `divisionId`: the stored division, e.g. a call-up moving a player out of it.
 * The player must exist whenever a condition is given.
 */
export interface PlayerWriteCondition {
  disciplineVersion?: number;
  divisionId?: string;
}

/**
 * Refuse the division write unless the stored `isDefaultForNewWrestlers`
 * still equals this value (a missing attribute counts as `false`).
 */
export interface DivisionWriteCondition {
  isDefaultForNewWrestlers: boolean;
}

/**
 * A unit of work that stages mutations across multiple aggregates and commits
 * them atomically (within the limits of the underlying store).
 *
 * DynamoDB implementation: stages TransactWriteItems, flushes in ≤100-item
 * chunks. Sequential chunks are NOT globally atomic — same as today's
 * recordResult.ts behaviour (see plan §"Transaction boundary").
 *
 * InMemory implementation: stages mutations, applies on commit, discards on
 * rollback.
 *
 * Reads inside the UoW go straight through to the DB — no read-your-own-writes
 * across staged operations.
 */
export interface UnitOfWork {
  /** Stage a player field update (SET fields), optionally guarded by `condition`. */
  updatePlayer(playerId: string, patch: Record<string, unknown>, condition?: PlayerWriteCondition): void;

  /**
   * Stage a player record increment/decrement. The player must exist or the
   * whole unit of work fails, so a caller working from stored IDs that may be
   * stale (such as rolling back an old match) must filter them first.
   */
  incrementPlayerRecord(playerId: string, delta: RecordDelta): void;

  /** Stage a player field removal (REMOVE field, SET updatedAt). */
  clearPlayerField(playerId: string, field: string): void;

  /** Stage a player tagTeamId SET with condition (attribute_not_exists OR null). */
  setPlayerTagTeamId(playerId: string, tagTeamId: string): void;

  /**
   * Stage creating a new tag team row. Fails the whole unit of work with
   * `ConcurrencyError` if a row with the same `tagTeamId` already exists.
   */
  createTagTeam(tagTeam: TagTeam): void;

  /** Stage a tag team field update. */
  updateTagTeam(tagTeamId: string, patch: Record<string, unknown>): void;

  /** Stage a tag team hard delete. */
  deleteTagTeam(tagTeamId: string): void;

  /**
   * Stage a division field update. The row must exist; with `condition`, the
   * stored default flag must also match, or the whole unit of work fails
   * with `ConcurrencyError`.
   */
  updateDivision(divisionId: string, patch: DivisionPatch, condition?: DivisionWriteCondition): void;

  /** Stage a championship field update. */
  updateChampionship(championshipId: string, patch: Record<string, unknown>): void;

  /** Stage REMOVE currentChampion + version bump. */
  removeChampion(championshipId: string): void;

  /** Stage closing a championship reign (SET lostDate, daysHeld). */
  closeReign(championshipId: string, wonDate: string, lostDate: string, daysHeld: number): void;

  /** Stage opening a new championship reign (PUT history entry). */
  startReign(entry: Record<string, unknown>): void;

  /** Stage incrementing defense count on a reign. */
  incrementDefenses(championshipId: string, wonDate: string): void;

  /** Stage a challenge field update, refused unless the status is still `expectedStatus` when given. */
  updateChallenge(challengeId: string, patch: Record<string, unknown>, expectedStatus?: ChallengeStatus): void;

  /** Stage creating a new challenge. */
  createChallenge(challenge: Record<string, unknown>): void;

  /** Stage a season standing increment/decrement. */
  incrementStanding(seasonId: string, playerId: string, delta: RecordDelta): void;

  /** Stage a match field update, optionally guarded by `condition`. */
  updateMatch(
    matchId: string,
    date: string,
    patch: Record<string, unknown>,
    condition?: MatchWriteCondition,
  ): void;

  /**
   * Stage a PUT into the faction-channel messages table.
   * Caller is responsible for generating `messageId` and `createdAt` and for
   * verifying that the author is an active member of the faction.
   */
  appendFactionMessage(message: FactionMessage): void;

  /**
   * Stage a PUT into the faction direct-messages table.
   * Caller passes a fully-built record (including `threadKey` from
   * `buildThreadKey(...)`). The UoW does not validate membership.
   */
  appendFactionDirectMessage(message: FactionDirectMessage): void;

  // ── Rivalries (RIV-01) ───────────────────────────────────────────
  /**
   * Stage the META row + every PARTICIPANT row for a new rivalry. The
   * caller owns id/timestamp generation so this method can be combined
   * with related writes (e.g. a system message) in one transaction.
   */
  createRivalry(rivalry: Rivalry): void;

  /** Stage an update against a rivalry's META row. */
  updateRivalry(rivalryId: string, patch: RivalryPatch): void;

  /** Stage a PUT for one participant row on an existing rivalry. */
  addRivalryParticipant(rivalryId: string, participant: RivalryParticipant): void;

  /** Stage a DELETE for one participant row. */
  removeRivalryParticipant(rivalryId: string, playerId: string): void;

  /** Stage a PUT into the rivalry messages table. */
  appendRivalryMessage(message: RivalryMessage): void;

  /** Stage a PUT into the rivalry notes table. */
  createRivalryNote(note: RivalryNote): void;

  /**
   * Stage deletion of a rivalry's META row plus every PARTICIPANT row.
   * Caller passes the full participant playerId list so the UoW can build
   * the per-participant SKs without an extra Query.
   */
  deleteRivalry(rivalryId: string, participantPlayerIds: string[]): void;

  /** Stage deletion of one rivalry message row. */
  deleteRivalryMessage(message: RivalryMessage): void;

  /** Stage deletion of one rivalry note row. */
  deleteRivalryNote(note: RivalryNote): void;

  // ── Match ratings (RIV-20) ───────────────────────────────────────
  /**
   * Stage a PUT for a single user's rating on a single match. The PUT
   * carries a `attribute_not_exists(matchId)` ConditionExpression so a
   * duplicate `(matchId, userId)` rating fails the transaction; the
   * commit path surfaces this as `RatingAlreadyExistsError`.
   */
  createMatchRating(input: { matchId: string; userId: string; rating: number }): void;

  // ── Progression (CUP-01) ─────────────────────────────────────────
  /**
   * Stage the same write as `progression.upsertPlayerProgression`: SET the
   * computed fields (creating the row if needed) and keep an existing
   * `consideration` unless `progression` carries one.
   */
  upsertPlayerProgression(progression: PlayerProgression): void;

  /** Stage a PUT into the progression events table. Caller owns `eventId` and `createdAt`. */
  appendProgressionEvent(event: ProgressionEvent): void;

  /** Stage deleting one player's row on a track (CUP-06). A missing row is not an error. */
  deletePlayerProgression(playerId: string, trackId: string): void;

  /**
   * Stage setting `consideration` on a PlayerProgression row. Fails with
   * `ConcurrencyError('PlayerProgression', 'playerId/trackId')` at commit when
   * the row already has a consideration, so a racing re-mark cannot write a
   * second event. Without `seed` the row must already exist (same error
   * otherwise). With `seed`, a missing row is created from it; the seed's
   * computed fields never overwrite an existing row's values.
   */
  setProgressionConsideration(
    playerId: string,
    trackId: string,
    consideration: ProgressionConsideration,
    seed?: ProgressionConsiderationSeed,
  ): void;

  /**
   * Stage removing `consideration` from a PlayerProgression row. Fails with
   * `ConcurrencyError('PlayerProgression', 'playerId/trackId')` at commit when
   * the row has no consideration (or does not exist).
   */
  clearProgressionConsideration(playerId: string, trackId: string): void;

  /**
   * Stage assigning a wrestler to a player's primary or alternate slot.
   * Sets `isInUse=true` (string on-disk), `assignedPlayerId`, `assignedSlot`.
   * Fails with `ConcurrencyError` if the wrestler is missing or held by a
   * different player at commit time.
   */
  assignWrestlerToPlayer(params: {
    wrestlerId: string;
    playerId: string;
    slot: 'primary' | 'alternate';
  }): void;

  /**
   * Stage releasing a wrestler from its current player assignment.
   * Sets `isInUse=false` (string on-disk), REMOVEs `assignedPlayerId`, `assignedSlot`.
   * With `expectedPlayerId`, fails with `ConcurrencyError` unless that player
   * still holds the wrestler at commit time.
   */
  releaseWrestlerFromPlayer(params: { wrestlerId: string; expectedPlayerId?: string }): void;

  // ── Ledger (ECO-02) ──────────────────────────────────────────────
  /**
   * Stage one money movement: an idempotency row (`attribute_not_exists`), the
   * append-only ledger entry and the change to `Player.balance`, all in the
   * same transaction. A negative balance is allowed.
   *
   * At commit the player's balance is read (consistent read) to fill
   * `balanceAfter`, and the balance write is guarded on that value, so a
   * concurrent posting fails this unit of work with
   * `ConcurrencyError('Player', playerId)`; retrying is safe.
   *
   * Throws at commit, and nothing in the unit of work is written:
   * - `DuplicatePostingError` when the key was already used ("already done");
   * - `NotFoundError` when the player does not exist (or is soft-deleted);
   * - `InvalidLedgerPostingError` when the same unit of work also writes the
   *   player row another way (one DynamoDB operation per item), or the
   *   postings alone exceed one 100-item transaction.
   * Throws `InvalidLedgerPostingError` immediately for a zero or fractional
   * amount, a bad key, or a key already staged in this unit of work.
   *
   * Several postings for one player in one unit of work are fine: they apply
   * in staging order and share one balance write. Ledger writes are flushed in
   * the first transaction chunk, so they never split across chunks.
   *
   * ECO-08: `appendPlayerEffects` appends shop effects to `Player.effects` in
   * that same balance write, so a purchase and its effect commit together.
   */
  postLedgerEntry(input: PostLedgerEntryInput): StagedLedgerEntry;

  // ── GM interference (ECO-09) ─────────────────────────────────────
  /**
   * Stage creating a request row. Fails the whole unit of work with
   * `ConcurrencyError('GmInterference', requestId)` if the id already exists.
   */
  createGmInterferenceRequest(request: GmInterferenceRequest): void;

  /**
   * Stage resolving a request. The row must exist and still be `pending`, or
   * the whole unit of work fails with `ConcurrencyError('GmInterference', requestId)`.
   */
  resolveGmInterferenceRequest(requestId: string, resolution: GmInterferenceResolution): void;

  // ── Stamina & injuries (INJ-03) ──────────────────────────────────
  /**
   * Stage writing `stamina` and/or `currentInjury` on a player
   * (`currentInjury: null` removes it). The player must exist and not be
   * soft-deleted; with `guard`, the stored values must also still match.
   * Either failure fails the whole unit of work with
   * `ConcurrencyError('Player', playerId)`.
   *
   * It may share a unit of work with `incrementPlayerRecord` for the same
   * player: the DynamoDB store merges both into one write (one operation per
   * item), so a result can record the win/loss and the drain together. Any
   * other write to that player in the same unit of work (`updatePlayer`,
   * `clearPlayerField`, `postLedgerEntry`, ...) fails at commit with
   * `InvalidInjuryWriteError` (or `InvalidLedgerPostingError` for a posting):
   * put money in its own unit of work, as match pay does.
   *
   * Throws `InvalidInjuryWriteError` immediately for an empty patch, a
   * negative stamina, or a second condition write for the same player.
   */
  updatePlayerCondition(playerId: string, patch: PlayerConditionPatch, guard?: PlayerConditionGuard): void;

  /**
   * Stage creating an injury row. Fails the whole unit of work with
   * `ConcurrencyError('Injury', injuryRowId(playerId, startedAt))` if the row
   * already exists.
   */
  putInjury(injury: Injury): void;

  /**
   * Stage editing an open injury row (no `endedAt` yet): change its dates or
   * severity, end it, and/or append to `changes[]`. A missing or already
   * ended row fails the whole unit of work with
   * `ConcurrencyError('Injury', injuryRowId(playerId, startedAt))`, so two
   * racing heals or a heal racing the weekly recovery end it only once.
   */
  updateInjury(playerId: string, startedAt: string, patch: InjuryPatch): void;

  // ── Contracts (ECO-03) ──────────────────────────────────────────
  /**
   * Stage creating a contract row (build it with `buildContract`). Fails the
   * whole unit of work with `ConcurrencyError` if the id already exists.
   */
  createContract(contract: Contract): void;

  /**
   * Stage a contract update. The row must exist and its stored status must
   * still equal `expectedStatus`, or the whole unit of work fails with
   * `ConcurrencyError`. `null` in the patch removes the attribute.
   * With `expectedMatchesPlayed` (ECO-05), the stored `matchesPlayed` must
   * also still equal it, so two results never count over each other.
   */
  updateContract(
    contractId: string,
    patch: ContractPatch,
    expectedStatus: ContractStatus,
    expectedMatchesPlayed?: number,
  ): void;

  /**
   * Stage setting `player.activeContractId`. Fails with `ConcurrencyError`
   * unless the player exists and has no active contract at commit time.
   */
  setPlayerActiveContract(playerId: string, contractId: string): void;

  /**
   * Stage removing `player.activeContractId`. Fails with `ConcurrencyError`
   * unless it still equals `expectedContractId` at commit time.
   */
  clearPlayerActiveContract(playerId: string, expectedContractId: string): void;

  // ── Sim record (SREC-01) ─────────────────────────────────────────
  /**
   * Stage a sim record increment/decrement on a player: `simWins`,
   * `simLosses`, `simDraws` (a missing field counts as 0). Same rules as
   * `incrementPlayerRecord`: the player must exist, and a condition write
   * (`updatePlayerCondition`) for the same player merges into it. Do not
   * stage both this and `incrementPlayerRecord` for one player in one unit
   * of work.
   */
  incrementPlayerSimRecord(playerId: string, delta: RecordDelta): void;

  /**
   * Stage a season standing sim record increment/decrement (`simWins`,
   * `simLosses`, `simDraws`). A new standing row starts with an official
   * 0-0-0 record.
   */
  incrementSimStanding(seasonId: string, playerId: string, delta: RecordDelta): void;

  // ── Inventory (SHOP-01) ─────────────────────────────────────────
  /**
   * Stage adding a bought item to a player's inventory. Fails the whole unit
   * of work with `ConcurrencyError('InventoryItem', inventoryRowId(playerId, itemId))`
   * if the row already exists. Throws `InvalidInventoryWriteError`
   * immediately for a row missing its keys, an unknown item or status, or a
   * bad price.
   */
  addInventoryItem(item: InventoryItem): void;

  /**
   * Stage marking an item used: status `applied`, plus when, on what and
   * what it did. The row must exist and still be `unused`, or the whole unit
   * of work fails with `ConcurrencyError('InventoryItem', inventoryRowId(playerId, itemId))`,
   * so an item can be used only once.
   */
  markInventoryItemApplied(playerId: string, itemId: string, application: InventoryItemApplication): void;

  /**
   * SHOP-03: stage putting an applied item back to `unused` (its sim boost was
   * refunded), removing `appliedAt`, `appliedTarget` and `outcome`. The row
   * must still be `applied` on `appliedTarget`, or the whole unit of work
   * fails with `ConcurrencyError('InventoryItem', inventoryRowId(playerId, itemId))`,
   * so a repeated refund never returns it twice.
   */
  returnInventoryItem(playerId: string, itemId: string, appliedTarget: string): void;

  /**
   * SHOP-03: stage marking an item `refunded` at `refundedAt` (an admin gave
   * the money back). The row must exist and not be refunded already, or the
   * whole unit of work fails with `ConcurrencyError('InventoryItem', ...)`.
   */
  markInventoryItemRefunded(playerId: string, itemId: string, refundedAt: string): void;
  // ── end Inventory (SHOP-01) ─────────────────────────────────────

  /** Flush all staged operations. */
  commit(): Promise<void>;

  /** Discard all staged operations. */
  rollback(): Promise<void>;
}

export type UnitOfWorkFactory = <T>(fn: (tx: UnitOfWork) => Promise<T>) => Promise<T>;
