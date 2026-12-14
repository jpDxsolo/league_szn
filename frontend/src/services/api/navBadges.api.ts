import { API_BASE_URL, fetchWithAuth } from './apiClient';

/**
 * BDG-04 / BDG-05 / BDG-11: the signed-in user's menu badges. Mirrors
 * backend/functions/navBadges/navBadgesView.ts. A missing block means 0.
 */
export interface NavBadges {
  /** Newest patch notes release the user has opened. Absent until the first visit stores one. */
  patchNotesSeen?: string;
  /** Places moved since last seen; positive = up, negative = down. */
  standings?: { movement: number };
  contenders?: { count: number };
  awards?: { count: number };
  shop?: { count: number };
  unusedInventory?: number;
  /** Admins and Moderators only: live approval queues. */
  staff?: { factions: number; tagTeams: number };
}

/** Badges a player clears by opening the page. */
export type NavBadgeSeenKey = 'standings' | 'contenders' | 'awards' | 'shop';

export const navBadgesApi = {
  get: async (signal?: AbortSignal): Promise<NavBadges> => {
    return fetchWithAuth(`${API_BASE_URL}/me/nav-badges`, {}, signal);
  },

  markSeen: async (key: NavBadgeSeenKey): Promise<NavBadges> => {
    return fetchWithAuth(`${API_BASE_URL}/me/nav-badges/seen`, {
      method: 'POST',
      body: JSON.stringify({ key }),
    });
  },

  markPatchNotesSeen: async (version: string): Promise<NavBadges> => {
    return fetchWithAuth(`${API_BASE_URL}/me/nav-badges/seen`, {
      method: 'POST',
      body: JSON.stringify({ key: 'patchNotes', version }),
    });
  },
};
