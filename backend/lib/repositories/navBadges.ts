/**
 * BDG-01: what a signed-in user last saw for each menu badge. One row per
 * user, keyed by their Cognito sub so staff accounts without a player have
 * one too. Each section is written on its own, so two tabs clearing
 * different badges never overwrite each other.
 */

export interface SeenVersion {
  /** MAJOR.MINOR.PATCH of the newest release the user has seen. */
  version: string;
  seenAt: string;
}

export interface NavBadgeState {
  userId: string;
  /** BDG-11: the newest patch notes release the user has opened. */
  patchNotes?: SeenVersion;
  updatedAt: string;
}

export type NavBadgeSections = Omit<NavBadgeState, 'userId' | 'updatedAt'>;
export type NavBadgeSectionKey = keyof NavBadgeSections;

export interface NavBadgesRepository {
  get(userId: string): Promise<NavBadgeState | null>;
  /** Write one section, leaving the others as they are. Creates the row if needed. */
  putSection<K extends NavBadgeSectionKey>(userId: string, key: K, value: NonNullable<NavBadgeSections[K]>, now: string): Promise<void>;
}

const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

export function isReleaseVersion(value: unknown): value is string {
  return typeof value === 'string' && VERSION.test(value);
}

/** Negative when a is older than b, 0 when equal, positive when newer. Both must pass isReleaseVersion. */
export function compareReleaseVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let part = 0; part < 3; part += 1) {
    const diff = (left[part] ?? 0) - (right[part] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
