import type { TFunction } from 'i18next';
import { isNeedsWrestler } from './needsWrestler';

/** A staff-facing player name. Some accounts have none, and a blank row can't be told apart from the next. */
export function nameOrUnnamed(name: string | null | undefined, unnamedLabel: string): string {
  return name?.trim() || unnamedLabel;
}

/**
 * Label for a player id missing from a loaded name map, whose row was deleted.
 * An empty map means the names didn't load, which says nothing about the player.
 */
export function missingPlayerLabel(names: ReadonlyMap<string, unknown>, t: TFunction): string {
  return names.size > 0 ? t('common.formerMember') : t('common.unknown');
}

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

/** A display name split into its parts, so a component can style the nickname. */
export interface WrestlerNameParts {
  /** The nickname without quotes, or undefined when there is none. */
  nickname?: string;
  name: string;
}

/**
 * NICK-02: a wrestler's name with the nickname in front, in quotes:
 * `"The Great One" The Rock`. A missing or blank nickname gives the bare name.
 */
export function formatWrestlerName(wrestler: string, nickname?: string | null): string {
  const name = wrestler.trim();
  const nick = nickname?.trim();
  if (!nick) return name;
  return name ? `"${nick}" ${name}` : `"${nick}"`;
}

/**
 * The parts of a player's display name for one slot. A player without a real
 * wrestler (the `Needs Wrestler` placeholder) is shown by their own name with
 * no nickname. An alternate that isn't set falls back to the primary.
 */
export function wrestlerNameParts(player: WrestlerNameSource, variant: WrestlerSlot = 'primary'): WrestlerNameParts {
  if (variant === 'alternate' && !isNeedsWrestler(player.alternateWrestler)) {
    return withNickname(player.alternateWrestler as string, player.alternateNickname);
  }
  if (isNeedsWrestler(player.currentWrestler)) return { name: player.name };
  return withNickname(player.currentWrestler as string, player.nickname);
}

/** NICK-02: the one rule for showing a player's wrestler name as plain text. */
export function wrestlerDisplayName(player: WrestlerNameSource, variant: WrestlerSlot = 'primary'): string {
  const { nickname, name } = wrestlerNameParts(player, variant);
  return formatWrestlerName(name, nickname);
}

/** A name source that knows which player it belongs to. */
export interface PlayerNameSource extends WrestlerNameSource {
  playerId: string;
}

/**
 * NICK-05: the public directory covers every player, deleted ones included,
 * and (NICK-06) carries their nicknames too. A page that also loads the player
 * list can pass it: each id gets the full player when there is one, and the
 * directory entry otherwise.
 */
export function nameSourcesById(
  directory: readonly PlayerNameSource[],
  players: readonly PlayerNameSource[] = [],
): Map<string, WrestlerNameSource> {
  const sources = new Map<string, WrestlerNameSource>(directory.map((entry) => [entry.playerId, entry]));
  for (const player of players) sources.set(player.playerId, player);
  return sources;
}

/** NICK-05: which wrestler a player brought to a match, from their slot's choice. */
export function matchWrestlerSlot(
  match: { slots?: readonly { playerId?: string; wrestlerChoice?: 'main' | 'alternate' }[] },
  playerId: string,
): WrestlerSlot {
  const choice = match.slots?.find((slot) => slot.playerId === playerId)?.wrestlerChoice;
  return choice === 'alternate' ? 'alternate' : 'primary';
}

function withNickname(wrestler: string, nickname: string | null | undefined): WrestlerNameParts {
  const nick = nickname?.trim();
  return nick ? { nickname: nick, name: wrestler.trim() } : { name: wrestler.trim() };
}
