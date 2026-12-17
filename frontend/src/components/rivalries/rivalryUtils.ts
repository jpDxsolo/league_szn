import type { PlayerDirectoryEntry } from '../../services/api/players.api';
import type { Player } from '../../types';
import type { RivalryParticipant, RivalryStatus, WrestlerVariant } from '../../types/rivalry';
import { wrestlerDisplayName } from '../../utils/playerName';

export const RIVALRY_STATUS_KEY: Record<RivalryStatus, string> = {
  pending: 'rivalries.status.pending',
  active: 'rivalries.status.active',
  completed: 'rivalries.status.completed',
  rejected: 'rivalries.status.rejected',
  cancelled: 'rivalries.status.cancelled',
};

/**
 * Adds directory entries for players missing from the public roster, so a
 * rivalry can still name a participant who has no wrestler. Only the name is
 * known for those players.
 */
export function withDirectoryPlayers(
  players: Player[],
  directory: PlayerDirectoryEntry[],
): Player[] {
  const known = new Set(players.map((player) => player.playerId));
  const missing = directory
    .filter((entry) => !known.has(entry.playerId))
    .map((entry): Player => ({
      playerId: entry.playerId,
      name: entry.name,
      currentWrestler: entry.currentWrestler ?? '',
      wins: 0,
      losses: 0,
      draws: 0,
      createdAt: '',
      updatedAt: '',
    }));
  return [...players, ...missing];
}

/**
 * Resolve the display name of a wrestler in a rivalry, nickname included
 * (NICK-05). Honors the participant's chosen `wrestlerVariant`; falls back to
 * the player's primary wrestler if alternate is selected but missing, then to
 * the player's name, then to the playerId.
 */
export function resolveWrestlerName(
  participant: RivalryParticipant | undefined,
  player: Player | undefined,
): string {
  if (!participant) return '—';
  const variant: WrestlerVariant = participant.wrestlerVariant ?? 'primary';
  return (player && wrestlerDisplayName(player, variant)) || participant.playerId;
}

/** `PlayerName · PSN` caption for a wrestler, or an empty string if neither is set. */
export function resolvePlayerCaption(player: Player | undefined): string {
  if (!player) return '';
  return [player.name?.trim(), player.psnId?.trim()].filter(Boolean).join(' · ');
}

/**
 * Build the parenthesised player/PSN suffix for a wrestler name. Returns
 * an empty string when neither field is set so callers can append
 * unconditionally.
 */
function buildPlayerSuffix(player: Player | undefined): string {
  const caption = resolvePlayerCaption(player);
  return caption ? ` (${caption})` : '';
}

/**
 * Full-fat wrestler label matching the format used in the event detail
 * match-card: `WrestlerName (PlayerName · PSN)`. PSN is dropped when the
 * player has no psnId; the parens are dropped entirely if neither
 * playerName nor PSN are known. Used across the rivalry views so a fan
 * can tell which player is behind a given wrestler in the same glance.
 */
export function resolveWrestlerFullLabel(
  participant: RivalryParticipant | undefined,
  player: Player | undefined,
): string {
  return resolveWrestlerName(participant, player) + buildPlayerSuffix(player);
}

/**
 * Normalize a raw rivalry heat score (clamped to ±100 by the backend
 * policy module) onto a 0–100 meter scale for the heat meter:
 * -100 (deep frozen) → 0, 0 (neutral warm) → 50, +100 (scorching) → 100.
 */
export function heatScorePercent(heatScore: number): number {
  const clamped = Math.max(-100, Math.min(100, heatScore));
  return Math.round((clamped + 100) / 2);
}

/**
 * Variant of `resolveWrestlerFullLabel` for callers that only have a
 * Player (no RivalryParticipant), e.g. match-history lists where the
 * participant set is a flat playerId[] on the match itself. Always uses
 * the player's primary wrestler and its nickname — no alternate-variant
 * lookup since there is no rivalry participant context to read from.
 */
export function resolvePlayerFullLabel(
  player: Player | undefined,
  fallback: string,
): string {
  if (!player) return fallback;
  const wrestler = wrestlerDisplayName(player) || fallback;
  return wrestler + buildPlayerSuffix(player);
}
