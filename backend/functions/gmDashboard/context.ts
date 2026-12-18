import { getRepositories, type FeatureFlags, type Match, type Player, type Season } from '../../lib/repositories';
import { realWrestlerName } from '../../lib/needsWrestler';
import type { GmDashboardPlayer } from './types';

/**
 * What the section builders share. Each loader runs at most once per request
 * and only when a section asks for it, so a failing load fails only the
 * sections that needed it.
 */
export interface DashboardContext {
  now: Date;
  features: FeatureFlags;
  /** Every current player, hidden and deactivated included (staff view). */
  players(): Promise<Player[]>;
  playersById(): Promise<Map<string, Player>>;
  activeSeason(): Promise<Season | null>;
  completedMatches(): Promise<Match[]>;
}

function once<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    pending ??= load();
    return pending;
  };
}

export function createDashboardContext(features: FeatureFlags, now: Date): DashboardContext {
  const repos = getRepositories();
  const players = once(() => repos.roster.players.list());
  return {
    now,
    features,
    players,
    playersById: once(async () => new Map((await players()).map((player) => [player.playerId, player]))),
    activeSeason: once(() => repos.season.seasons.findActive()),
    completedMatches: once(() => repos.competition.matches.listCompleted()),
  };
}

export function toDashboardPlayer(player: Pick<Player, 'playerId' | 'name' | 'currentWrestler' | 'imageUrl'>): GmDashboardPlayer {
  return {
    playerId: player.playerId,
    name: player.name,
    currentWrestler: realWrestlerName(player.currentWrestler) ?? null,
    ...(player.imageUrl && { imageUrl: player.imageUrl }),
  };
}
