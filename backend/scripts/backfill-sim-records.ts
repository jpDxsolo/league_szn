/**
 * Backfills SREC-04: simulated matches recorded before SREC-01 counted
 * towards the official W/L/D. This moves those results onto the sim record
 * (`simWins`, `simLosses`, `simDraws`) on Players and SeasonStandings.
 *
 * For every completed match with `resultSource: 'simulation'` that has not
 * been migrated yet, each participant's result is taken off the official
 * counters and added to the sim counters, through the unit of work.
 *
 * Rules:
 *   - An official counter never goes below 0. That one decrement is logged
 *     and skipped; the sim side is still added, so the sim record always
 *     matches a recount of sim results (and deleteMatch can't drive it
 *     negative later).
 *   - A player who is missing or deleted is logged and skipped entirely.
 *   - Re-runs are safe. A match is written in two steps, because DynamoDB
 *     won't touch one item twice in a transaction:
 *       1. official decrements + `simRecordOfficialRemoved: true` on the match
 *       2. sim increments + `simRecordMigrated: true` on the match
 *     A match with `simRecordMigrated` is skipped. A match stuck between the
 *     steps only gets step 2 on the next run.
 *   - Sim results recorded after SREC-01 was deployed are already on the sim
 *     record. Pass `--before <ISO time of the SREC-01 deploy>` so they are
 *     left alone. `--apply` refuses to run without `--before`, so they can't
 *     be counted twice; a dry run without it is allowed and prints a warning.
 *   - Negative sim counters (an old sim match deleted after SREC-01 but
 *     before this backfill) are reported, not fixed.
 *
 * Dry run (prints the per-player tables, changes nothing):
 *   AWS_PROFILE=league-szn STAGE=devtest npm run backfill-sim-records -- --before 2026-12-13T20:00:00Z
 *
 * Write:
 *   AWS_PROFILE=league-szn STAGE=devtest npm run backfill-sim-records -- --before 2026-12-13T20:00:00Z --apply
 *
 * STAGE `dev` is production and `devtest` is the dev site. STAGE `offline`
 * uses DynamoDB Local (DYNAMODB_ENDPOINT, default http://localhost:8000).
 */

import { ConcurrencyError } from '../lib/repositories/errors';
import type { Repositories } from '../lib/repositories/registry';
import type { Match, Player, SeasonStanding } from '../lib/repositories/types';
import type { RecordDelta } from '../lib/repositories/unitOfWork';

const DEFAULT_SERVICE = 'wwe-2k-league-api';
const OFFLINE_STAGE = 'offline';
const STAGE_PATTERN = /^[a-zA-Z0-9-]+$/;

export interface ScriptOptions {
  apply: boolean;
  /** Only migrate results recorded before this ISO time. */
  before?: string;
}

export type ScriptRepositories = Pick<Repositories, 'roster' | 'competition' | 'season' | 'runInTransaction'>;

type Counter = 'wins' | 'losses' | 'draws';
const COUNTERS: readonly Counter[] = ['wins', 'losses', 'draws'];
const SIM_FIELD: Record<Counter, 'simWins' | 'simLosses' | 'simDraws'> = {
  wins: 'simWins',
  losses: 'simLosses',
  draws: 'simDraws',
};

export interface Tally {
  wins: number;
  losses: number;
  draws: number;
}

/** A match row with the two backfill markers. */
type BackfillMatch = Match & { simRecordOfficialRemoved?: boolean; simRecordMigrated?: boolean };

export interface RecordRow {
  playerId: string;
  /** Set on season standing rows. */
  seasonId?: string;
  name: string;
  /** Official record before the backfill. */
  official: Tally;
  /** Taken off the official record. */
  officialRemoved: Tally;
  /** Added to the sim record. */
  simAdded: Tally;
  /** Official decrements skipped because the counter would go below 0. */
  skipped: Tally;
}

export interface SkipEntry {
  matchId: string;
  playerId: string;
  seasonId?: string;
  counter?: Counter;
  reason: string;
}

export interface NegativeSimEntry {
  playerId: string;
  seasonId?: string;
  field: 'simWins' | 'simLosses' | 'simDraws';
  value: number;
}

export interface RunResult {
  /** Completed sim matches found. */
  simMatches: number;
  alreadyMigrated: number;
  /** Left alone by `--before`. */
  afterCutoff: number;
  toMigrate: number;
  players: RecordRow[];
  seasonPlayers: RecordRow[];
  skipped: SkipEntry[];
  negativeSim: NegativeSimEntry[];
  /** Matches fully migrated by this run (0 on a dry run). */
  migrated: number;
  /** Matches that changed since the scan and were left for a re-run. */
  conflicts: string[];
}

interface MatchPlan {
  match: BackfillMatch;
  /** Step 1 already ran on an earlier run. */
  officialAlreadyRemoved: boolean;
  officialPlayer: Array<{ playerId: string; delta: RecordDelta }>;
  officialStanding: Array<{ seasonId: string; playerId: string; delta: RecordDelta }>;
  simPlayer: Array<{ playerId: string; delta: RecordDelta }>;
  simStanding: Array<{ seasonId: string; playerId: string; delta: RecordDelta }>;
}

// ─── Arguments and environment ──────────────────────────────────────

export function parseArgs(args: string[]): ScriptOptions {
  let apply = false;
  let before: string | undefined;

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--apply') {
      apply = true;
    } else if (arg === '--dry-run') {
      apply = false;
    } else if (arg === '--before') {
      index++;
      before = args[index];
    } else if (arg.startsWith('--before=')) {
      before = arg.slice('--before='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (before !== undefined && Number.isNaN(Date.parse(before))) {
    throw new Error('--before needs an ISO time, e.g. 2026-12-13T20:00:00Z');
  }
  // Without a cutoff, sim results already on the sim record would be counted twice.
  if (apply && before === undefined) {
    throw new Error('--apply needs --before <ISO time of the SREC-01 deploy>');
  }
  return before === undefined ? { apply } : { apply, before };
}

/**
 * Reads STAGE and fills in the env the repositories need (table names,
 * driver, region). Must run before the repositories are imported.
 */
export function configureEnvironment(env: NodeJS.ProcessEnv): string {
  const stage = env.STAGE;
  if (!stage || !STAGE_PATTERN.test(stage)) {
    throw new Error('Set STAGE (dev is production, devtest is the dev site, offline is DynamoDB Local)');
  }
  const service = env.SERVICE_NAME || DEFAULT_SERVICE;
  env.DB_DRIVER ||= 'dynamo';
  env.AWS_REGION ||= 'us-east-1';
  if (stage === OFFLINE_STAGE) env.IS_OFFLINE ||= 'true';
  env.PLAYERS_TABLE ||= `${service}-players-${stage}`;
  env.MATCHES_TABLE ||= `${service}-matches-${stage}`;
  env.SEASONS_TABLE ||= `${service}-seasons-${stage}`;
  env.SEASON_STANDINGS_TABLE ||= `${service}-season-standings-${stage}`;
  return stage;
}

// ─── Planning (no writes) ───────────────────────────────────────────

function emptyTally(): Tally {
  return { wins: 0, losses: 0, draws: 0 };
}

function toDelta(tally: Tally, sign: 1 | -1): RecordDelta {
  const delta: RecordDelta = {};
  for (const counter of COUNTERS) {
    if (tally[counter]) delta[counter] = sign * tally[counter];
  }
  return delta;
}

function hasAny(tally: Tally): boolean {
  return COUNTERS.some((counter) => tally[counter] !== 0);
}

/** The W/L/D each participant got from a match, as recordMatchResult counts it. */
export function matchTallies(match: Pick<Match, 'winners' | 'losers' | 'isDraw'>): Map<string, Tally> {
  const tallies = new Map<string, Tally>();
  const add = (playerId: string, counter: Counter) => {
    const tally = tallies.get(playerId) ?? emptyTally();
    tally[counter]++;
    tallies.set(playerId, tally);
  };
  const isDraw = match.isDraw === true;
  for (const playerId of match.winners ?? []) add(playerId, isDraw ? 'draws' : 'wins');
  if (!isDraw) {
    for (const playerId of match.losers ?? []) add(playerId, 'losses');
  }
  return tallies;
}

/** When the result was recorded (same rule as lib/matchTime `matchResultTime`). */
function resultTime(match: Pick<Match, 'completedAt' | 'date'>): string {
  return match.completedAt ?? match.date;
}

function standingKey(seasonId: string, playerId: string): string {
  return `${seasonId}#${playerId}`;
}

function newRow(playerId: string, name: string, official: Tally, seasonId?: string): RecordRow {
  return {
    playerId,
    ...(seasonId !== undefined && { seasonId }),
    name,
    official: { ...official },
    officialRemoved: emptyTally(),
    simAdded: emptyTally(),
    skipped: emptyTally(),
  };
}

function officialOf(row: Pick<Player | SeasonStanding, 'wins' | 'losses' | 'draws'> | undefined): Tally {
  return { wins: row?.wins ?? 0, losses: row?.losses ?? 0, draws: row?.draws ?? 0 };
}

function findNegativeSim(
  rows: ReadonlyArray<Pick<Player | SeasonStanding, 'playerId' | 'simWins' | 'simLosses' | 'simDraws'> & { seasonId?: string }>,
): NegativeSimEntry[] {
  const found: NegativeSimEntry[] = [];
  for (const row of rows) {
    for (const counter of COUNTERS) {
      const field = SIM_FIELD[counter];
      const value = row[field] ?? 0;
      if (value < 0) {
        found.push({ playerId: row.playerId, ...(row.seasonId !== undefined && { seasonId: row.seasonId }), field, value });
      }
    }
  }
  return found;
}

// ─── Output ─────────────────────────────────────────────────────────

function formatTally(tally: Tally): string {
  return `${tally.wins}-${tally.losses}-${tally.draws}`;
}

function printTable(title: string, rows: readonly RecordRow[]): void {
  console.log(`\n${title}: ${rows.length}`);
  if (rows.length === 0) return;
  const header = ['Player', 'Season', 'Official now', 'Official -', 'Official after', 'Sim +', 'Skipped'];
  const lines = rows.map((row) => {
    const after: Tally = {
      wins: row.official.wins - row.officialRemoved.wins,
      losses: row.official.losses - row.officialRemoved.losses,
      draws: row.official.draws - row.officialRemoved.draws,
    };
    return [
      `${row.name} (${row.playerId})`,
      row.seasonId ?? '-',
      formatTally(row.official),
      formatTally(row.officialRemoved),
      formatTally(after),
      formatTally(row.simAdded),
      hasAny(row.skipped) ? formatTally(row.skipped) : '',
    ];
  });
  const widths = header.map((cell, column) => Math.max(cell.length, ...lines.map((line) => line[column].length)));
  const format = (cells: string[]) => cells.map((cell, column) => cell.padEnd(widths[column])).join('  ').trimEnd();
  console.log(`  ${format(header)}`);
  for (const line of lines) console.log(`  ${format(line)}`);
}

// ─── Run ────────────────────────────────────────────────────────────

export async function run(repos: ScriptRepositories, options: ScriptOptions): Promise<RunResult> {
  const result: RunResult = {
    simMatches: 0,
    alreadyMigrated: 0,
    afterCutoff: 0,
    toMigrate: 0,
    players: [],
    seasonPlayers: [],
    skipped: [],
    negativeSim: [],
    migrated: 0,
    conflicts: [],
  };

  const [completed, players, seasons] = await Promise.all([
    repos.competition.matches.listCompleted(),
    repos.roster.players.list(),
    repos.season.seasons.list(),
  ]);
  const standings = (await Promise.all(seasons.map((season) => repos.season.standings.listBySeason(season.seasonId)))).flat();

  const playersById = new Map(players.map((player) => [player.playerId, player]));
  const standingsByKey = new Map(standings.map((standing) => [standingKey(standing.seasonId, standing.playerId), standing]));
  result.negativeSim = findNegativeSim([...players, ...standings]);

  // Official counters as they will be after the moves planned so far.
  const officialLeft = new Map<string, Tally>();
  const playerRows = new Map<string, RecordRow>();
  const standingRows = new Map<string, RecordRow>();
  const cutoff = options.before === undefined ? undefined : Date.parse(options.before);

  const simMatches = (completed as BackfillMatch[])
    .filter((match) => match.resultSource === 'simulation')
    .sort((a, b) => resultTime(a).localeCompare(resultTime(b)) || a.matchId.localeCompare(b.matchId));
  result.simMatches = simMatches.length;

  const plans: MatchPlan[] = [];
  for (const match of simMatches) {
    if (match.simRecordMigrated) {
      result.alreadyMigrated++;
      continue;
    }
    if (cutoff !== undefined && Date.parse(resultTime(match)) >= cutoff) {
      result.afterCutoff++;
      continue;
    }

    const plan: MatchPlan = {
      match,
      officialAlreadyRemoved: match.simRecordOfficialRemoved === true,
      officialPlayer: [],
      officialStanding: [],
      simPlayer: [],
      simStanding: [],
    };

    for (const [playerId, tally] of matchTallies(match)) {
      const player = playersById.get(playerId);
      if (!player) {
        result.skipped.push({ matchId: match.matchId, playerId, reason: 'player missing or deleted' });
        continue;
      }

      const targets: Array<{ key: string; seasonId?: string; official: Tally; rows: Map<string, RecordRow> }> = [
        { key: playerId, official: officialOf(player), rows: playerRows },
      ];
      if (match.seasonId) {
        const key = standingKey(match.seasonId, playerId);
        targets.push({ key, seasonId: match.seasonId, official: officialOf(standingsByKey.get(key)), rows: standingRows });
      }

      for (const target of targets) {
        let row = target.rows.get(target.key);
        if (!row) {
          row = newRow(playerId, player.name, target.official, target.seasonId);
          target.rows.set(target.key, row);
        }
        const left = officialLeft.get(`${target.seasonId ?? ''}|${target.key}`) ?? { ...target.official };
        const removed = emptyTally();
        for (const counter of COUNTERS) {
          const amount = tally[counter];
          if (!amount) continue;
          row.simAdded[counter] += amount;
          if (plan.officialAlreadyRemoved) continue;
          if (left[counter] < amount) {
            row.skipped[counter] += amount;
            result.skipped.push({
              matchId: match.matchId,
              playerId,
              ...(target.seasonId !== undefined && { seasonId: target.seasonId }),
              counter,
              reason: `official ${counter} is ${left[counter]}, would go below 0`,
            });
            continue;
          }
          left[counter] -= amount;
          removed[counter] += amount;
          row.officialRemoved[counter] += amount;
        }
        officialLeft.set(`${target.seasonId ?? ''}|${target.key}`, left);

        if (target.seasonId === undefined) {
          if (hasAny(removed)) plan.officialPlayer.push({ playerId, delta: toDelta(removed, -1) });
          plan.simPlayer.push({ playerId, delta: toDelta(tally, 1) });
        } else {
          if (hasAny(removed)) plan.officialStanding.push({ seasonId: target.seasonId, playerId, delta: toDelta(removed, -1) });
          plan.simStanding.push({ seasonId: target.seasonId, playerId, delta: toDelta(tally, 1) });
        }
      }
    }
    plans.push(plan);
  }

  result.toMigrate = plans.length;
  result.players = [...playerRows.values()];
  result.seasonPlayers = [...standingRows.values()];

  console.log(`Completed sim matches: ${result.simMatches}`);
  console.log(`  already migrated: ${result.alreadyMigrated}`);
  if (options.before === undefined) {
    console.log('  no --before given: every unmigrated sim match is treated as recorded before SREC-01');
  } else {
    console.log(`  recorded on or after ${options.before} (left alone): ${result.afterCutoff}`);
  }
  console.log(`  to migrate: ${result.toMigrate}`);
  printTable('Players', result.players);
  printTable('Season standings', result.seasonPlayers);
  if (result.skipped.length > 0) {
    console.log(`\nSkipped: ${result.skipped.length}`);
    for (const skip of result.skipped) {
      const where = skip.seasonId ? ` in season ${skip.seasonId}` : '';
      console.log(`  - match ${skip.matchId}, player ${skip.playerId}${where}: ${skip.reason}`);
    }
  }
  if (result.negativeSim.length > 0) {
    console.log(`\nNegative sim counters (not fixed, check by hand): ${result.negativeSim.length}`);
    for (const entry of result.negativeSim) {
      const where = entry.seasonId ? ` in season ${entry.seasonId}` : '';
      console.log(`  - player ${entry.playerId}${where}: ${entry.field} = ${entry.value}`);
    }
  }

  if (!options.apply) {
    console.log('\nDry run: nothing written. Add --apply to move these results.');
    return result;
  }

  for (const plan of plans) {
    const { matchId, date, updatedAt } = plan.match;
    try {
      if (!plan.officialAlreadyRemoved) {
        await repos.runInTransaction(async (tx) => {
          tx.updateMatch(matchId, date, { simRecordOfficialRemoved: true }, { kind: 'unchangedSince', updatedAt });
          for (const move of plan.officialPlayer) tx.incrementPlayerRecord(move.playerId, move.delta);
          for (const move of plan.officialStanding) tx.incrementStanding(move.seasonId, move.playerId, move.delta);
        });
      }
      await repos.runInTransaction(async (tx) => {
        // A resumed match is guarded like step 1; a fresh one was just written by step 1.
        tx.updateMatch(
          matchId,
          date,
          { simRecordMigrated: true },
          plan.officialAlreadyRemoved ? { kind: 'unchangedSince', updatedAt } : undefined,
        );
        for (const move of plan.simPlayer) tx.incrementPlayerSimRecord(move.playerId, move.delta);
        for (const move of plan.simStanding) tx.incrementSimStanding(move.seasonId, move.playerId, move.delta);
      });
      result.migrated++;
    } catch (err) {
      if (!(err instanceof ConcurrencyError)) throw err;
      result.conflicts.push(matchId);
      console.log(`  skipped match ${matchId}: changed since the scan (${err.message}); run again`);
    }
  }

  console.log(`\nMigrated ${result.migrated} of ${result.toMigrate} matches.`);
  return result;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const stage = configureEnvironment(process.env);
  console.log(`Stage: ${stage}`);
  // Imported here so the table names above are set first.
  const { getRepositories } = await import('../lib/repositories');
  await run(getRepositories(), options);
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
