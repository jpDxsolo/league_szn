import type { EventCheckIn, EventCheckInStatus, Player } from '../../lib/repositories/types';
import { isNeedsWrestler } from '../../lib/needsWrestler';
import { isDeactivated } from '../../lib/discipline';

export type RosterBucket = EventCheckInStatus | 'noResponse';

type RosterPlayer = Pick<Player, 'playerId' | 'currentWrestler' | 'deactivatedAt'>;

/**
 * The booking roster for one event, by check-in answer. Shared by
 * `GET /events/{eventId}/check-ins` and the GM Dashboard (GMD-02) so their
 * `noResponse` agree.
 *
 * Deactivated players are left out (the row is kept, so they return on
 * reactivation). Players without a wrestler are left out unless they answered:
 * a hidden player's real check-in still counts.
 */
export function checkInRoster<P extends RosterPlayer>(
  players: readonly P[],
  checkIns: readonly Pick<EventCheckIn, 'playerId' | 'status'>[],
): Record<RosterBucket, P[]> {
  const statusByPlayerId = new Map<string, EventCheckInStatus>();
  for (const item of checkIns) {
    if (item.playerId && item.status) statusByPlayerId.set(item.playerId, item.status);
  }

  const roster: Record<RosterBucket, P[]> = { available: [], tentative: [], unavailable: [], noResponse: [] };
  for (const player of players) {
    if (!player.playerId) continue;
    if (isDeactivated(player)) continue;
    const status = statusByPlayerId.get(player.playerId);
    if (!status && isNeedsWrestler(player.currentWrestler)) continue;
    roster[status ?? 'noResponse'].push(player);
  }
  return roster;
}
