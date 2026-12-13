import type { Match } from './repositories/types';

/** Latest completed-match date per player, for the players in `playerIds`. */
export function lastMatchDates(matches: readonly Match[], playerIds: ReadonlySet<string>): Map<string, string> {
  const latest = new Map<string, string>();
  for (const match of matches) {
    if (!match.date) continue;
    for (const playerId of match.participants ?? []) {
      if (!playerIds.has(playerId)) continue;
      const current = latest.get(playerId);
      if (current === undefined || match.date > current) latest.set(playerId, match.date);
    }
  }
  return latest;
}
