import type { NavBadgeState } from '../../lib/repositories';

/**
 * What `/me/nav-badges` returns (BDG-04, BDG-05, BDG-11). Every block is
 * optional: a block is left out when its feature is off, when the caller has
 * no player (staff-only accounts get no player blocks), or when the caller
 * isn't staff (no `staff` block). The frontend treats a missing block as 0.
 */
export interface NavBadgesResponse {
  /** BDG-11: newest patch notes release the user has opened; absent until the first visit baselines it. */
  patchNotesSeen?: string;
  /** BDG-04: places moved since last seen; positive = up, negative = down, 0 = no badge. */
  standings?: { movement: number };
  /** BDG-04: championships whose contender rank changed since last seen. */
  contenders?: { count: number };
  /** BDG-04: award types the player now leads that they didn't at last seen. */
  awards?: { count: number };
  /** BDG-04: shop items on sale now that weren't at last seen. */
  shop?: { count: number };
  /** BDG-04: the player's unused inventory items (same number as unusedInventoryCount on /players/me). */
  unusedInventory?: number;
  /** BDG-05: live approval queues for Admins and Moderators. No "seen" state. */
  staff?: { factions: number; tagTeams: number };
}

/** The keys `POST /me/nav-badges/seen` accepts. `patchNotes` also needs `version`. */
export const NAV_BADGE_SEEN_KEYS = ['patchNotes', 'standings', 'contenders', 'awards', 'shop'] as const;
export type NavBadgeSeenKey = (typeof NAV_BADGE_SEEN_KEYS)[number];

/** Only the patch notes part; BDG-04 builds the rest in buildNavBadges. */
export function toNavBadgesResponse(state: NavBadgeState | null): NavBadgesResponse {
  return state?.patchNotes ? { patchNotesSeen: state.patchNotes.version } : {};
}
