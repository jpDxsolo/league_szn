import type { NavBadgeState } from '../../lib/repositories';

/** What `/me/nav-badges` returns: the stored "last seen" values the menu works badges out from. */
export interface NavBadgesResponse {
  /** BDG-11: newest patch notes release the user has opened; absent until the first visit baselines it. */
  patchNotesSeen?: string;
}

export function toNavBadgesResponse(state: NavBadgeState | null): NavBadgesResponse {
  return state?.patchNotes ? { patchNotesSeen: state.patchNotes.version } : {};
}
