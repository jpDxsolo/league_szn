import { FORMER_MEMBER, isNeedsWrestler } from './needsWrestler';

/**
 * NICK-02: the one rule for how a wrestler's name is shown. Mirrors
 * `frontend/src/utils/playerName.ts`, so keep the two in step.
 */

/** Which of a player's two wrestlers to name. */
export type WrestlerSlot = 'primary' | 'alternate';

/** The player fields that decide how a wrestler's name is shown. */
export interface WrestlerNameSource {
  name: string;
  currentWrestler?: string | null;
  alternateWrestler?: string | null;
  nickname?: string | null;
  alternateNickname?: string | null;
}

/**
 * A wrestler's name with the nickname in front, in quotes:
 * `"The Great One" The Rock`. A missing or blank nickname gives the bare name.
 */
export function formatWrestlerName(wrestler: string, nickname?: string | null): string {
  const name = wrestler.trim();
  const nick = nickname?.trim();
  if (!nick) return name;
  return name ? `"${nick}" ${name}` : `"${nick}"`;
}

/**
 * A player's display name for one slot. A player without a real wrestler (the
 * `Needs Wrestler` placeholder) is shown by their own name with no nickname.
 * An alternate that isn't set falls back to the primary.
 */
export function wrestlerDisplayName(player: WrestlerNameSource, variant: WrestlerSlot = 'primary'): string {
  if (variant === 'alternate' && !isNeedsWrestler(player.alternateWrestler)) {
    return formatWrestlerName(player.alternateWrestler as string, player.alternateNickname);
  }
  if (isNeedsWrestler(player.currentWrestler)) return player.name;
  return formatWrestlerName(player.currentWrestler as string, player.nickname);
}

/**
 * The name for a player on a result or champion line. A player whose row is
 * gone reads as a former member. Moved here from `getDashboard.ts`.
 */
export function resultDisplayName(player: WrestlerNameSource | undefined, variant: WrestlerSlot = 'primary'): string {
  if (!player) return FORMER_MEMBER;
  return wrestlerDisplayName(player, variant);
}
