import { realWrestlerName } from './needsWrestler';
import { wrestlerDisplayName, type WrestlerNameSource } from './playerDisplayName';

/**
 * NICK-04: the name to bill on a match card, with the nickname. The snapshot
 * taken at booking time still wins, as in `resolveBilledName`: when it is the
 * player's current primary or alternate wrestler, that slot's nickname goes in
 * front; a snapshot of a wrestler the player no longer has is shown as stored,
 * since today's nickname belongs to someone else. With no snapshot it is the
 * player's display name, and with no player (or no name at all) the fallback.
 */
export function billedDisplayName(
  snapshot: string | null | undefined,
  player: WrestlerNameSource | null | undefined,
  fallback: string,
): string {
  const billed = realWrestlerName(snapshot)?.trim();
  if (billed) {
    if (player && realWrestlerName(player.currentWrestler)?.trim() === billed) {
      return wrestlerDisplayName(player, 'primary');
    }
    if (player && realWrestlerName(player.alternateWrestler)?.trim() === billed) {
      return wrestlerDisplayName(player, 'alternate');
    }
    return billed;
  }
  if (!player) return fallback;
  return wrestlerDisplayName(player).trim() || fallback;
}
