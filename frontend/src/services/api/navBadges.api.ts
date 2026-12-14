import { API_BASE_URL, fetchWithAuth } from './apiClient';

/** BDG-04 / BDG-11: what the signed-in user last saw for each menu badge. */
export interface NavBadges {
  /** Newest patch notes release the user has opened. Absent until the first visit stores one. */
  patchNotesSeen?: string;
}

export const navBadgesApi = {
  get: async (signal?: AbortSignal): Promise<NavBadges> => {
    return fetchWithAuth(`${API_BASE_URL}/me/nav-badges`, {}, signal);
  },

  markPatchNotesSeen: async (version: string): Promise<NavBadges> => {
    return fetchWithAuth(`${API_BASE_URL}/me/nav-badges/seen`, {
      method: 'POST',
      body: JSON.stringify({ key: 'patchNotes', version }),
    });
  },
};
