import { APIGatewayProxyEvent, APIGatewayProxyHandler } from 'aws-lambda';
import { getRepositories } from '../../lib/repositories';
import { badRequest, forbidden, success, serverError } from '../../lib/response';
import { requireSuperAdmin } from '../../lib/auth';
import { v4 as uuidv4 } from 'uuid';
import {
  EXPORT_SCHEMA_VERSION,
  EXPORT_DATASET_KEYS,
  BULK_DATA_BLOCKED_MESSAGE,
  isBulkDataOperationAllowed,
  type ExportData,
  type SeedImportPayload,
} from './dataTransferConfig';
import { HEAT_TIER_CENTRES, type HeatTier } from '../../lib/policies/rivalryHeat';
import type { SimCategory } from '../../lib/policies/buildRules';
import { OVER_BUDGET_SEED_WRESTLER, seedBuildPatch } from './seedBuilds';
import { toPlayerBuildView } from '../../lib/builds/playerBuild';
import { competitorFromBuild, simulate, type SimSide } from '../../lib/policies/matchSim';
import { buildPlayByPlay, type PlayByPlayMoveset } from '../../lib/sim/playByPlay';
import { roundToHalfStar } from '../../lib/utils/halfStar';
import { buildDefaultCallupTrack } from '../../lib/progression/defaultTracks';
import { buildProgressionInputs, resolveProgressionWindow } from '../../lib/progression/loadInputs';
import { PROGRESS_MILESTONE_THRESHOLDS } from '../../lib/progression/milestones';
import { computeProgress } from '../../lib/policies/progression';
import { planDefaultLadderTracks } from '../../lib/progression/ladderTemplates';
import { divisionMovePatch } from '../../lib/divisions';
import { toProgressionEventItem, toSeasonReviewItem } from '../../lib/repositories/dynamo/progressionRows';
import { rankBySeasonRecord, recommendMovement } from '../progression/seasonSnapshot';

// ECO-15
import { DEFAULT_ECONOMY_SETTINGS } from '../../lib/policies/economyDefaults';
import { matchPayKey, matchWinBonusKey } from '../../lib/economy/matchPay';
import { salaryKey } from '../../lib/economy/payroll';
import { buildPlayerEffect, itemPurchaseKey } from '../../lib/economy/effects';
import { leagueWeekOf } from '../../lib/leagueWeek';
import { ledgerSortKey, type LedgerEntry, type LedgerIdempotencyRecord } from '../../lib/repositories/ledger';
import { gmInterferenceChargeKey, type GmInterferenceRequest } from '../../lib/repositories/gmInterference';

// INJ-13
import { DEFAULT_INJURY_TUNABLES, appendInjuryTunablesVersion, toInjuryTunablesInput } from '../../lib/policies/fatigueDefaults';
import { injuryChance, matchDrain, returnDate } from '../../lib/policies/fatigue';
import type { Injury } from '../../lib/repositories/injuries';

import type { Rivalry, RivalryHeat, RivalryStatus } from '../../lib/repositories';
import type {
  Contract,
  Match,
  MatchConditionEntry,
  MatchSimulation,
  Player,
  PlayerProgression,
  ProgressionEvent,
  ProgressionKind,
  ProgressionTrack,
  Promo,
  ReactionType,
  Season,
  SeasonMovementReview,
  SeasonStanding,
} from '../../lib/repositories/types';

/** Valid seed module IDs for pick-and-choose (issue 118). When modular seed exists, only these will be run when requested. */
export const SEED_MODULE_IDS = [
  'core',
  'championships',
  'matches',
  'standings',
  'tournaments',
  'events',
  'contenders',
  'config',
  'rivalries',
  'matchRatings',
] as const;
type SeedModuleId = (typeof SEED_MODULE_IDS)[number];

/** Dependency order for seed modules (from plan-modular-seed-data.md). Used to auto-include deps when modular seed is implemented. */
export const SEED_MODULE_ORDER: readonly string[] = [
  'core',
  'championships',
  'matches',
  'standings',
  'tournaments',
  'events',
  'contenders',
  'config',
  // Rivalries depend on players + completed matches (so they live after
  // 'matches'); match ratings depend on rivalries existing so the heat
  // recompute has somewhere to land.
  'rivalries',
  'matchRatings',
];

interface ParsedSeedRequest {
  mode: 'default' | 'import';
  modules: string[] | null;
  payload?: SeedImportPayload;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseModules(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const modules = value.filter((moduleId): moduleId is string => typeof moduleId === 'string');
  return modules.length > 0 ? modules : null;
}

function parseSeedRequest(body: string | null): { value?: ParsedSeedRequest; error?: string } {
  if (body == null || body === '') {
    return { value: { mode: 'default', modules: null } };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { error: 'Request body must be valid JSON' };
  }

  if (!isRecord(parsed)) {
    return { error: 'Request body must be a JSON object' };
  }

  const modeValue = parsed.mode;
  if (modeValue !== undefined && modeValue !== 'default' && modeValue !== 'import') {
    return { error: 'mode must be either "default" or "import"' };
  }
  const mode = modeValue === 'import' ? 'import' : 'default';

  if (mode === 'import') {
    if (parsed.modules !== undefined) {
      return { error: 'modules is not used in import mode; remove modules and provide payload only' };
    }
    const payloadCandidate = isRecord(parsed.payload) ? parsed.payload : parsed;
    const payloadValidation = validateImportPayload(payloadCandidate);
    if (payloadValidation.error) {
      return { error: payloadValidation.error };
    }
    return {
      value: {
        mode: 'import',
        modules: null,
        payload: payloadValidation.value,
      },
    };
  }

  if (parsed.payload !== undefined) {
    return { error: 'payload is only supported when mode is "import"' };
  }

  return {
    value: {
      mode: 'default',
      modules: parseModules(parsed.modules),
    },
  };
}

function validateImportDatasetKeys(payload: SeedImportPayload): string | null {
  for (const key of EXPORT_DATASET_KEYS) {
    const records = payload.data[key];
    if (records && !Array.isArray(records)) {
      return `Dataset "${key}" must be an array`;
    }
  }
  return null;
}

function validateImportPayload(payload: unknown): { value?: SeedImportPayload; error?: string } {
  if (!isRecord(payload)) {
    return { error: 'Import payload must be an object' };
  }

  const version = payload.version;
  if (typeof version !== 'number') {
    return { error: 'Import payload must include numeric version' };
  }

  if (version !== EXPORT_SCHEMA_VERSION) {
    return {
      error: `Unsupported import payload version ${String(version)}. Expected ${String(EXPORT_SCHEMA_VERSION)}`,
    };
  }

  const exportedAt = payload.exportedAt;
  if (typeof exportedAt !== 'string') {
    return { error: 'Import payload must include exportedAt string' };
  }

  const stage = payload.stage;
  if (typeof stage !== 'string') {
    return { error: 'Import payload must include stage string' };
  }

  const data = payload.data;
  if (!isRecord(data)) {
    return { error: 'Import payload must include data object' };
  }

  const normalizedData: Partial<ExportData> = {};
  for (const key of EXPORT_DATASET_KEYS) {
    const dataset = data[key];
    if (dataset === undefined) {
      continue;
    }
    if (!Array.isArray(dataset)) {
      return { error: `Dataset "${key}" must be an array` };
    }
    if (!dataset.every(isRecord)) {
      return { error: `Dataset "${key}" must contain only objects` };
    }
    normalizedData[key] = dataset as Record<string, unknown>[];
  }

  if (Object.keys(normalizedData).length === 0) {
    return { error: 'Import payload contains no known datasets' };
  }

  return {
    value: {
      version,
      exportedAt,
      stage,
      data: normalizedData,
    },
  };
}

async function importPayload(payload: SeedImportPayload): Promise<Record<string, number>> {
  const validationError = validateImportDatasetKeys(payload);
  if (validationError) {
    throw new Error(validationError);
  }

  const { importAllData } = getRepositories();
  return importAllData(payload.data as Record<string, Record<string, unknown>[]>);
}

function isSeedModuleId(moduleId: string): moduleId is SeedModuleId {
  return (SEED_MODULE_IDS as readonly string[]).includes(moduleId);
}

const wrestlers = [
  'Stone Cold Steve Austin',
  'The Rock',
  'The Undertaker',
  'Triple H',
  'Shawn Michaels',
  'Bret Hart',
  'John Cena',
  'Randy Orton',
  'Edge',
  'CM Punk',
  'Roman Reigns',
  'Seth Rollins',
];

const playerNames = [
  'John Stone',
  'Mike Rock',
  'Jake Undertaker',
  'Chris Helmsley',
  'Alex Michaels',
  'Sam Hart',
  'Dave Cena',
  'Randy Legend',
  'Adam Copeland',
  'Phil Brooks',
  'Joe Anoa\'i',
  'Colby Lopez',
];

const stipulations = ['Standard', 'No DQ', 'Steel Cage', 'Ladder Match', 'Hell in a Cell', 'Tables Match'];

/** BLD-15: seed of the seeded simulated match (fixed, so every seed stores the same result). */
const SEEDED_SIM_SEED = 2026;

function daysAgo(days: number): Date {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d;
}

function hoursAgo(hours: number): Date {
  return new Date(Date.now() - hours * 60 * 60 * 1000);
}

/** A completed match row, as the progression loader reads it. */
function isCompletedMatch(row: unknown): row is Match {
  if (typeof row !== 'object' || row === null) return false;
  const candidate = row as Record<string, unknown>;
  return candidate.status === 'completed' &&
    typeof candidate.matchId === 'string' &&
    typeof candidate.date === 'string' &&
    Array.isArray(candidate.participants);
}

function daysFromNow(days: number): Date {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d;
}

function getISOWeekKey(championshipId: string, date: Date): string {
  const year = date.getFullYear();
  const jan1 = new Date(year, 0, 1);
  const days = Math.floor((date.getTime() - jan1.getTime()) / (24 * 60 * 60 * 1000));
  const week = Math.ceil((days + jan1.getDay() + 1) / 7);
  return `${championshipId}#${year}-${String(week).padStart(2, '0')}`;
}

export const handler: APIGatewayProxyHandler = async (event: APIGatewayProxyEvent) => {
  const parsedRequest = parseSeedRequest(event.body ?? null);
  if (parsedRequest.error) {
    return badRequest(parsedRequest.error);
  }

  const request = parsedRequest.value;
  if (request == null) {
    return badRequest('Invalid seed request');
  }

  if (request.mode === 'import') {
    const denied = requireSuperAdmin(event);
    if (denied) {
      return denied;
    }

    if (!isBulkDataOperationAllowed()) {
      return forbidden(BULK_DATA_BLOCKED_MESSAGE);
    }

    try {
      const payload = request.payload;
      if (payload == null) {
        return badRequest('Import payload is required for import mode');
      }

      const createdCounts = await importPayload(payload);

      return success({
        message: 'Data imported successfully!',
        mode: 'import',
        createdCounts,
      });
    } catch (error) {
      console.error('Error importing seed payload:', error);
      const errorMessage = error instanceof Error ? error.message : 'Failed to import data payload';
      if (errorMessage.includes('Dataset "')) {
        return badRequest(errorMessage);
      }
      return serverError('Failed to import data payload');
    }
  }

  if (!isBulkDataOperationAllowed()) {
    return forbidden(BULK_DATA_BLOCKED_MESSAGE);
  }

  const requestedModules = request.modules;
  // When modular seed is implemented: run only requested modules (with deps auto-included) in SEED_MODULE_ORDER.
  // Until then, we always run the full monolithic seed; requestedModules is accepted but not yet used.
  if (requestedModules != null && requestedModules.length > 0) {
    const valid = requestedModules.filter(isSeedModuleId);
    if (valid.length === 0) {
      return badRequest('Invalid or unknown seed module IDs');
    }
    // TODO: when plan-modular-seed-data.md is done, run only valid modules in dependency order
  }

  try {
    const now = new Date().toISOString();

    // ── Divisions ──────────────────────────────────────────────
    console.log('Creating divisions...');
    const divisions = [
      {
        divisionId: uuidv4(),
        name: 'Raw',
        tier: 1,
        // Three-player tables in the seed, so zones of 1 keep them apart (DMV-07).
        relegationZoneSize: 1,
        description: 'The flagship Monday Night Raw roster',
        createdAt: now,
        updatedAt: now,
      },
      {
        divisionId: uuidv4(),
        name: 'SmackDown',
        tier: 1,
        relegationZoneSize: 1,
        description: 'The Friday Night SmackDown roster',
        createdAt: now,
        updatedAt: now,
      },
      {
        divisionId: uuidv4(),
        name: 'NXT',
        tier: 2,
        promotionZoneSize: 2,
        relegationZoneSize: 1,
        description: 'The developmental brand for rising stars',
        createdAt: now,
        updatedAt: now,
      },
      {
        divisionId: uuidv4(),
        name: 'Young Boys',
        description: 'Default starting division for new wrestlers',
        isDevelopmental: true,
        isDefaultForNewWrestlers: true,
        createdAt: now,
        updatedAt: now,
      },
    ];

    // ── Players ────────────────────────────────────────────────
    console.log('Creating players...');
    // Only the first few players get a bio and moveset. The rest stay
    // empty on purpose so the (upcoming) profile-setup nudge has someone
    // to nudge and the empty states on the profile get exercised.
    const seededMovesets: Array<{
      bio: string;
      signatures: Array<{ gameName: string; customName: string }>;
      finishers: Array<{ gameName: string; customName: string }>;
    }> = [
      {
        bio: 'Second-generation star chasing the one title that eluded the family. Never backs down from a main event.',
        signatures: [
          { gameName: 'Cody Cutter', customName: 'The American Nightmare Cutter' },
          { gameName: 'Disaster Kick', customName: '' },
        ],
        finishers: [{ gameName: 'Cross Rhodes', customName: '' }],
      },
      {
        bio: 'The Visionary. Will burn it all down if that is what it takes to hold the gold.',
        signatures: [
          { gameName: 'Sling Blade', customName: '' },
          { gameName: 'Superkick', customName: 'The Pop-Up Superkick' },
          { gameName: 'Falcon Arrow', customName: '' },
        ],
        finishers: [
          { gameName: 'Curb Stomp', customName: 'The Stomp' },
          { gameName: 'Pedigree', customName: '' },
        ],
      },
      {
        bio: 'The Ring General. Every chop is a statement.',
        signatures: [{ gameName: 'Big Boot', customName: '' }],
        finishers: [{ gameName: 'Powerbomb', customName: 'The Last Symphony' }],
      },
      {
        bio: 'YEAH! The megastar of the league and he wants everyone to know it.',
        signatures: [
          { gameName: 'Jumping Neckbreaker', customName: '' },
          { gameName: 'Running Powerslam', customName: 'The Megastar Slam' },
        ],
        finishers: [{ gameName: 'BFT', customName: 'Blunt Force Trauma' }],
      },
    ];
    const players = playerNames.map((name, index) => ({
      playerId: uuidv4(),
      name,
      currentWrestler: wrestlers[index],
      wins: Math.floor(Math.random() * 15) + 3,
      losses: Math.floor(Math.random() * 12) + 2,
      draws: Math.floor(Math.random() * 3),
      divisionId: divisions[index % divisions.length].divisionId,
      ...divisionMovePatch(now),
      ...(seededMovesets[index] ?? {}),
      // BLD-15: builds and move levels (functions/admin/seedBuilds.ts).
      ...seedBuildPatch({ currentWrestler: wrestlers[index], ...(seededMovesets[index] ?? {}) }, now),
      createdAt: now,
      updatedAt: now,
    }));

    // ── Seasons ────────────────────────────────────────────────
    console.log('Creating seasons...');
    const season = {
      seasonId: uuidv4(),
      name: 'Season 1',
      startDate: daysAgo(30).toISOString(),
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };

    // ── Season Standings ───────────────────────────────────────
    console.log('Creating season standings...');
    const seasonStandingsItems: Record<string, unknown>[] = [];
    for (const player of players) {
      seasonStandingsItems.push({
        seasonId: season.seasonId,
        playerId: player.playerId,
        wins: Math.floor(Math.random() * 8) + 1,
        losses: Math.floor(Math.random() * 6) + 1,
        draws: Math.floor(Math.random() * 2),
        updatedAt: now,
      });
    }

    // ── Tag Teams + tag matches (TTC-11) ───────────────────────
    // Five active teams. The first holds the tag title; the other four play
    // a round robin plus two non-title bouts against the champions, so each
    // has at least the default 3 tag matches the tag ranking needs. Teams
    // are created before the season's first tag match: a match only counts
    // for a team that existed on the match date.
    //
    // Tag matches live in their own array and join `matches` at import.
    // The rivalry seed below rewrites the first 8 completed matches as
    // singles bouts, so they must not be mixed in before it runs.
    console.log('Creating tag teams and tag matches...');
    const tagTeamCreatedAt = daysAgo(28).toISOString();
    const tagTeamSeeds: Array<{ name: string; members: [number, number] }> = [
      { name: 'Dead Man\'s Game', members: [2, 3] },
      { name: 'Excellence of Heartbreak', members: [4, 5] },
      { name: 'Rated Hustle', members: [6, 7] },
      { name: 'Straight Edge Rated R', members: [8, 9] },
      { name: 'The Shield Reborn', members: [10, 11] },
    ];
    const tagTeams = tagTeamSeeds.map(({ name, members: [first, second] }) => ({
      tagTeamId: uuidv4(),
      name,
      player1Id: players[first].playerId,
      player2Id: players[second].playerId,
      player1WrestlerName: players[first].currentWrestler,
      player2WrestlerName: players[second].currentWrestler,
      status: 'active',
      wins: 0,
      losses: 0,
      draws: 0,
      createdAt: tagTeamCreatedAt,
      updatedAt: tagTeamCreatedAt,
    }));
    const [championTagTeam, heartbreak, ratedHustle, straightEdge, shieldReborn] = tagTeams;

    const tagMatches: Record<string, unknown>[] = [];
    const pushTagMatch = (
      winnerSide: string[],
      loserSide: string[],
      ago: number,
      stipulation = 'Standard',
    ): void => {
      tagMatches.push({
        matchId: uuidv4(),
        date: daysAgo(ago).toISOString(),
        matchFormat: 'tag',
        stipulation,
        participants: [...winnerSide, ...loserSide],
        teams: [winnerSide, loserSide],
        winners: winnerSide,
        losers: loserSide,
        isChampionship: false,
        seasonId: season.seasonId,
        status: 'completed',
        ratingsCount: 0,
        createdAt: now,
        version: 1,
      });
    };
    const teamSide = (team: (typeof tagTeams)[number]): string[] => [team.player1Id, team.player2Id];
    const recordTagResult = (winner: (typeof tagTeams)[number], loser: (typeof tagTeams)[number], ago: number, stipulation?: string): void => {
      pushTagMatch(teamSide(winner), teamSide(loser), ago, stipulation);
      winner.wins += 1;
      loser.losses += 1;
    };

    // Round robin: Shield Reborn 3-0, Heartbreak 2-1, Rated Hustle 1-2, Straight Edge 0-3.
    recordTagResult(shieldReborn, heartbreak, 24);
    recordTagResult(ratedHustle, straightEdge, 22, 'Tables Match');
    recordTagResult(shieldReborn, ratedHustle, 18);
    recordTagResult(heartbreak, straightEdge, 15);
    recordTagResult(shieldReborn, straightEdge, 10, 'No DQ');
    recordTagResult(heartbreak, ratedHustle, 8);
    // Non-title bouts against the champions; Rated Hustle scores the upset.
    recordTagResult(championTagTeam, heartbreak, 6);
    recordTagResult(ratedHustle, championTagTeam, 4, 'Ladder Match');
    // A random pairing: neither side is a registered team, so it counts for no team.
    pushTagMatch([players[0].playerId, players[1].playerId], [players[4].playerId, players[6].playerId], 12);

    // ── Championships ──────────────────────────────────────────
    console.log('Creating championships...');
    const championships = [
      {
        championshipId: uuidv4(),
        name: 'World Heavyweight Championship',
        type: 'singles',
        currentChampion: players[0].playerId,
        divisionId: divisions[0].divisionId,
        isActive: true,
        createdAt: now,
        updatedAt: now,
        version: 1,
      },
      {
        championshipId: uuidv4(),
        name: 'Intercontinental Championship',
        type: 'singles',
        currentChampion: players[1].playerId,
        isActive: true,
        createdAt: now,
        updatedAt: now,
        version: 1,
      },
      {
        championshipId: uuidv4(),
        name: 'Tag Team Championship',
        type: 'tag',
        currentChampion: [championTagTeam.player1Id, championTagTeam.player2Id],
        currentTagTeamId: championTagTeam.tagTeamId,
        isActive: true,
        createdAt: now,
        updatedAt: now,
        version: 1,
      },
      {
        championshipId: uuidv4(),
        name: 'United States Championship',
        type: 'singles',
        currentChampion: players[4].playerId,
        divisionId: divisions[1].divisionId,
        isActive: true,
        createdAt: now,
        updatedAt: now,
        version: 1,
      },
    ];

    // ── Championship History ───────────────────────────────────
    console.log('Creating championship history...');
    const championshipHistoryItems: Record<string, unknown>[] = [];
    for (let i = 0; i < championships.length; i++) {
      const wonDate = daysAgo(30 - i * 5);
      championshipHistoryItems.push({
        championshipId: championships[i].championshipId,
        wonDate: wonDate.toISOString(),
        champion: championships[i].currentChampion,
        matchId: uuidv4(),
        defenses: Math.floor(Math.random() * 4),
        // The tag reign belongs to the champions' registered team (TTC-10).
        ...(championships[i].type === 'tag' ? { tagTeamId: championTagTeam.tagTeamId } : {}),
      });
    }

    // ── Matches ────────────────────────────────────────────────
    console.log('Creating matches...');
    const matches: Record<string, unknown>[] = [];

    // Past completed matches
    for (let i = 0; i < 8; i++) {
      const ago = Math.floor(Math.random() * 25) + 5;
      const matchDate = daysAgo(ago);

      const p1 = players[Math.floor(Math.random() * players.length)];
      let p2 = players[Math.floor(Math.random() * players.length)];
      while (p2.playerId === p1.playerId) {
        p2 = players[Math.floor(Math.random() * players.length)];
      }

      const winner = Math.random() > 0.5 ? p1 : p2;
      const loser = winner === p1 ? p2 : p1;

      matches.push({
        matchId: uuidv4(),
        date: matchDate.toISOString(),
        matchFormat: 'singles',
        stipulation: stipulations[Math.floor(Math.random() * stipulations.length)],
        participants: [p1.playerId, p2.playerId],
        winners: [winner.playerId],
        losers: [loser.playerId],
        isChampionship: false,
        seasonId: season.seasonId,
        status: 'completed',
        ratingsCount: 0,
        createdAt: now,
        version: 1,
      });
    }

    // Future scheduled matches
    for (let i = 0; i < 4; i++) {
      const ahead = Math.floor(Math.random() * 14) + 1;
      const matchDate = daysFromNow(ahead);

      const p1 = players[Math.floor(Math.random() * players.length)];
      let p2 = players[Math.floor(Math.random() * players.length)];
      while (p2.playerId === p1.playerId) {
        p2 = players[Math.floor(Math.random() * players.length)];
      }

      const match: Record<string, unknown> = {
        matchId: uuidv4(),
        date: matchDate.toISOString(),
        matchFormat: i % 2 === 0 ? 'singles' : 'tag',
        stipulation: stipulations[Math.floor(Math.random() * stipulations.length)],
        participants: [p1.playerId, p2.playerId],
        isChampionship: i === 0,
        seasonId: season.seasonId,
        status: 'scheduled',
        ratingsCount: 0,
        createdAt: now,
        version: 1,
      };

      if (i === 0) {
        match.championshipId = championships[0].championshipId;
      }

      matches.push(match);
    }

    // ── Tournaments ────────────────────────────────────────────
    console.log('Creating tournaments...');
    const tournaments = [
      {
        tournamentId: uuidv4(),
        name: 'King of the Ring 2024',
        type: 'single-elimination',
        status: 'in-progress',
        participants: [players[0].playerId, players[1].playerId, players[2].playerId, players[3].playerId],
        brackets: {
          rounds: [
            {
              roundNumber: 1,
              matches: [
                {
                  participant1: players[0].playerId,
                  participant2: players[1].playerId,
                  winner: players[0].playerId,
                },
                {
                  participant1: players[2].playerId,
                  participant2: players[3].playerId,
                  winner: players[2].playerId,
                },
              ],
            },
            {
              roundNumber: 2,
              matches: [
                {
                  participant1: players[0].playerId,
                  participant2: players[2].playerId,
                },
              ],
            },
          ],
        },
        createdAt: now,
        version: 1,
      },
      {
        tournamentId: uuidv4(),
        name: 'G1 Climax 2024',
        type: 'round-robin',
        status: 'in-progress',
        participants: [players[4].playerId, players[5].playerId, players[6].playerId, players[7].playerId],
        standings: {
          [players[4].playerId]: { wins: 2, losses: 1, draws: 0, points: 4 },
          [players[5].playerId]: { wins: 2, losses: 1, draws: 0, points: 4 },
          [players[6].playerId]: { wins: 1, losses: 2, draws: 0, points: 2 },
          [players[7].playerId]: { wins: 1, losses: 2, draws: 0, points: 2 },
        },
        createdAt: now,
        version: 1,
      },
    ];

    // ── Events ─────────────────────────────────────────────────
    console.log('Creating events...');
    const completedMatches = matches.filter(m => m.status === 'completed');
    const scheduledMatches = matches.filter(m => m.status === 'scheduled');

    const events = [
      {
        eventId: uuidv4(),
        name: 'WrestleMania 40',
        eventType: 'ppv',
        date: daysFromNow(14).toISOString(),
        venue: 'MetLife Stadium',
        description: 'The Showcase of the Immortals',
        themeColor: '#FFD700',
        status: 'upcoming',
        seasonId: season.seasonId,
        matchCards: scheduledMatches.slice(0, 3).map((m, idx) => {
          const card: Record<string, unknown> = {
            position: idx + 1,
            matchId: m.matchId,
            designation: idx === 0 ? 'opener' : idx === 2 ? 'main-event' : 'midcard',
          };
          if (m.isChampionship) {
            card.notes = 'Championship Match';
          }
          return card;
        }),
        createdAt: now,
        updatedAt: now,
      },
      {
        eventId: uuidv4(),
        name: 'Monday Night Raw #1580',
        eventType: 'weekly',
        date: daysAgo(7).toISOString(),
        description: 'The longest running weekly episodic television show',
        status: 'completed',
        seasonId: season.seasonId,
        matchCards: completedMatches.slice(0, 3).map((m, idx) => ({
          position: idx + 1,
          matchId: m.matchId,
          designation: idx === 0 ? 'opener' : idx === 2 ? 'main-event' : 'midcard',
        })),
        createdAt: now,
        updatedAt: now,
      },
      {
        eventId: uuidv4(),
        name: 'Royal Rumble 2026',
        eventType: 'ppv',
        date: daysFromNow(30).toISOString(),
        venue: 'Alamodome',
        description: 'Every man for himself',
        themeColor: '#1E90FF',
        status: 'upcoming',
        seasonId: season.seasonId,
        matchCards: [],
        createdAt: now,
        updatedAt: now,
      },
    ];

    // Link matches back to their events
    for (const m of completedMatches.slice(0, 3)) {
      m.eventId = events[1].eventId;
    }
    for (const m of scheduledMatches.slice(0, 3)) {
      m.eventId = events[0].eventId;
    }

    // ── Contender Rankings ─────────────────────────────────────
    console.log('Creating contender rankings...');
    const contenderRankingsItems: Record<string, unknown>[] = [];

    // WHC rankings (division-locked to Raw)
    const rawPlayers = players.filter(p => p.divisionId === divisions[0].divisionId);
    const whcChampionId = championships[0].currentChampion as string;
    const whcContenders = rawPlayers
      .filter(p => p.playerId !== whcChampionId)
      .slice(0, 3);

    for (let i = 0; i < whcContenders.length; i++) {
      const contender = whcContenders[i];
      const ranking: Record<string, unknown> = {
        championshipId: championships[0].championshipId,
        playerId: contender.playerId,
        rank: i + 1,
        rankingScore: 80 - i * 15,
        winPercentage: Math.round(((4 - i) / (5 + i)) * 1000) / 10,
        currentStreak: 3 - i,
        qualityScore: 70 - i * 10,
        recencyScore: 85 - i * 12,
        matchesInPeriod: 5 + i,
        winsInPeriod: 4 - i,
        peakRank: 1,
        weeksAtTop: i === 0 ? 2 : 0,
        calculatedAt: now,
        updatedAt: now,
      };
      if (i <= 1) {
        ranking.previousRank = i === 0 ? 2 : 1;
      }
      contenderRankingsItems.push(ranking);
    }

    // IC rankings (open, no division lock)
    const icChampionId = championships[1].currentChampion as string;
    const icContenders = players
      .filter(p => p.playerId !== icChampionId)
      .slice(0, 5);

    for (let i = 0; i < icContenders.length; i++) {
      const contender = icContenders[i];
      const ranking: Record<string, unknown> = {
        championshipId: championships[1].championshipId,
        playerId: contender.playerId,
        rank: i + 1,
        rankingScore: 90 - i * 12,
        winPercentage: Math.round(((5 - i) / (6 + i)) * 1000) / 10,
        currentStreak: 4 - i,
        qualityScore: 75 - i * 8,
        recencyScore: 88 - i * 10,
        matchesInPeriod: 6 + i,
        winsInPeriod: 5 - i,
        peakRank: Math.max(1, i),
        weeksAtTop: i === 0 ? 3 : 0,
        calculatedAt: now,
        updatedAt: now,
      };
      if (i + 1 <= 3) {
        ranking.previousRank = i + 2;
      }
      contenderRankingsItems.push(ranking);
    }

    // Tag title rankings: one row per contending team, keyed by tagTeamId
    // (stored in `playerId`, see ContenderRanking). Ordered by the tag
    // results seeded above; the next recalculation recomputes the scores.
    const tagContenders = [shieldReborn, ratedHustle, heartbreak, straightEdge];
    const tagStreaks = [3, 1, -1, -3];
    for (let i = 0; i < tagContenders.length; i++) {
      const team = tagContenders[i];
      const played = team.wins + team.losses + team.draws;
      contenderRankingsItems.push({
        championshipId: championships[2].championshipId,
        playerId: team.tagTeamId,
        entityType: 'tagTeam',
        tagTeamId: team.tagTeamId,
        rank: i + 1,
        rankingScore: 85 - i * 15,
        winPercentage: Math.round((team.wins / played) * 1000) / 10,
        currentStreak: tagStreaks[i],
        qualityScore: 70 - i * 12,
        recencyScore: 80 - i * 10,
        matchesInPeriod: played,
        winsInPeriod: team.wins,
        peakRank: i + 1,
        weeksAtTop: i === 0 ? 1 : 0,
        calculatedAt: now,
        updatedAt: now,
      });
    }

    // ── Ranking History ────────────────────────────────────────
    console.log('Creating ranking history...');
    const rankingHistoryItems: Record<string, unknown>[] = [];
    for (let weekOffset = 0; weekOffset < 3; weekOffset++) {
      const weekDate = daysAgo(weekOffset * 7);
      for (let i = 0; i < 3; i++) {
        const contender = icContenders[i];
        const weekKey = getISOWeekKey(championships[1].championshipId, weekDate);
        rankingHistoryItems.push({
          playerId: contender.playerId,
          weekKey,
          championshipId: championships[1].championshipId,
          rank: i + 1 + (weekOffset === 2 ? 1 : 0),
          rankingScore: 90 - i * 12 - weekOffset * 3,
          movement: weekOffset === 0 ? (i === 0 ? 1 : -1) : 0,
          createdAt: weekDate.toISOString(),
        });
      }
    }

    // ── Contender Overrides ─────────────────────────────────────
    console.log('Creating contender overrides...');
    const contenderOverridesItems: Record<string, unknown>[] = [];

    if (whcContenders.length > 0) {
      contenderOverridesItems.push({
        championshipId: championships[0].championshipId,
        playerId: whcContenders[0].playerId,
        overrideType: 'bump_to_top',
        reason: 'Storyline: upcoming PPV main event angle',
        createdBy: 'admin',
        createdAt: now,
        active: true,
      });
    }

    if (icContenders.length > 0) {
      contenderOverridesItems.push({
        championshipId: championships[1].championshipId,
        playerId: icContenders[0].playerId,
        overrideType: 'hold_position',
        reason: 'Temporary hold to build momentum',
        createdBy: 'admin',
        createdAt: now,
        active: true,
      });
    }


    // ── Challenges ────────────────────────────────────────────
    console.log('Creating challenges...');
    const challengeData = [
      {
        challengerId: players[0].playerId, // Stone Cold
        challengedId: players[1].playerId, // The Rock
        matchType: 'Singles',
        stipulation: 'No DQ',
        message: 'You think you can just waltz in here and take MY spotlight? I challenge you to settle this once and for all!',
        status: 'pending',
        daysAgoCreated: 2,
        expiresInDays: 5,
      },
      {
        challengerId: players[10].playerId, // Roman Reigns
        challengedId: players[6].playerId, // John Cena
        matchType: 'Singles',
        stipulation: 'Steel Cage',
        championshipId: championships[0].championshipId,
        message: 'Acknowledge me or face the consequences inside the steel cage. Your time is up!',
        status: 'accepted',
        responseMessage: 'You want some? Come get some! I accept your challenge. The champ is HERE!',
        daysAgoCreated: 5,
        expiresInDays: 2,
      },
      {
        challengerId: players[9].playerId, // CM Punk
        challengedId: players[11].playerId, // Seth Rollins
        matchType: 'Singles',
        message: 'Best in the world vs the so-called architect. Let\'s see who really builds the future.',
        status: 'pending',
        daysAgoCreated: 1,
        expiresInDays: 6,
      },
      {
        challengerId: players[4].playerId, // Shawn Michaels
        challengedId: players[5].playerId, // Bret Hart
        matchType: 'Singles',
        stipulation: 'Iron Man',
        message: 'One more time, Bret. 60 minutes. The boyhood dream lives on!',
        status: 'declined',
        responseMessage: 'I have nothing left to prove against you, Shawn. Find someone else.',
        daysAgoCreated: 10,
        expiresInDays: -3,
      },
      {
        challengerId: players[3].playerId, // Triple H
        challengedId: players[2].playerId, // Undertaker
        matchType: 'Singles',
        stipulation: 'Hell in a Cell',
        message: 'End of an era? No. This is just the beginning. Meet me in the Cell, Deadman.',
        status: 'countered',
        responseMessage: 'I accept your challenge, but on MY terms.',
        daysAgoCreated: 7,
        expiresInDays: 0,
      },
    ];

    const challengeItems: Record<string, unknown>[] = [];
    const challengeIds: string[] = [];
    for (const cd of challengeData) {
      const challengeId = uuidv4();
      challengeIds.push(challengeId);
      challengeItems.push({
        challengeId,
        challengerId: cd.challengerId,
        challengedId: cd.challengedId,
        matchType: cd.matchType,
        ...(cd.stipulation && { stipulation: cd.stipulation }),
        ...(cd.championshipId && { championshipId: cd.championshipId }),
        ...(cd.message && { message: cd.message }),
        status: cd.status,
        ...(cd.responseMessage && { responseMessage: cd.responseMessage }),
        expiresAt: daysFromNow(cd.expiresInDays).toISOString(),
        createdAt: daysAgo(cd.daysAgoCreated).toISOString(),
        updatedAt: daysAgo(cd.status === 'pending' ? cd.daysAgoCreated : cd.daysAgoCreated - 1).toISOString(),
      });
    }

    // Create the counter challenge for Triple H vs Undertaker
    const counterChallengeId = uuidv4();
    challengeItems.push({
      challengeId: counterChallengeId,
      challengerId: players[2].playerId, // Undertaker counters
      challengedId: players[3].playerId, // back to Triple H
      matchType: 'Singles',
      stipulation: 'Last Man Standing',
      message: 'Last Man Standing. No escape. Only one of us walks out.',
      status: 'pending',
      expiresAt: daysFromNow(5).toISOString(),
      createdAt: daysAgo(6).toISOString(),
      updatedAt: daysAgo(6).toISOString(),
    });

    // Link the countered challenge to its counter (was dynamoDb.update, now set directly on the item)
    const counteredChallenge = challengeItems.find(c => c.challengeId === challengeIds[4]);
    if (counteredChallenge) {
      counteredChallenge.counteredChallengeId = counterChallengeId;
    }

    // ── Promos ────────────────────────────────────────────────
    console.log('Creating promos...');
    const defaultReactionCounts = { fire: 0, mic: 0, trash: 0, 'mind-blown': 0, clap: 0 };

    const promoData = [
      {
        playerId: players[0].playerId, // Stone Cold
        promoType: 'open-mic',
        title: 'Austin 3:16 Says...',
        content: 'Let me tell you something about this league. Every single one of you back there thinks you\'re tough, thinks you can hang with the Texas Rattlesnake. I\'ve been busting skulls since day one and I ain\'t about to stop now. If you want a piece of Stone Cold, come and get it. But I promise you, you will regret the day you stepped into my ring. And that\'s the bottom line, because Stone Cold said so!',
        isPinned: true,
        reactionCounts: { fire: 8, mic: 5, trash: 1, 'mind-blown': 3, clap: 6 },
        daysAgo: 3,
      },
      {
        playerId: players[1].playerId, // The Rock
        promoType: 'call-out',
        title: 'Finally... The Rock HAS COME BACK',
        content: 'IT DOESN\'T MATTER what your name is! The Rock has come back to lay the smackdown on every single jabroni in this league. And The Rock says this: @Stone Cold, you think you run things around here? The People\'s Champ has something to say about that. So The Rock says, know your role and shut your mouth, or The Rock will layeth the smacketh down on your candy... you know the rest!',
        targetPlayerId: players[0].playerId,
        reactionCounts: { fire: 12, mic: 7, trash: 0, 'mind-blown': 4, clap: 9 },
        daysAgo: 2,
      },
      {
        playerId: players[0].playerId, // Stone Cold response
        promoType: 'response',
        title: 'The Rattlesnake Strikes Back',
        content: 'Rock, you wanna run your mouth? That\'s fine by me. But let me remind you of something: every time we\'ve gone toe to toe, I\'ve handed you a can of whoop-ass so fresh it still had the expiration date on it. You want to talk about laying smackdowns? The only thing getting laid down is you, flat on your back, staring at the lights while I celebrate with a cold one. DTA - Don\'t Trust Anybody, especially a Hollywood prima donna like yourself.',
        targetPlayerId: players[1].playerId,
        reactionCounts: { fire: 10, mic: 6, trash: 2, 'mind-blown': 5, clap: 8 },
        daysAgo: 1,
      },
      {
        playerId: players[10].playerId, // Roman Reigns
        promoType: 'championship',
        title: 'Acknowledge Your Tribal Chief',
        content: 'Let me make one thing perfectly clear to everyone in that locker room. I am your Tribal Chief. I am the Head of the Table. The title around my waist isn\'t just a championship - it\'s a reminder that I\'m on another level. Nobody in this league can touch me. Not Cena, not Punk, not anyone. When I walk into that arena, you don\'t just watch - you acknowledge. That isn\'t a request. It\'s an order.',
        championshipId: championships[0].championshipId,
        reactionCounts: { fire: 6, mic: 4, trash: 5, 'mind-blown': 2, clap: 3 },
        daysAgo: 4,
      },
      {
        playerId: players[6].playerId, // John Cena
        promoType: 'pre-match',
        title: 'The Champ Is Here',
        content: 'Roman, you call yourself a Tribal Chief? I call you a bully who hides behind his family. But this Sunday, there\'s no family to save you, no special counsel to bail you out. It\'s just you and me inside a steel cage, and I promise you this: hustle, loyalty, and respect aren\'t just words - they\'re a way of life. And my way of life is about to end your little reign of terror. The champ... is... HERE!',
        targetPlayerId: players[10].playerId,
        reactionCounts: { fire: 7, mic: 3, trash: 3, 'mind-blown': 1, clap: 7 },
        daysAgo: 3,
      },
      {
        playerId: players[9].playerId, // CM Punk
        promoType: 'open-mic',
        title: 'Pipe Bomb 2.0',
        content: 'I sat in my house for a long time, and I watched this league coast on mediocrity. The same recycled storylines, the same tired faces in the main event. Well, the Best in the World is back, and I didn\'t come here to play nice. I came here to shake things up, to be the voice of the voiceless, and to prove that this so-called new era is nothing without CM Punk. I\'m not asking for a spot at the table - I\'m kicking the table over and building a new one.',
        reactionCounts: { fire: 15, mic: 9, trash: 1, 'mind-blown': 8, clap: 11 },
        daysAgo: 5,
      },
      {
        playerId: players[2].playerId, // Undertaker
        promoType: 'return',
        title: 'The Deadman Walks Again',
        content: 'You thought I was gone. You thought the darkness had finally consumed the Deadman. But Death Valley isn\'t a final resting place - it\'s where legends are reborn. I\'ve heard the whispers backstage, the disrespect from a new generation that doesn\'t understand what true power looks like. Let me remind you all: I am The Undertaker. And when the bell tolls, it tolls for thee. Rest... in... peace.',
        reactionCounts: { fire: 9, mic: 4, trash: 0, 'mind-blown': 11, clap: 7 },
        daysAgo: 6,
      },
    ];

    const promoItems: Record<string, unknown>[] = [];
    const promoIds: string[] = [];
    for (const pd of promoData) {
      const promoId = uuidv4();
      promoIds.push(promoId);
      promoItems.push({
        promoId,
        playerId: pd.playerId,
        promoType: pd.promoType,
        ...(pd.title && { title: pd.title }),
        content: pd.content,
        ...(pd.targetPlayerId && { targetPlayerId: pd.targetPlayerId }),
        ...(pd.championshipId && { championshipId: pd.championshipId }),
        reactions: {},
        reactionCounts: pd.reactionCounts || defaultReactionCounts,
        isPinned: pd.isPinned || false,
        isHidden: false,
        createdAt: daysAgo(pd.daysAgo).toISOString(),
        updatedAt: daysAgo(pd.daysAgo).toISOString(),
      });
    }

    // Link the response promo (index 2) to the call-out promo (index 1) (was dynamoDb.update, now set directly)
    promoItems[2].targetPromoId = promoIds[1];

    // ── Site Config ────────────────────────────────────────────
    console.log('Creating site config...');
    const siteConfigItems: Record<string, unknown>[] = [
      {
        configKey: 'features',
        features: {
          challenges: true,
          promos: true,
          contenders: true,
          statistics: true,
          // ECO-15: the seed demonstrates the economy, so it starts switched on.
          economy: true,
          // INJ-13: and stamina and injuries, so the seeded injuries show.
          injuries: true,
        },
        updatedAt: now,
      },
    ];

    // ── Match Types ─────────────────────────────────────────────
    console.log('Creating match types...');
    const defaultMatchTypes = ['Singles', 'Tag Team', 'Triple Threat', 'Fatal 4-Way', '6-Pack Challenge', 'Battle Royal'];
    const matchTypeItems: Record<string, unknown>[] = defaultMatchTypes.map(name => ({
      matchTypeId: uuidv4(),
      name,
      simCategory: 'standard',
      createdAt: now,
      updatedAt: now,
    }));

    // ── Stipulations (BLD-16) ───────────────────────────────────
    // Each stipulation carries the sim category the match sim and
    // wrestler specialties read (see lib/sim/category.ts).
    console.log('Creating stipulations...');
    const defaultStipulations: Array<{ name: string; simCategory: SimCategory }> = [
      { name: 'Standard', simCategory: 'standard' },
      { name: 'No DQ', simCategory: 'hardcore' },
      { name: 'Street Fight', simCategory: 'hardcore' },
      { name: 'Tables Match', simCategory: 'hardcore' },
      { name: 'Ladder Match', simCategory: 'highRisk' },
      { name: 'TLC', simCategory: 'highRisk' },
      { name: 'Submission Match', simCategory: 'technical' },
      { name: 'I Quit', simCategory: 'technical' },
      { name: 'Iron Man', simCategory: 'endurance' },
      { name: 'Last Man Standing', simCategory: 'endurance' },
      { name: 'Steel Cage', simCategory: 'cage' },
      { name: 'Hell in a Cell', simCategory: 'cage' },
    ];
    const stipulationItems: Record<string, unknown>[] = defaultStipulations.map(({ name, simCategory }) => ({
      stipulationId: uuidv4(),
      name,
      simCategory,
      createdAt: now,
      updatedAt: now,
    }));

    // ── Rivalries (RIV-18) ─────────────────────────────────────
    // Three example rivalries referencing the existing seeded
    // players so /rivalries renders meaningfully out of the box:
    //
    //   1. ACTIVE / hot — players[0] (Stone Cold) vs players[1] (The Rock)
    //   2. COMPLETED / cold — players[6] (John Cena) vs players[10] (Roman Reigns)
    //   3. PENDING / warm — players[2] vs players[3], no sub-data
    //
    // Rivalry 1 also tags the first 3 completed matches and the
    // first 2 promos with its rivalryId so the rivalry detail page
    // shows real history. Rivalry 2 tags 2 more completed matches.
    console.log('Creating rivalries (3 sample storylines)...');
    const rivalries: Record<string, unknown>[] = [];
    const rivalryMessages: Record<string, unknown>[] = [];
    const rivalryNotes: Record<string, unknown>[] = [];

    const buildRivalry = (input: {
      rivalryId: string;
      title: string;
      description: string;
      status: 'active' | 'completed' | 'pending';
      heat: 'cold' | 'warm' | 'hot';
      requesterPlayerId: string;
      rivalPlayerId: string;
      startedAgoDays?: number;
      endedAgoDays?: number;
      moderatedBy?: string;
    }) => {
      const createdAt = daysAgo(input.startedAgoDays ?? 14).toISOString();
      const updatedAt = input.endedAgoDays
        ? daysAgo(input.endedAgoDays).toISOString()
        : now;
      rivalries.push({
        rivalryId: input.rivalryId,
        recordType: 'META',
        title: input.title,
        description: input.description,
        status: input.status,
        heat: input.heat,
        requestedBy: input.requesterPlayerId,
        moderatedBy: input.moderatedBy,
        startedAt: input.status !== 'pending' ? createdAt : undefined,
        endedAt: input.status === 'completed' ? updatedAt : undefined,
        createdAt,
        updatedAt,
      });
      rivalries.push({
        rivalryId: input.rivalryId,
        recordType: `PARTICIPANT#${input.requesterPlayerId}`,
        participantId: input.requesterPlayerId,
        role: 'instigator',
        addedAt: createdAt,
      });
      rivalries.push({
        rivalryId: input.rivalryId,
        recordType: `PARTICIPANT#${input.rivalPlayerId}`,
        participantId: input.rivalPlayerId,
        role: 'rival',
        addedAt: createdAt,
      });
    };

    const rivalry1Id = uuidv4();
    const rivalry2Id = uuidv4();
    const rivalry3Id = uuidv4();

    buildRivalry({
      rivalryId: rivalry1Id,
      title: 'Bottom Line vs. The People\'s Champ',
      description: 'A bitter feud over who really runs WWF — the Texas Rattlesnake or the Brahma Bull.',
      status: 'active',
      heat: 'hot',
      requesterPlayerId: players[0].playerId,
      rivalPlayerId: players[1].playerId,
      startedAgoDays: 21,
      moderatedBy: 'seed-script',
    });

    buildRivalry({
      rivalryId: rivalry2Id,
      title: 'Tribal Chief vs. Cenation Leader',
      description: 'A historical clash between two top-tier headliners. Closed after the rematch.',
      status: 'completed',
      heat: 'cold',
      requesterPlayerId: players[10].playerId,
      rivalPlayerId: players[6].playerId,
      startedAgoDays: 120,
      endedAgoDays: 30,
      moderatedBy: 'seed-script',
    });

    buildRivalry({
      rivalryId: rivalry3Id,
      title: 'New feud — pending GM approval',
      description: 'A brand-new rivalry request awaiting moderation.',
      status: 'pending',
      heat: 'warm',
      requesterPlayerId: players[2].playerId,
      rivalPlayerId: players[3].playerId,
      startedAgoDays: 2,
    });

    // Tag the first 5 completed matches + first 2 promos to rivalry 1
    // (scorching tier — five matches is the minimum to push heatScore past
    // the +60 scorching threshold given the weight cap).
    let taggedCompleted = 0;
    for (const m of matches) {
      if (m.status === 'completed' && taggedCompleted < 5) {
        m.rivalryId = rivalry1Id;
        m.participants = [players[0].playerId, players[1].playerId];
        m.winners = taggedCompleted === 1 ? [players[1].playerId] : [players[0].playerId];
        m.losers = taggedCompleted === 1 ? [players[0].playerId] : [players[1].playerId];
        taggedCompleted++;
      }
    }
    if (promoItems[0]) {
      promoItems[0].rivalryId = rivalry1Id;
      promoItems[0].playerId = players[0].playerId;
    }
    if (promoItems[1]) {
      promoItems[1].rivalryId = rivalry1Id;
      promoItems[1].playerId = players[1].playerId;
    }

    // Tag the remaining 3 completed matches to rivalry 2 (cold tier).
    let taggedR2 = 0;
    for (const m of matches) {
      if (m.status === 'completed' && !m.rivalryId && taggedR2 < 3) {
        m.rivalryId = rivalry2Id;
        m.participants = [players[6].playerId, players[10].playerId];
        m.winners = taggedR2 === 0 ? [players[10].playerId] : [players[6].playerId];
        m.losers = taggedR2 === 0 ? [players[6].playerId] : [players[10].playerId];
        taggedR2++;
      }
    }
    if (promoItems[2]) {
      promoItems[2].rivalryId = rivalry2Id;
      promoItems[2].playerId = players[10].playerId;
    }

    // ── Match ratings + heat seed (RIV-33) ─────────────────────
    // Stamp rating aggregates directly on the completed matches and
    // emit individual MatchRatings rows using synthetic seed-rater
    // user IDs. Rivalry heat is set to the centre-of-tier value so the
    // recompute endpoint converges on the same answer.
    //
    //   rivalry 1 (active)    → scorching: avg ≈ 5.0, 8 raters per match
    //   rivalry 2 (completed) → cold:      avg ≈ 1.0, 6 raters per match
    //   rivalry 3 (pending)   → warm:      no rated matches
    //
    // Synthetic raters (`seed-rater-1` … `seed-rater-8`) are the
    // shape `submitRating` expects but are not Cognito users — they
    // exist only so the MatchRatings table has realistic populations
    // for the dashboard "already rated" badge, BestMatches stats, and
    // visual smoke testing.
    console.log('Creating match ratings + heat aggregates...');
    const matchRatings: Record<string, unknown>[] = [];
    const ratersFor = (n: number): string[] =>
      Array.from({ length: n }, (_, i) => `seed-rater-${i + 1}`);

    const stampRating = (
      match: Record<string, unknown>,
      stars: number[],
      markMotn = false,
    ): void => {
      if (!stars.length) return;
      const sum = stars.reduce((s, v) => s + v, 0);
      const ratingAverage = sum / stars.length;
      match.ratingAverage = ratingAverage;
      match.starRating = roundToHalfStar(ratingAverage);
      match.ratingsCount = stars.length;
      if (markMotn) match.matchOfTheNight = true;
      const raters = ratersFor(stars.length);
      const matchId = match.matchId as string;
      const matchDate = match.date as string;
      for (let i = 0; i < stars.length; i++) {
        matchRatings.push({
          matchId,
          userId: raters[i],
          rating: stars[i],
          // Stagger createdAt so they are deterministically ordered.
          createdAt: new Date(new Date(matchDate).getTime() + (i + 1) * 60_000).toISOString(),
        });
      }
    };

    // Rivalry 1: 5 matches, each averaging 5.0 stars with 8 raters →
    // contribution per match = (5.0 - 2.5) * 5 (capped weight) = 12.5
    // total = 62.5 → scorching.
    const r1Matches = matches.filter((m) => m.rivalryId === rivalry1Id);
    for (let i = 0; i < r1Matches.length; i++) {
      // Mix in one 4.5 to keep starRating realistic but still scorching.
      const stars = i === 0 ? [5, 5, 5, 5, 5, 5, 5, 5] : [5, 5, 5, 5, 4.5, 5, 5, 5];
      stampRating(r1Matches[i], stars, i === 0); // First match also MOTN.
    }

    // Rivalry 2: 3 matches averaging ~1.0 with 6 raters →
    // contribution per match = (1.0 - 2.5) * 5 = -7.5 → total -22.5 → cold.
    const r2Matches = matches.filter((m) => m.rivalryId === rivalry2Id);
    for (const m of r2Matches) {
      stampRating(m, [1, 1, 0.5, 1.5, 1, 1]);
    }

    // Set the heat on rivalries to the centre-of-tier value (matches what
    // recomputeRivalryHeat would produce for the averages above).
    const rivalryHeatById: Record<string, HeatTier> = {
      [rivalry1Id]: 'scorching',
      [rivalry2Id]: 'cold',
      [rivalry3Id]: 'warm',
    };
    for (const row of rivalries) {
      if (row.recordType !== 'META') continue;
      const id = row.rivalryId as string;
      const tier = rivalryHeatById[id];
      if (!tier) continue;
      row.heat = tier;
      row.heatScore = HEAT_TIER_CENTRES[tier];
    }

    // Rivalry 1 messages (mixed audience).
    const r1Messages: Array<{ playerId: string; body: string; audience: 'all' | 'participants' | 'admins'; ago: number }> = [
      { playerId: players[0].playerId, body: 'Best of luck on screen. Off-mic — let\'s talk pacing for the rematch.', audience: 'participants', ago: 14 },
      { playerId: players[1].playerId, body: 'Agreed. Want to escalate slower or sprint to a ladder match?', audience: 'participants', ago: 13 },
      { playerId: 'system', body: 'Rivalry approved by seed-script.', audience: 'all', ago: 21 },
      { playerId: players[0].playerId, body: 'GM heads-up: I want the heel turn at PPV-2, not earlier.', audience: 'admins', ago: 10 },
      { playerId: players[1].playerId, body: 'OK with that. We need a clean win for me in the next street fight to set it up.', audience: 'participants', ago: 9 },
      { playerId: players[0].playerId, body: 'Public taunt: see you Monday.', audience: 'all', ago: 5 },
      { playerId: players[1].playerId, body: 'I\'ll be there. Hope the People are too.', audience: 'all', ago: 5 },
      { playerId: players[0].playerId, body: '🔒 Behind-the-scenes only: please make sure the ref counts the pin properly this time.', audience: 'admins', ago: 3 },
    ];
    for (const m of r1Messages) {
      rivalryMessages.push({
        rivalryId: rivalry1Id,
        messageId: uuidv4(),
        authorPlayerId: m.playerId,
        body: m.body,
        audience: m.audience,
        createdAt: daysAgo(m.ago).toISOString(),
      });
    }

    // Rivalry 2 messages (lighter, all public).
    const r2Messages: Array<{ playerId: string; body: string; audience: 'all' | 'participants'; ago: number }> = [
      { playerId: 'system', body: 'Rivalry approved by seed-script.', audience: 'all', ago: 120 },
      { playerId: players[10].playerId, body: 'Acknowledge me.', audience: 'all', ago: 100 },
      { playerId: players[6].playerId, body: 'Never.', audience: 'all', ago: 99 },
      { playerId: players[10].playerId, body: 'Round 2 at the dome.', audience: 'participants', ago: 80 },
      { playerId: players[6].playerId, body: 'See you there.', audience: 'participants', ago: 79 },
      { playerId: 'system', body: 'Rivalry concluded by seed-script.', audience: 'all', ago: 30 },
    ];
    for (const m of r2Messages) {
      rivalryMessages.push({
        rivalryId: rivalry2Id,
        messageId: uuidv4(),
        authorPlayerId: m.playerId,
        body: m.body,
        audience: m.audience,
        createdAt: daysAgo(m.ago).toISOString(),
      });
    }

    // Rivalry 1 storyline notes + plan notes.
    const r1Notes: Array<{ noteType: 'storyline' | 'plan'; body: string; visibility: 'all' | 'participants' | 'admins'; authorPlayerId: string; ago: number; scheduledFor?: string; linkedMatchId?: string }> = [
      { noteType: 'storyline', body: 'Confrontation backstage after the last show — Stone Cold dumped beer on The Rock\'s suit.', visibility: 'all', authorPlayerId: 'seed-script', ago: 14 },
      { noteType: 'storyline', body: 'The Rock cut a promo calling out Austin\'s family — escalation point.', visibility: 'participants', authorPlayerId: players[1].playerId, ago: 10 },
      { noteType: 'storyline', body: 'Wrestler suggestion: would love a brawl through the crowd next week.', visibility: 'admins', authorPlayerId: players[0].playerId, ago: 4 },
      { noteType: 'plan', body: 'Plan A: street fight at next PPV — Stone Cold wins clean.', visibility: 'admins', authorPlayerId: 'seed-script', ago: 7, scheduledFor: daysFromNow(14).toISOString(), linkedMatchId: matches.find((m) => m.status === 'scheduled' && m.rivalryId === undefined)?.matchId as string | undefined },
      { noteType: 'plan', body: 'Plan B: title match payoff at WrestleMania — depends on outcome of street fight.', visibility: 'admins', authorPlayerId: 'seed-script', ago: 5, scheduledFor: daysFromNow(60).toISOString() },
    ];
    for (const n of r1Notes) {
      const createdAt = daysAgo(n.ago).toISOString();
      const note: Record<string, unknown> = {
        rivalryId: rivalry1Id,
        noteId: uuidv4(),
        noteType: n.noteType,
        visibility: n.visibility,
        body: n.body,
        authorPlayerId: n.authorPlayerId,
        createdAt,
        updatedAt: createdAt,
      };
      if (n.scheduledFor) note.scheduledFor = n.scheduledFor;
      if (n.linkedMatchId) note.linkedMatchId = n.linkedMatchId;
      rivalryNotes.push(note);
    }

    // Rivalry 2 storyline notes (no active plans — concluded).
    const r2Notes: Array<{ body: string; visibility: 'all' | 'participants'; ago: number }> = [
      { body: 'Started after Reigns headbutted Cena on the post-show — kicked off the program.', visibility: 'all', ago: 120 },
      { body: 'Wrapped at the Anniversary show — clean pin, mutual respect spot afterward.', visibility: 'all', ago: 30 },
    ];
    for (const n of r2Notes) {
      const createdAt = daysAgo(n.ago).toISOString();
      rivalryNotes.push({
        rivalryId: rivalry2Id,
        noteId: uuidv4(),
        noteType: 'storyline',
        visibility: n.visibility,
        body: n.body,
        authorPlayerId: 'seed-script',
        createdAt,
        updatedAt: createdAt,
      });
    }

    // ── Progression: Young Boys call-up track + prospects (CUP-04, CUP-12) ──
    // The default call-up track, plus four Young Boys prospects at very
    // different points on it. Their rows are computed here with the same
    // policy the recompute uses, so the board, the profile bar and the
    // banner have something to show straight after a seed:
    //   Ace   → 100% (every goal met), flagged "under consideration"
    //   Blaze → ~70% (matches, wins and rating close, one promo short)
    //   Comet → ~23% (a handful of matches, one reacted promo)
    //   Dash  → 10%  (four losses, nothing rated yet)
    // Ace also has one match from before joining Young Boys, which the
    // `sinceJoinedDivision` window leaves out. The main-roster players dealt
    // into Young Boys above joined `now`, so they sit at 0%.
    console.log('Creating Young Boys prospects and call-up progress...');
    const youngBoysDivision = divisions.find((division) => division.isDevelopmental === true);
    const youngBoysJoinedAt = daysAgo(21).toISOString();
    type ProspectKey = 'ace' | 'blaze' | 'comet' | 'dash';
    const prospectSeeds: Array<{ key: ProspectKey; name: string; wrestler: string }> = [
      { key: 'ace', name: 'Kenta Mori', wrestler: 'Ace Rookie' },
      { key: 'blaze', name: 'Leo Vance', wrestler: 'Blaze Carter' },
      { key: 'comet', name: 'Nico Reyes', wrestler: 'Comet Kid' },
      { key: 'dash', name: 'Owen Price', wrestler: 'Dash Malone' },
    ];
    const prospects: Player[] = youngBoysDivision
      ? prospectSeeds.map((seed) => ({
        playerId: uuidv4(),
        name: seed.name,
        currentWrestler: seed.wrestler,
        wins: 0,
        losses: 0,
        draws: 0,
        divisionId: youngBoysDivision.divisionId,
        ...divisionMovePatch(youngBoysJoinedAt),
        createdAt: daysAgo(45).toISOString(),
        updatedAt: now,
      }))
      : [];
    const prospectByKey = new Map(prospectSeeds.map((seed, index) => [seed.key, prospects[index]]));
    const prospectId = (key: ProspectKey): string => prospectByKey.get(key)?.playerId ?? '';
    // Main-roster sparring partners: their own window starts `now`, so these
    // bouts only count for the prospect.
    const sparring = [players[3].playerId, players[7].playerId, players[11].playerId];

    const youngBoysMatches: Match[] = [];
    const youngBoysRatings: Record<string, unknown>[] = [];
    const youngBoysBout = (winnerId: string, loserId: string, ago: number, stars: number[] = []): void => {
      const matchId = uuidv4();
      const date = daysAgo(ago).toISOString();
      const match: Match = {
        matchId,
        date,
        matchFormat: 'singles',
        participants: [winnerId, loserId],
        winners: [winnerId],
        losers: [loserId],
        isChampionship: false,
        seasonId: season.seasonId,
        status: 'completed',
        ratingsCount: stars.length,
        createdAt: date,
      };
      if (stars.length > 0) {
        const ratingAverage = stars.reduce((sum, value) => sum + value, 0) / stars.length;
        match.ratingAverage = ratingAverage;
        match.starRating = roundToHalfStar(ratingAverage);
        stars.forEach((rating, index) => {
          youngBoysRatings.push({
            matchId,
            userId: `seed-rater-${index + 1}`,
            rating,
            createdAt: new Date(Date.parse(date) + (index + 1) * 60_000).toISOString(),
          });
        });
      }
      youngBoysMatches.push(match);
      for (const prospect of prospects) {
        if (prospect.playerId === winnerId) prospect.wins += 1;
        if (prospect.playerId === loserId) prospect.losses += 1;
      }
    };

    // Reactions come from synthetic `seed-fan-*` users, never the author.
    const reactionCycle: ReactionType[] = ['fire', 'clap', 'mic', 'mind-blown', 'fire', 'clap'];
    const youngBoysPromos: Promo[] = [];
    const youngBoysPromo = (playerId: string, title: string, content: string, reactionCount: number, ago: number): void => {
      const reactions: Record<string, ReactionType> = {};
      const reactionCounts: Record<ReactionType, number> = { fire: 0, mic: 0, trash: 0, 'mind-blown': 0, clap: 0 };
      for (let i = 0; i < reactionCount; i++) {
        const reaction = reactionCycle[i % reactionCycle.length];
        reactions[`seed-fan-${i + 1}`] = reaction;
        reactionCounts[reaction] += 1;
      }
      const createdAt = daysAgo(ago).toISOString();
      youngBoysPromos.push({
        promoId: uuidv4(),
        playerId,
        promoType: 'open-mic',
        title,
        content,
        reactions,
        reactionCounts,
        isPinned: false,
        isHidden: false,
        createdAt,
        updatedAt: createdAt,
      });
    };

    if (prospects.length > 0) {
      const ace = prospectId('ace');
      const blaze = prospectId('blaze');
      const comet = prospectId('comet');
      const dash = prospectId('dash');
      youngBoysBout(ace, sparring[2], 40); // before joining Young Boys: not counted
      youngBoysBout(ace, blaze, 20, [3.5, 3, 4]);
      youngBoysBout(ace, comet, 18, [3, 3.5]);
      youngBoysBout(ace, dash, 17, [4, 3.5, 3]);
      youngBoysBout(blaze, ace, 16, [3, 3]);
      youngBoysBout(ace, blaze, 14, [3.5, 4]);
      youngBoysBout(blaze, comet, 13, [2.5, 3]);
      youngBoysBout(ace, sparring[0], 12);
      youngBoysBout(blaze, dash, 11, [1.5, 2]);
      youngBoysBout(ace, comet, 10, [3, 3]);
      youngBoysBout(comet, dash, 9);
      youngBoysBout(blaze, ace, 8);
      youngBoysBout(sparring[0], blaze, 7);
      youngBoysBout(ace, sparring[1], 6);
      youngBoysBout(ace, dash, 4);

      youngBoysPromo(ace, 'Knocking on the Door', 'Three weeks in the Young Boys and I have not stopped. Every night I learn something, every night I get better. The main roster can hear me knocking, and I am not going to stop until somebody opens the door.', 5, 15);
      youngBoysPromo(ace, 'Respect the Grind', 'Nobody handed me anything. I sweep the ring, I carry the bags, and then I go out there and steal the show. Keep watching.', 4, 9);
      youngBoysPromo(ace, 'Ready When You Are', 'To the GMs: I am ready. To the locker room: so are you, you just do not know it yet.', 3, 3);
      youngBoysPromo(blaze, 'Fired Up', 'They keep putting me in there with Ace. Good. Iron sharpens iron, and I am getting sharper every week.', 4, 12);
      youngBoysPromo(blaze, 'Still Burning', 'Lost one, won one. That is the job. See you next week.', 1, 5);
      youngBoysPromo(comet, 'Watch the Sky', 'I am new here, but I move fast. Blink and you will miss me.', 3, 8);
    }

    const progressionTracks: ProgressionTrack[] = youngBoysDivision
      ? [buildDefaultCallupTrack({ trackId: uuidv4(), fromDivisionId: youngBoysDivision.divisionId, now })]
      : [];
    const playerProgressionRows: PlayerProgression[] = [];
    const progressionEventRows: ProgressionEvent[] = [];
    const callupTrack = progressionTracks[0];
    if (callupTrack && youngBoysDivision) {
      const youngBoysPlayers: Player[] = [
        ...players.filter((player) => player.divisionId === youngBoysDivision.divisionId),
        ...prospects,
      ];
      const { inputs } = buildProgressionInputs(
        youngBoysPlayers.map((player) => player.playerId),
        { players: youngBoysPlayers, matches: youngBoysMatches, promos: youngBoysPromos, challenges: [] },
      );
      const activeSeason: Season = { ...season, status: 'active' };
      for (const player of youngBoysPlayers) {
        const playerInputs = inputs.get(player.playerId);
        if (!playerInputs) continue;
        const { progressPct, goals } = computeProgress(
          callupTrack,
          playerInputs,
          resolveProgressionWindow(callupTrack.windowMode, player, activeSeason),
        );
        // Record what is already reached as announced, so the first real
        // recompute does not send a burst of milestone notifications.
        playerProgressionRows.push({
          playerId: player.playerId,
          trackId: callupTrack.trackId,
          progressPct,
          goals,
          computedAt: now,
          notifiedThresholds: PROGRESS_MILESTONE_THRESHOLDS.filter((threshold) => progressPct >= threshold),
          notifiedGoalIds: goals.filter((goal) => goal.met).map((goal) => goal.goalId),
        });
      }

      const flagged = playerProgressionRows.find((row) => row.playerId === prospectId('ace'));
      if (flagged) {
        const markedAt = daysAgo(1).toISOString();
        flagged.consideration = {
          status: 'considering',
          markedBy: 'seed-script',
          markedAt,
          note: 'Every goal met. Pencil in for the next draft.',
        };
        progressionEventRows.push({
          eventId: uuidv4(),
          playerId: flagged.playerId,
          trackId: callupTrack.trackId,
          kind: 'callup',
          type: 'consideration_added',
          fromDivisionId: youngBoysDivision.divisionId,
          actorUserId: 'seed-script',
          createdAt: markedAt,
        });
      }
    }

    // ── A simulated result (BLD-15) ─────────────────────────────
    // One match settled by the official sim, so the "Simulated" badge and the
    // play-by-play show straight after a seed: Shawn Michaels (high-flyer,
    // ladder specialist) against Bret Hart (technician) in a Ladder Match.
    // Neutral form and a fixed seed, so every seed stores the same result.
    console.log('Creating a simulated match...');
    const simulatedMatches: Match[] = [];
    {
      const simPlayers = [players[4], players[5]];
      const ladderStipulation = defaultStipulations.find((row) => row.name === 'Ladder Match');
      const stipulationId = stipulationItems.find((row) => row.name === ladderStipulation?.name)?.stipulationId;
      const category: SimCategory = ladderStipulation?.simCategory ?? 'standard';
      const sides: SimSide[] = simPlayers.map((player, index) => {
        const division = divisions.find((candidate) => candidate.divisionId === player.divisionId);
        const { effective } = toPlayerBuildView(player, division);
        return { sideId: `side-${index + 1}`, members: [competitorFromBuild(player.playerId, effective)] };
      });
      const result = simulate(sides, { category, seed: SEEDED_SIM_SEED });
      const names: Record<string, string> = {};
      const moves: Record<string, PlayByPlayMoveset> = {};
      for (const player of simPlayers) {
        names[player.playerId] = player.currentWrestler;
        moves[player.playerId] = { signatures: player.signatures, finishers: player.finishers };
      }
      const playerIdsBySide = new Map(sides.map((side) => [side.sideId, side.members.map((member) => member.playerId)]));
      const winners = playerIdsBySide.get(result.winnerSideId) ?? [];
      const losers = simPlayers.map((player) => player.playerId).filter((playerId) => !winners.includes(playerId));
      const date = daysAgo(3).toISOString();
      const simulation: MatchSimulation = {
        seed: result.seed,
        category: result.category,
        rulesVersion: result.rulesVersion,
        inputsDigest: result.inputsDigest,
        winnerSideId: result.winnerSideId,
        probabilities: result.probabilities.map((entry) => ({
          sideId: entry.sideId,
          playerIds: playerIdsBySide.get(entry.sideId) ?? [],
          pct: Math.round(entry.probability * 1000) / 10,
        })),
        playByPlay: buildPlayByPlay(result, sides, names, moves),
        specialtyHits: result.specialtyHits,
        scaledPlayerIds: [],
        formWindow: { kind: 'season', seasonId: season.seasonId },
        simulatedAt: date,
        simulatedBy: 'seed-script',
      };
      simulatedMatches.push({
        matchId: uuidv4(),
        date,
        matchFormat: 'singles',
        ...(typeof stipulationId === 'string' ? { stipulationId } : {}),
        participants: simPlayers.map((player) => player.playerId),
        winners,
        losers,
        isChampionship: false,
        seasonId: season.seasonId,
        status: 'completed',
        ratingsCount: 0,
        createdAt: date,
        resultSource: 'simulation',
        simulation,
      });
    }

    // ── Division ladder: promotion / relegation (DMV-10) ─────────
    // Makes the promotion & relegation epic demonstrable straight after a
    // seed. The tiered divisions get their default tracks, and the
    // main-roster players are set up so each feature has someone to show:
    //   Undertaker, John Cena (NXT) → promotion watch, strong recent form
    //   CM Punk (SmackDown)         → relegation watch (GM-only), a real slump
    //   The Rock (SmackDown)        → losing streak, but every loss is in the
    //                                 scorching rivalry with Stone Cold, so his
    //                                 relegation danger stays near 0 (house rule)
    //   Edge (Raw)                  → history Young Boys → NXT → Raw, promoted
    //                                 at the end of the Pilot Season
    // Rows are computed with the same policy and inputs as the recompute,
    // so the first real recompute agrees with them.
    console.log('Creating the division ladder: tracks, watch flags and history...');
    const [rawDivision, smackDownDivision, nxtDivision] = divisions;
    const [stoneCold, theRock, undertaker, , shawn, bret, cena, , edge, punk, roman] = players;
    const tieredPlayers = players.filter((player) => player.divisionId !== youngBoysDivision?.divisionId);

    // Fixed records so the standings zones land on the right players.
    // [wins, losses] all-time, in Season 1, and in the Pilot Season.
    const ladderRecords = new Map<string, { allTime: [number, number]; season: [number, number]; pilot: [number, number] }>([
      [stoneCold.playerId, { allTime: [16, 4], season: [8, 1], pilot: [10, 2] }],
      [edge.playerId, { allTime: [13, 5], season: [6, 2], pilot: [11, 1] }],
      [shawn.playerId, { allTime: [9, 10], season: [3, 5], pilot: [6, 6] }],
      [theRock.playerId, { allTime: [12, 9], season: [5, 6], pilot: [8, 4] }],
      [bret.playerId, { allTime: [11, 8], season: [4, 3], pilot: [7, 5] }],
      [punk.playerId, { allTime: [4, 15], season: [1, 9], pilot: [2, 10] }],
      [undertaker.playerId, { allTime: [15, 3], season: [9, 1], pilot: [9, 3] }],
      [cena.playerId, { allTime: [13, 5], season: [7, 3], pilot: [7, 5] }],
      [roman.playerId, { allTime: [7, 11], season: [3, 5], pilot: [4, 8] }],
    ]);
    for (const player of tieredPlayers) {
      const record = ladderRecords.get(player.playerId);
      if (!record) continue;
      [player.wins, player.losses] = record.allTime;
      player.draws = 0;
      // Joined when the season started, so the `sinceJoinedDivision` window sees it.
      Object.assign(player, divisionMovePatch(season.startDate));
      const standing = seasonStandingsItems.find((row) => row.playerId === player.playerId);
      if (standing) {
        [standing.wins, standing.losses] = record.season;
        standing.draws = 0;
      }
    }

    // A completed season before Season 1, with its end-of-season review (DMV-03).
    const pilotSeason: Season = {
      seasonId: uuidv4(),
      name: 'Pilot Season',
      startDate: daysAgo(120).toISOString(),
      endDate: daysAgo(31).toISOString(),
      status: 'completed',
      createdAt: daysAgo(120).toISOString(),
      updatedAt: daysAgo(31).toISOString(),
    };
    const promotedAt = daysAgo(30).toISOString();
    Object.assign(edge, divisionMovePatch(promotedAt));

    const ladderTracks = planDefaultLadderTracks(divisions, [], now, uuidv4);
    const ladderTrack = (kind: ProgressionKind, divisionId: string): ProgressionTrack | undefined =>
      ladderTracks.find((track) => track.kind === kind && track.fromDivisionId === divisionId);

    // Recent bouts, newer than every other seeded match, so a player's
    // "last 8 matches" are exactly these.
    const ladderMatches: Match[] = [];
    const ladderRatings: Record<string, unknown>[] = [];
    const ladderBout = (
      winnerId: string,
      loserId: string,
      hours: number,
      options: { stars?: number[]; rivalryId?: string; matchOfTheNight?: boolean } = {},
    ): void => {
      const matchId = uuidv4();
      const date = hoursAgo(hours).toISOString();
      const stars = options.stars ?? [];
      const match: Match = {
        matchId,
        date,
        matchFormat: 'singles',
        participants: [winnerId, loserId],
        winners: [winnerId],
        losers: [loserId],
        isChampionship: false,
        seasonId: season.seasonId,
        status: 'completed',
        ratingsCount: stars.length,
        createdAt: date,
      };
      if (options.rivalryId) match.rivalryId = options.rivalryId;
      if (options.matchOfTheNight) match.matchOfTheNight = true;
      if (stars.length > 0) {
        const ratingAverage = stars.reduce((sum, value) => sum + value, 0) / stars.length;
        match.ratingAverage = ratingAverage;
        match.starRating = roundToHalfStar(ratingAverage);
        stars.forEach((rating, index) => {
          ladderRatings.push({
            matchId,
            userId: `seed-rater-${index + 1}`,
            rating,
            createdAt: new Date(Date.parse(date) + (index + 1) * 60_000).toISOString(),
          });
        });
      }
      ladderMatches.push(match);
    };
    // The Young Boys regulars are the opposition: their own window starts `now`.
    const [jobberA, jobberB, jobberC] = [players[3].playerId, players[7].playerId, players[11].playerId];

    // Undertaker: 7-1, well rated, one Match of the Night.
    ladderBout(undertaker.playerId, jobberA, 6, { stars: [4, 4.5], matchOfTheNight: true });
    ladderBout(undertaker.playerId, jobberB, 14, { stars: [3.5, 4] });
    ladderBout(undertaker.playerId, jobberC, 22, { stars: [4, 3.5] });
    ladderBout(roman.playerId, undertaker.playerId, 30, { stars: [3.5, 3.5] });
    ladderBout(undertaker.playerId, jobberA, 38, { stars: [4, 4] });
    ladderBout(undertaker.playerId, jobberB, 46);
    ladderBout(undertaker.playerId, jobberC, 54);
    ladderBout(undertaker.playerId, jobberA, 62);
    // Cena: 6-2 and well rated (enough to lift his rivalry-2 duds over 3.25).
    ladderBout(cena.playerId, jobberB, 8, { stars: [4.5, 4.5] });
    ladderBout(cena.playerId, jobberC, 16, { stars: [4.5, 5] });
    ladderBout(jobberA, cena.playerId, 24, { stars: [4, 4.5] });
    ladderBout(cena.playerId, jobberB, 32, { stars: [4.5, 4] });
    ladderBout(cena.playerId, jobberC, 40, { stars: [5, 4.5] });
    ladderBout(jobberA, cena.playerId, 48, { stars: [4.5, 4.5] });
    ladderBout(cena.playerId, jobberB, 56, { stars: [5, 4.5] });
    ladderBout(cena.playerId, jobberC, 64);
    // CM Punk: eight straight losses outside any storyline, poorly rated.
    [jobberA, jobberB, jobberC, jobberA, jobberB, jobberC, jobberA, jobberB].forEach((winnerId, index) => {
      ladderBout(winnerId, punk.playerId, 10 + index * 8, index < 5 ? { stars: [1.5, 2] } : {});
    });
    // The Rock: three more losses to Stone Cold, all in their scorching rivalry.
    // Relegation metrics skip hot-angle losses, so no danger builds.
    ladderBout(stoneCold.playerId, theRock.playerId, 4, { rivalryId: rivalry1Id });
    ladderBout(stoneCold.playerId, theRock.playerId, 28, { rivalryId: rivalry1Id });
    ladderBout(stoneCold.playerId, theRock.playerId, 52, { rivalryId: rivalry1Id });
    // Everyone else stays active.
    ladderBout(edge.playerId, jobberC, 12, { stars: [3.5, 4] });
    ladderBout(edge.playerId, jobberA, 36);
    ladderBout(shawn.playerId, jobberB, 20, { stars: [4, 4] });
    ladderBout(bret.playerId, jobberC, 26, { stars: [3.5, 3.5] });
    ladderBout(roman.playerId, jobberB, 44);

    const ladderRivalries: Rivalry[] = rivalries
      .filter((row) => row.recordType === 'META')
      .map((row) => ({
        rivalryId: String(row.rivalryId),
        title: String(row.title),
        status: row.status as RivalryStatus,
        heat: row.heat as RivalryHeat,
        heatScore: Number(row.heatScore ?? 0),
        participants: [],
        requestedBy: String(row.requestedBy),
        createdAt: String(row.createdAt),
        updatedAt: String(row.updatedAt),
      }));
    const { inputs: ladderInputs } = buildProgressionInputs(
      tieredPlayers.map((player) => player.playerId),
      {
        players: tieredPlayers,
        matches: [...matches, ...tagMatches, ...youngBoysMatches, ...ladderMatches, ...simulatedMatches].filter(isCompletedMatch),
        promos: [],
        challenges: [],
        // No seeded title belongs to NXT, the only division with a promotion
        // track, so contender ranks cannot change any row here.
        ladder: { rivalries: ladderRivalries, championships: [], contenderRankings: [] },
        asOf: now,
      },
    );
    const ladderSeason: Season = { ...season, status: 'active' };
    for (const player of tieredPlayers) {
      const playerInputs = ladderInputs.get(player.playerId);
      if (!playerInputs) continue;
      for (const track of ladderTracks.filter((candidate) => candidate.fromDivisionId === player.divisionId)) {
        const { progressPct, goals } = computeProgress(
          track,
          playerInputs,
          resolveProgressionWindow(track.windowMode, player, ladderSeason),
        );
        const row: PlayerProgression = { playerId: player.playerId, trackId: track.trackId, progressPct, goals, computedAt: now };
        if (track.kind === 'promotion') {
          // Relegation tracks never announce milestones, so only promotion rows need these.
          row.notifiedThresholds = PROGRESS_MILESTONE_THRESHOLDS.filter((threshold) => progressPct >= threshold);
          row.notifiedGoalIds = goals.filter((goal) => goal.met).map((goal) => goal.goalId);
        }
        playerProgressionRows.push(row);
      }
    }

    // GM flags: two on promotion watch (public), one on relegation watch (GM-only).
    const flags: Array<{ playerId: string; kind: ProgressionKind; divisionId: string; ago: number; note: string }> = [
      { playerId: undertaker.playerId, kind: 'promotion', divisionId: nxtDivision.divisionId, ago: 2, note: 'Dominant run. Main roster ready.' },
      { playerId: cena.playerId, kind: 'promotion', divisionId: nxtDivision.divisionId, ago: 1, note: 'Crowd loves him. One more big win.' },
      { playerId: punk.playerId, kind: 'relegation', divisionId: smackDownDivision.divisionId, ago: 1, note: 'Eight straight losses. Talk to him first.' },
    ];
    for (const flag of flags) {
      const track = ladderTrack(flag.kind, flag.divisionId);
      const row = track && playerProgressionRows.find((candidate) =>
        candidate.playerId === flag.playerId && candidate.trackId === track.trackId);
      if (!track || !row) continue;
      const markedAt = daysAgo(flag.ago).toISOString();
      row.consideration = { status: 'considering', markedBy: 'seed-script', markedAt, note: flag.note };
      progressionEventRows.push({
        eventId: uuidv4(),
        playerId: flag.playerId,
        trackId: track.trackId,
        kind: flag.kind,
        type: 'consideration_added',
        fromDivisionId: flag.divisionId,
        actorUserId: 'seed-script',
        createdAt: markedAt,
      });
    }

    // Edge's division history: called up from Young Boys to NXT, then
    // promoted to Raw (announced) when the Pilot Season ended.
    const nxtPromotionTrack = ladderTrack('promotion', nxtDivision.divisionId);
    if (callupTrack && youngBoysDivision && nxtPromotionTrack) {
      progressionEventRows.push(
        {
          eventId: uuidv4(),
          playerId: edge.playerId,
          trackId: callupTrack.trackId,
          kind: 'callup',
          type: 'executed',
          fromDivisionId: youngBoysDivision.divisionId,
          toDivisionId: nxtDivision.divisionId,
          actorUserId: 'seed-script',
          createdAt: daysAgo(150).toISOString(),
        },
        {
          eventId: uuidv4(),
          playerId: edge.playerId,
          trackId: nxtPromotionTrack.trackId,
          kind: 'promotion',
          type: 'executed',
          fromDivisionId: nxtDivision.divisionId,
          toDivisionId: rawDivision.divisionId,
          actorUserId: 'seed-script',
          createdAt: promotedAt,
          announced: true,
        },
      );
    }

    // BLD-15: Roman Reigns moved from SmackDown to NXT before the Pilot
    // Season. His build was bought on SmackDown's budget, so it is over
    // NXT's and the sim scales it down until he re-spends (seedBuilds.ts).
    const smackDownRelegationTrack = ladderTrack('relegation', smackDownDivision.divisionId);
    if (smackDownRelegationTrack && roman.currentWrestler === OVER_BUDGET_SEED_WRESTLER) {
      progressionEventRows.push({
        eventId: uuidv4(),
        playerId: roman.playerId,
        trackId: smackDownRelegationTrack.trackId,
        kind: 'relegation',
        type: 'executed',
        fromDivisionId: smackDownDivision.divisionId,
        toDivisionId: nxtDivision.divisionId,
        actorUserId: 'seed-script',
        createdAt: daysAgo(125).toISOString(),
      });
    }

    // Pilot Season standings and review. Edge was still in NXT then and his
    // promotion is applied; CM Punk's recommended relegation is left for a GM.
    const pilotDivisionOf = (player: (typeof players)[number]): string =>
      player.playerId === edge.playerId ? nxtDivision.divisionId : player.divisionId;
    const pilotStandings: SeasonStanding[] = tieredPlayers.flatMap((player) => {
      const record = ladderRecords.get(player.playerId);
      return record
        ? [{ seasonId: pilotSeason.seasonId, playerId: player.playerId, wins: record.pilot[0], losses: record.pilot[1], draws: 0, updatedAt: pilotSeason.updatedAt }]
        : [];
    });
    // Progress (0-100) on each track when the Pilot Season ended.
    const pilotSnapshot = new Map<string, { promotionPct: number; relegationPct: number; flagged: boolean }>([
      [stoneCold.playerId, { promotionPct: 0, relegationPct: 0, flagged: false }],
      [shawn.playerId, { promotionPct: 0, relegationPct: 35, flagged: false }],
      [theRock.playerId, { promotionPct: 0, relegationPct: 10, flagged: false }],
      [bret.playerId, { promotionPct: 0, relegationPct: 20, flagged: false }],
      [punk.playerId, { promotionPct: 0, relegationPct: 100, flagged: true }],
      [edge.playerId, { promotionPct: 100, relegationPct: 0, flagged: true }],
      [undertaker.playerId, { promotionPct: 75, relegationPct: 5, flagged: false }],
      [cena.playerId, { promotionPct: 50, relegationPct: 15, flagged: false }],
      [roman.playerId, { promotionPct: 25, relegationPct: 45, flagged: false }],
    ]);
    const pilotReviews: SeasonMovementReview[] = [];
    for (const division of [rawDivision, smackDownDivision, nxtDivision]) {
      const members = tieredPlayers.filter((player) => pilotDivisionOf(player) === division.divisionId);
      const memberIds = new Set(members.map((member) => member.playerId));
      const ranks = rankBySeasonRecord(pilotStandings.filter((row) => memberIds.has(row.playerId)));
      const promotionTrack = ladderTrack('promotion', division.divisionId);
      const relegationTrack = ladderTrack('relegation', division.divisionId);
      for (const member of members) {
        const snapshot = pilotSnapshot.get(member.playerId);
        if (!snapshot) continue;
        const seasonRank = ranks.get(member.playerId);
        const review: SeasonMovementReview = {
          seasonId: pilotSeason.seasonId,
          playerId: member.playerId,
          divisionId: division.divisionId,
          promotionPct: snapshot.promotionPct,
          relegationPct: snapshot.relegationPct,
          flagged: snapshot.flagged,
          recommendation: recommendMovement({
            promotionPct: snapshot.promotionPct,
            relegationPct: snapshot.relegationPct,
            seasonRank,
            hasPromotionTrack: promotionTrack !== undefined,
            hasRelegationTrack: relegationTrack !== undefined,
          }),
          createdAt: pilotSeason.updatedAt,
        };
        if (promotionTrack) review.promotionTrackId = promotionTrack.trackId;
        if (relegationTrack) review.relegationTrackId = relegationTrack.trackId;
        if (seasonRank !== undefined) review.seasonRank = seasonRank;
        if (member.playerId === edge.playerId) {
          review.decision = 'promote';
          review.decidedBy = 'seed-script';
          review.decidedAt = promotedAt;
          review.toDivisionId = rawDivision.divisionId;
        }
        pilotReviews.push(review);
      }
    }

    // ── Contracts & economy (ECO-15) ─────────────────────────────
    // Makes the economy demonstrable straight after a seed (the `economy`
    // flag is switched on in Site Config above). Pay follows the default
    // settings and the fixed DMV-10 bouts, so every balance is the same on
    // every seed:
    //   Stone Cold   → season contract: salary, match pay, win bonuses, bought an injury shield
    //   The Rock     → matches contract, a signing bonus, a pending GM interference request
    //   Edge         → tryout, two of three matches played
    //   Shawn        → matches contract, fined into debt (shop locked)
    //   Undertaker   → finished his tryout, now a free agent on the base win
    //                  bonus, with an open offer waiting
    //   Bret Hart    → free agent with an open season offer
    //   CM Punk      → released, a free agent with no money
    // Everyone else has no contract (the free agent pool) and no money.
    console.log('Creating contracts, wallets, fines and a GM interference request...');
    const economy = DEFAULT_ECONOMY_SETTINGS;
    const contractTerms = economy.contractDefaults;
    const economyActor = 'seed-script';
    const contracts: Contract[] = [];
    const ledgerDrafts: Array<Omit<LedgerEntry, 'balanceAfter' | 'sortKey'>> = [];
    const gmInterferenceRequests: GmInterferenceRequest[] = [];
    const economyPatches = new Map<string, Pick<Player, 'balance' | 'activeContractId' | 'effects'>>();

    const minutesAfter = (iso: string, minutes: number): string =>
      new Date(Date.parse(iso) + minutes * 60_000).toISOString();
    const postSeedEntry = (entry: Omit<LedgerEntry, 'balanceAfter' | 'sortKey' | 'entryId'>): LedgerEntry['entryId'] => {
      const entryId = uuidv4();
      ledgerDrafts.push({ ...entry, entryId });
      return entryId;
    };
    const seedContract = (input: Omit<Contract, 'contractId' | 'offeredBy' | 'createdAt' | 'updatedAt'>): Contract => {
      const contract: Contract = {
        contractId: uuidv4(),
        offeredBy: economyActor,
        ...input,
        createdAt: input.offeredAt,
        updatedAt: input.endedAt ?? input.startedAt ?? input.offeredAt,
      };
      contracts.push(contract);
      if (contract.status === 'active') {
        economyPatches.set(contract.playerId, { ...economyPatches.get(contract.playerId), activeContractId: contract.contractId });
      }
      return contract;
    };
    /** Match pay exactly as recordResult posts it: pay, then the win bonus. */
    const payBout = (match: Match, playerId: string, contract: Contract | null): void => {
      const paidAt = minutesAfter(match.date, 30);
      const ref = { refType: 'match', refId: match.matchId };
      if (contract && contract.perMatchPay > 0) {
        postSeedEntry({
          playerId, kind: 'perMatchPay', amount: contract.perMatchPay, createdAt: paidAt,
          idempotencyKey: matchPayKey(match.matchId, playerId), ...ref,
        });
      }
      const winBonus = contract ? contract.winBonus : economy.freeAgentWinBonus;
      if (match.winners?.includes(playerId) && winBonus > 0) {
        postSeedEntry({
          playerId, kind: 'winBonus', amount: winBonus, createdAt: minutesAfter(paidAt, 1),
          idempotencyKey: matchWinBonusKey(match.matchId, playerId), ...ref,
        });
      }
    };
    /** The player's DMV-10 bouts, oldest first. */
    const boutsOf = (playerId: string): Match[] => ladderMatches
      .filter((match) => match.participants.includes(playerId))
      .sort((a, b) => a.date.localeCompare(b.date));
    const contractStart = daysAgo(20).toISOString();
    const offerOf = (days: number): Pick<Contract, 'offeredAt' | 'offerExpiresAt'> => ({
      offeredAt: daysAgo(days).toISOString(),
      offerExpiresAt: new Date(daysAgo(days).getTime() + economy.offerExpiryDays * 86_400_000).toISOString(),
    });

    // Stone Cold: a season contract with two Sundays of salary.
    const stoneColdBouts = boutsOf(stoneCold.playerId);
    const stoneColdContract = seedContract({
      playerId: stoneCold.playerId, type: 'season', status: 'active', seasonId: season.seasonId,
      matchesPlayed: stoneColdBouts.length, ...contractTerms.season,
      ...offerOf(21), startedAt: contractStart,
    });
    for (const daysBack of [14, 7]) {
      const week = leagueWeekOf(daysAgo(daysBack));
      postSeedEntry({
        playerId: stoneCold.playerId, kind: 'salary', amount: stoneColdContract.weeklySalary,
        createdAt: minutesAfter(week.weekStart.toISOString(), 5),
        idempotencyKey: salaryKey(week.weekKey, stoneColdContract.contractId),
        refType: 'contract', refId: stoneColdContract.contractId, note: `Weekly salary, week of ${week.weekKey}`,
      });
    }
    stoneColdBouts.forEach((match) => payBout(match, stoneCold.playerId, stoneColdContract));
    const shieldBoughtAt = hoursAgo(2).toISOString();
    const shieldKey = itemPurchaseKey('injuryShield', stoneCold.playerId, 'seed');
    postSeedEntry({
      playerId: stoneCold.playerId, kind: 'purchase', amount: -economy.shop.injuryShield.price,
      createdAt: shieldBoughtAt, idempotencyKey: shieldKey, refType: 'shop', refId: 'injuryShield',
      note: 'injuryShield', actorUserId: economyActor,
    });
    economyPatches.set(stoneCold.playerId, {
      ...economyPatches.get(stoneCold.playerId),
      effects: [buildPlayerEffect('injuryShield', economy.shop, { effectId: uuidv4(), purchasedAt: shieldBoughtAt, purchaseKey: shieldKey })],
    });

    // The Rock: a matches contract, a signing bonus, and he paid for a GM favour.
    const rockBouts = boutsOf(theRock.playerId);
    const rockContract = seedContract({
      playerId: theRock.playerId, type: 'matches', status: 'active', matchesTotal: 8,
      matchesPlayed: rockBouts.length, ...contractTerms.matches, ...offerOf(21), startedAt: contractStart,
    });
    postSeedEntry({
      playerId: theRock.playerId, kind: 'gmAdjust', amount: 1000, createdAt: minutesAfter(contractStart, 10),
      idempotencyKey: `seed#signingBonus#${theRock.playerId}`, note: 'Signing bonus', actorUserId: economyActor,
    });
    rockBouts.forEach((match) => payBout(match, theRock.playerId, rockContract));
    const gmRequestId = uuidv4();
    const gmRequestedAt = hoursAgo(1).toISOString();
    const gmChargeKey = gmInterferenceChargeKey(theRock.playerId, 1);
    const gmChargeEntryId = postSeedEntry({
      playerId: theRock.playerId, kind: 'purchase', amount: -economy.shop.gmInterference.price,
      createdAt: gmRequestedAt, idempotencyKey: gmChargeKey, refType: 'gmInterference', refId: gmRequestId,
      note: 'gmInterference', actorUserId: economyActor,
    });
    gmInterferenceRequests.push({
      requestId: gmRequestId,
      playerId: theRock.playerId,
      request: 'Give me a rematch with Stone Cold in the main event of the next show, and keep his buddies out of it.',
      status: 'pending',
      price: economy.shop.gmInterference.price,
      sequence: 1,
      chargeEntryId: gmChargeEntryId,
      chargeKey: gmChargeKey,
      createdAt: gmRequestedAt,
      updatedAt: gmRequestedAt,
    });

    // Edge: a tryout with one match left.
    const edgeBouts = boutsOf(edge.playerId);
    const edgeContract = seedContract({
      playerId: edge.playerId, type: 'tryout', status: 'active', matchesTotal: contractTerms.tryout.matches,
      matchesPlayed: edgeBouts.length, perMatchPay: contractTerms.tryout.perMatchPay,
      weeklySalary: contractTerms.tryout.weeklySalary, winBonus: contractTerms.tryout.winBonus,
      ...offerOf(5), startedAt: daysAgo(4).toISOString(),
    });
    edgeBouts.forEach((match) => payBout(match, edge.playerId, edgeContract));

    // Shawn: a matches contract, then two fines push him into debt.
    const shawnBouts = boutsOf(shawn.playerId);
    const shawnContract = seedContract({
      playerId: shawn.playerId, type: 'matches', status: 'active', matchesTotal: 6,
      matchesPlayed: shawnBouts.length, ...contractTerms.matches, ...offerOf(21), startedAt: contractStart,
    });
    shawnBouts.forEach((match) => payBout(match, shawn.playerId, shawnContract));
    const pausePreset = economy.finePresets.find((preset) => preset.key === 'pause-abuse') ?? economy.finePresets[0];
    postSeedEntry({
      playerId: shawn.playerId, kind: 'fine', amount: -pausePreset.amount, createdAt: hoursAgo(18).toISOString(),
      idempotencyKey: `fine#${shawn.playerId}#seed-preset`, note: pausePreset.label, actorUserId: economyActor,
    });
    postSeedEntry({
      playerId: shawn.playerId, kind: 'fine', amount: -400, createdAt: hoursAgo(16).toISOString(),
      idempotencyKey: `fine#${shawn.playerId}#seed-custom`, note: 'Skipped a booked promo segment without telling the GM',
      actorUserId: economyActor,
    });

    // Undertaker: a finished tryout, then base win bonuses as a free agent,
    // and an offer for a real contract waiting in his inbox.
    const undertakerBouts = boutsOf(undertaker.playerId);
    const tryoutMatches = contractTerms.tryout.matches;
    const undertakerTryout = seedContract({
      playerId: undertaker.playerId, type: 'tryout', status: 'completed', matchesTotal: tryoutMatches,
      matchesPlayed: tryoutMatches, perMatchPay: contractTerms.tryout.perMatchPay,
      weeklySalary: contractTerms.tryout.weeklySalary, winBonus: contractTerms.tryout.winBonus,
      ...offerOf(6), startedAt: daysAgo(5).toISOString(),
      endedAt: minutesAfter(undertakerBouts[tryoutMatches - 1].date, 30), endReason: 'matchesCompleted',
    });
    undertakerBouts.forEach((match, index) => {
      payBout(match, undertaker.playerId, index < tryoutMatches ? undertakerTryout : null);
    });
    seedContract({
      playerId: undertaker.playerId, type: 'matches', status: 'offered', matchesTotal: 10,
      matchesPlayed: 0, ...contractTerms.matches, perMatchPay: 200, ...offerOf(1),
      note: 'Strong tryout. We want you on the main roster.',
    });

    // Bret: a free agent who won a bout on the base bonus, with a season offer.
    boutsOf(bret.playerId).forEach((match) => payBout(match, bret.playerId, null));
    seedContract({
      playerId: bret.playerId, type: 'season', status: 'offered', seasonId: season.seasonId,
      matchesPlayed: 0, ...contractTerms.season, ...offerOf(1),
    });

    // CM Punk: released from his contract, a free agent with nothing earned.
    seedContract({
      playerId: punk.playerId, type: 'matches', status: 'released', matchesTotal: 6, matchesPlayed: 0,
      ...contractTerms.matches, ...offerOf(25), startedAt: daysAgo(24).toISOString(),
      endedAt: daysAgo(10).toISOString(), endReason: 'released', note: 'Released at his own request',
    });

    // Every player's postings in time order, with the running balance.
    const ledgerEntries: LedgerEntry[] = [];
    const ledgerIdempotency: LedgerIdempotencyRecord[] = [];
    const sortedDrafts = [...ledgerDrafts].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const draft of sortedDrafts) {
      const patch = economyPatches.get(draft.playerId) ?? {};
      const balanceAfter = (patch.balance ?? 0) + draft.amount;
      economyPatches.set(draft.playerId, { ...patch, balance: balanceAfter });
      const entry: LedgerEntry = { ...draft, balanceAfter, sortKey: ledgerSortKey(draft) };
      ledgerEntries.push(entry);
      ledgerIdempotency.push({
        idempotencyKey: entry.idempotencyKey,
        playerId: entry.playerId,
        entryId: entry.entryId,
        sortKey: entry.sortKey,
        createdAt: entry.createdAt,
      });
    }
    const withEconomy = <TPlayer extends { playerId: string }>(player: TPlayer): TPlayer =>
      ({ ...player, ...economyPatches.get(player.playerId) });

    // ── Stamina & injuries (INJ-13) ──────────────────────────────
    // The `injuries` flag is switched on in Site Config above, and the default
    // tunables are stored as version 1. Fixed values, so every seed shows the
    // same condition:
    //   Undertaker   → exhausted after eight bouts in three days
    //   John Cena    → low stamina
    //   CM Punk      → hurt in his latest bout (moderate, two weeks), with the
    //                  staff condition report on that match, and still booked
    //                  in a scheduled match during the injury
    //   Roman Reigns → a storyline injury a GM put on, then extended (change log)
    //   Edge         → an old injury he recovered from (history only)
    //   Stone Cold   → fit, with the injury shield he bought (ECO-15 above)
    console.log('Creating stamina, injuries and the injury settings...');
    const injuryActor = 'seed-script';
    const injuryVersions = appendInjuryTunablesVersion([], toInjuryTunablesInput(DEFAULT_INJURY_TUNABLES), injuryActor, now);
    const injuryTunables = injuryVersions[0];
    siteConfigItems.push({
      configKey: 'injuryTunables',
      currentVersion: injuryTunables.version,
      versions: injuryVersions,
      updatedAt: now,
    });
    const injuryCategory: SimCategory = 'standard';
    const tripleH = players[3];
    const conditionPatches = new Map<string, Pick<Player, 'stamina' | 'currentInjury'>>();
    const seededStamina: Array<[string, number]> = [
      [undertaker.playerId, 6],
      [cena.playerId, 32],
      [tripleH.playerId, 48],
      [theRock.playerId, 55],
      [stoneCold.playerId, 70],
      [edge.playerId, 85],
      [punk.playerId, 18],
    ];
    for (const [playerId, stamina] of seededStamina) conditionPatches.set(playerId, { stamina });
    const injuryRows: Injury[] = [];
    const injuryMatches: Match[] = [];

    // CM Punk: injured in his latest bout, a loss to Triple H.
    const punkLatestBout = boutsOf(punk.playerId).at(-1);
    if (punkLatestBout) {
      const drainOf = (player: (typeof players)[number]): number => {
        const division = divisions.find((candidate) => candidate.divisionId === player.divisionId);
        const endurance = toPlayerBuildView(player, division).effective.stats.endurance;
        return matchDrain({ category: injuryCategory, format: 'singles', endurance }, injuryTunables);
      };
      const injuredAt = minutesAfter(punkLatestBout.date, 30);
      const weeks = 2;
      const returnsAt = returnDate(injuredAt, weeks, injuryTunables.timezone).toISOString();
      const injuryId = uuidv4();
      const punkAfter = conditionPatches.get(punk.playerId)?.stamina ?? injuryTunables.maxStamina;
      const punkDrain = drainOf(punk);
      // Triple H fought once more after this bout, so he has drained twice since.
      const tripleHDrain = drainOf(tripleH);
      const tripleHAfter = Math.min(injuryTunables.maxStamina, (conditionPatches.get(tripleH.playerId)?.stamina ?? 0) + tripleHDrain);
      const conditionReport: MatchConditionEntry[] = [
        {
          playerId: tripleH.playerId,
          staminaBefore: Math.min(injuryTunables.maxStamina, tripleHAfter + tripleHDrain),
          staminaAfter: tripleHAfter,
          drain: tripleHDrain,
          chance: injuryChance(tripleHAfter, injuryCategory, injuryTunables),
          roll: 0.6184,
        },
        {
          playerId: punk.playerId,
          staminaBefore: Math.min(injuryTunables.maxStamina, punkAfter + punkDrain),
          staminaAfter: punkAfter,
          drain: punkDrain,
          chance: injuryChance(punkAfter, injuryCategory, injuryTunables),
          roll: 0.0712,
          injuryId,
          severity: 'moderate',
          weeks,
          returnsAt,
        },
      ];
      punkLatestBout.conditionReport = conditionReport;
      punkLatestBout.tunablesVersion = injuryTunables.version;
      injuryRows.push({
        playerId: punk.playerId, startedAt: injuredAt, injuryId, source: 'match', severity: 'moderate',
        weeks, returnsAt, matchId: punkLatestBout.matchId, changes: [],
      });
      conditionPatches.set(punk.playerId, {
        stamina: punkAfter,
        currentInjury: {
          injuryId, startedAt: injuredAt, returnsAt, severity: 'moderate', weeks,
          matchId: punkLatestBout.matchId, source: 'match',
        },
      });

      // Booked before he got hurt, so the GMs see the injured-participant warning.
      const bookedAt = daysAgo(2).toISOString();
      injuryMatches.push({
        matchId: uuidv4(),
        date: daysFromNow(3).toISOString(),
        matchFormat: 'singles',
        participants: [punk.playerId, bret.playerId],
        isChampionship: false,
        seasonId: season.seasonId,
        status: 'scheduled',
        ratingsCount: 0,
        createdAt: bookedAt,
        updatedAt: bookedAt,
      });
    }

    // Roman Reigns: a storyline injury, first two weeks, then extended to three.
    {
      const startedAt = daysAgo(3).toISOString();
      const firstReturn = returnDate(startedAt, 2, injuryTunables.timezone).toISOString();
      const returnsAt = returnDate(startedAt, 3, injuryTunables.timezone).toISOString();
      const injuryId = uuidv4();
      const note = 'Taken out in the backstage attack. Out while the angle plays out.';
      injuryRows.push({
        playerId: roman.playerId, startedAt, injuryId, source: 'storyline', severity: 'major', weeks: 3, returnsAt,
        note, createdBy: injuryActor,
        changes: [{
          kind: 'extended', at: daysAgo(1).toISOString(), by: injuryActor,
          note: 'Extending to build the return for the next big show.',
          returnsAtBefore: firstReturn, returnsAtAfter: returnsAt, weeksBefore: 2, weeksAfter: 3,
        }],
      });
      conditionPatches.set(roman.playerId, {
        currentInjury: { injuryId, startedAt, returnsAt, severity: 'major', weeks: 3, source: 'storyline', note },
      });
    }

    // Edge: a minor injury from a month ago, ended by the weekly recovery.
    {
      const startedAt = daysAgo(30).toISOString();
      const returnsAt = returnDate(startedAt, 1, injuryTunables.timezone).toISOString();
      injuryRows.push({
        playerId: edge.playerId, startedAt, injuryId: uuidv4(), source: 'storyline', severity: 'minor', weeks: 1,
        returnsAt, note: 'Sold a knee injury after the ladder spot.', createdBy: injuryActor,
        endedAt: returnsAt, endedReason: 'recovered', changes: [],
      });
    }
    const withCondition = <TPlayer extends { playerId: string }>(player: TPlayer): TPlayer =>
      ({ ...player, ...conditionPatches.get(player.playerId) });

    // ── Import all data via repository layer ───────────────────
    console.log('Importing all seed data via repository layer...');
    const { importAllData } = getRepositories();
    const seedData: Required<ExportData> = {
      divisions,
      players: [...players.map((player) => withCondition(withEconomy(player))), ...prospects.map((prospect) => ({ ...prospect }))],
      seasons: [season, pilotSeason],
      seasonStandings: [...seasonStandingsItems, ...pilotStandings.map((row) => ({ ...row }))],
      championships,
      championshipHistory: championshipHistoryItems,
      matches: [
        ...matches,
        ...tagMatches,
        ...youngBoysMatches.map((match) => ({ ...match })),
        ...ladderMatches.map((match) => ({ ...match })),
        ...simulatedMatches.map((match) => ({ ...match })),
        // INJ-13
        ...injuryMatches.map((match) => ({ ...match })),
      ],
      tagTeams,
      tournaments,
      events,
      contenderRankings: contenderRankingsItems,
      contenderOverrides: contenderOverridesItems,
      rankingHistory: rankingHistoryItems,
      siteConfig: siteConfigItems,
      challenges: challengeItems,
      promos: [...promoItems, ...youngBoysPromos.map((promo) => ({ ...promo }))],
      stipulations: stipulationItems,
      matchTypes: matchTypeItems,
      seasonAwards: [],
      rivalries,
      rivalryMessages,
      rivalryNotes,
      matchRatings: [...matchRatings, ...youngBoysRatings, ...ladderRatings],
      progressionTracks: [...progressionTracks, ...ladderTracks].map((track) => ({ ...track })),
      playerProgression: playerProgressionRows.map((row) => ({ ...row })),
      // Raw table rows: events need their sort key, reviews their partition.
      progressionEvents: [
        ...progressionEventRows.map(toProgressionEventItem),
        ...pilotReviews.map(toSeasonReviewItem),
      ],
      // ECO-15: wallets, contracts and a pending GM interference request.
      ledger: ledgerEntries.map((entry) => ({ ...entry })),
      ledgerIdempotency: ledgerIdempotency.map((row) => ({ ...row })),
      gmInterference: gmInterferenceRequests.map((request) => ({ ...request })),
      contracts: contracts.map((contract) => ({ ...contract })),

      // INJ-03, INJ-13: the seeded injuries; replaces any stale injury rows.
      injuries: injuryRows.map((row) => ({ ...row })),

      // SHOP-01: no seeded inventory; clears rows left from before the re-seed.
      inventory: [],
    };

    const createdCounts = await importAllData(seedData);

    return success({
      message: 'Sample data seeded successfully!',
      createdCounts,
    });
  } catch (err) {
    const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    console.error('Error seeding data:', detail, stack);
    return serverError('Failed to seed data');
  }
};
