/**
 * SHOP-02: moves pending shop effects into the player inventory.
 *
 * Before SHOP-02 a bought rehab or stamina top-up went on `Player.effects`
 * and waited there until it applied. Purchases now go into the InventoryItems
 * table instead, so this turns each pending `rehab` / `staminaTopUp` effect
 * into an `unused` inventory item and removes it from `Player.effects`, in one
 * unit of work per effect. Active injury shields are running effects, not
 * inventory, and are left where they are.
 *
 * The inventory row reuses the effect's `effectId` as its `itemId` and keeps
 * its `purchasedAt` and `purchaseKey`; the price comes from the purchase
 * ledger entry (0 if it can't be found). A re-run finds nothing pending and
 * does nothing.
 *
 * Dry run (prints the plan, changes nothing):
 *   AWS_PROFILE=league-szn npm run migrate-effects-to-inventory -- --stage devtest
 *
 * Write:
 *   AWS_PROFILE=league-szn npm run migrate-effects-to-inventory -- --stage devtest --apply
 *
 * Stage `dev` is production and `devtest` is the dev site. Stage `offline` uses
 * DynamoDB Local (DYNAMODB_ENDPOINT, default http://localhost:8000).
 */

import type { Repositories } from '../lib/repositories';
import { isConcurrentWriteError } from '../lib/repositories/errors';
import type { InventoryItem, Player, PlayerEffect, RehabEffect, StaminaTopUpEffect } from '../lib/repositories/types';

const SERVICE = 'wwe-2k-league-api';
const OFFLINE_STAGE = 'offline';
const STAGE_PATTERN = /^[a-zA-Z0-9-]+$/;

/** A racing write to the player row is retried this many times. */
const WRITE_ATTEMPTS = 3;

export interface ScriptOptions {
  stage: string;
  apply: boolean;
}

export type PendingEffect = RehabEffect | StaminaTopUpEffect;

export interface PlannedMove {
  playerId: string;
  effect: PendingEffect;
}

export interface MigrationResult {
  /** Pending effects found. */
  pending: number;
  /** Moved into the inventory (0 on a dry run). */
  moved: number;
  /** Players skipped because their row kept changing or the write failed. */
  failed: string[];
}

export function isPendingEffect(effect: PlayerEffect): effect is PendingEffect {
  return effect.kind === 'rehab' || effect.kind === 'staminaTopUp';
}

/** Every pending rehab / stamina top-up on the given players. Pure. */
export function planMoves(players: readonly Pick<Player, 'playerId' | 'effects'>[]): PlannedMove[] {
  const moves: PlannedMove[] = [];
  for (const player of players) {
    for (const effect of player.effects ?? []) {
      if (isPendingEffect(effect)) moves.push({ playerId: player.playerId, effect });
    }
  }
  return moves;
}

/** The `unused` inventory row for a pending effect. Pure. */
export function toInventoryItem(playerId: string, effect: PendingEffect, price: number): InventoryItem {
  return {
    playerId,
    itemId: effect.effectId,
    item: effect.kind,
    status: 'unused',
    purchasedAt: effect.purchasedAt,
    purchaseKey: effect.purchaseKey,
    price,
  };
}

async function priceOf(repos: Repositories, purchaseKey: string): Promise<number> {
  const entry = await repos.ledger.getByIdempotencyKey(purchaseKey);
  return entry && entry.amount < 0 ? -entry.amount : 0;
}

/**
 * Moves one player's pending effects, one unit of work each, reading the
 * player fresh every time so each removal is guarded on the current position.
 * Returns how many it moved.
 */
async function movePlayer(repos: Repositories, playerId: string): Promise<number> {
  let moved = 0;
  let conflicts = 0;
  for (;;) {
    const player = await repos.roster.players.findById(playerId);
    const effects = player?.effects ?? [];
    const index = effects.findIndex(isPendingEffect);
    if (index === -1) return moved;
    const effect = effects[index] as PendingEffect;
    const row = toInventoryItem(playerId, effect, await priceOf(repos, effect.purchaseKey));
    try {
      await repos.runInTransaction(async (tx) => {
        tx.addInventoryItem(row);
        tx.updatePlayerCondition(playerId, { useEffect: { effectId: effect.effectId, index } });
      });
      moved++;
    } catch (err) {
      if (!isConcurrentWriteError(err) || ++conflicts >= WRITE_ATTEMPTS) throw err;
    }
  }
}

/** Plans (and with `apply`, performs) the move for every player. */
export async function migrateEffectsToInventory(
  repos: Repositories,
  options: Pick<ScriptOptions, 'apply'>,
  log: (line: string) => void = console.log,
): Promise<MigrationResult> {
  const players = await repos.roster.players.list();
  const moves = planMoves(players);
  log(`Pending effects to move: ${moves.length}`);
  for (const { playerId, effect } of moves) {
    log(`  - ${playerId}: ${effect.kind} ${effect.effectId} (bought ${effect.purchasedAt})`);
  }

  if (!options.apply) {
    log('Dry run: nothing written. Add --apply to move these effects into the inventory.');
    return { pending: moves.length, moved: 0, failed: [] };
  }

  let moved = 0;
  const failed: string[] = [];
  for (const playerId of new Set(moves.map((move) => move.playerId))) {
    try {
      moved += await movePlayer(repos, playerId);
    } catch (err) {
      console.error(`Moving effects for ${playerId} failed:`, err);
      failed.push(playerId);
    }
  }
  log(`Moved ${moved} of ${moves.length} effects into the inventory.`);
  if (failed.length > 0) log(`Failed players (re-run to retry): ${failed.join(', ')}`);
  return { pending: moves.length, moved, failed };
}

export function parseArgs(args: string[]): ScriptOptions {
  let stage: string | undefined;
  let apply = false;

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--apply') {
      apply = true;
    } else if (arg === '--stage') {
      index++;
      stage = args[index];
    } else if (arg.startsWith('--stage=')) {
      stage = arg.slice('--stage='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!stage || !STAGE_PATTERN.test(stage)) {
    throw new Error('--stage <stage> is required (dev is production, devtest is the dev site)');
  }
  return { stage, apply };
}

/** Points the repositories at the stage's tables. Must run before they are loaded. */
function configureEnvironment(stage: string): void {
  if (stage === OFFLINE_STAGE) process.env.IS_OFFLINE = 'true';
  process.env.DB_DRIVER = 'dynamo';
  process.env.AWS_REGION ||= 'us-east-1';
  const tables: Record<string, string> = {
    PLAYERS_TABLE: 'players',
    LEDGER_TABLE: 'ledger',
    LEDGER_IDEMPOTENCY_TABLE: 'ledger-idempotency',
    INVENTORY_TABLE: 'inventory-items',
  };
  for (const [name, suffix] of Object.entries(tables)) {
    process.env[name] = `${SERVICE}-${suffix}-${stage}`;
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  configureEnvironment(options.stage);
  console.log(`Stage: ${options.stage}`);
  // Loaded only now: the table names are read when the module loads.
  const { getRepositories } = await import('../lib/repositories');
  const result = await migrateEffectsToInventory(getRepositories(), options);
  if (result.failed.length > 0) process.exit(1);
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
