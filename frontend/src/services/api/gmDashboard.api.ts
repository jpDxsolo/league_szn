import { API_BASE_URL, fetchWithAuth } from './apiClient';
import type { GmDashboardResponse } from '../../types/gmDashboard';

export const gmDashboardApi = {
  /** GET /admin/gm-dashboard (Moderator or Admin): everything a GM has to act on, in one read. */
  get: async (signal?: AbortSignal): Promise<GmDashboardResponse> => {
    return fetchWithAuth(`${API_BASE_URL}/admin/gm-dashboard`, {}, signal);
  },
};
