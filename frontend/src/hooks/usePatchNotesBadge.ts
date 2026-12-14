import { useEffect, useSyncExternalStore } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { navBadgesApi } from '../services/api/navBadges.api';
import { getNavBadgesSnapshot, loadNavBadges, subscribeNavBadges, syncNavBadgesSession } from './useNavBadges';
import { PATCH_NOTES_ROOT } from '../components/patchNotes/patchNotesData';
import { compareVersions, isValidVersion } from '../components/patchNotes/versions';

/*
 * BDG-11: how many patch notes releases the reader hasn't opened, for the
 * Patch Notes menu badge. One shared value, no polling.
 *
 * The release list comes from /patch-notes/index.json, so publishing a release
 * needs no backend change. What the reader last saw is stored per user on the
 * server (so it clears on every device), or in localStorage for guests. A
 * first visit counts only the latest release as unread (badge of 1), so new
 * readers hear about the current release but not every older one. BDG-06: a
 * signed-in reader's
 * `patchNotesSeen` comes from the shared nav badge store's single GET.
 */

export const PATCH_NOTES_SEEN_STORAGE_KEY = 'slw.patchNotesSeen';
/** A tab left open re-reads the release list on focus once it is this old. */
export const RELEASES_STALE_MS = 30 * 60_000;

let releases: string[] | null = null;
let releasesLoadedAt = 0;
let releasesRequest: Promise<string[] | null> | null = null;
let seen: string | null = null;
let identity: string | null = null;
/** A mark made before we know who is reading (auth still loading); applied when that is known. */
let pendingSeen: string | null = null;
let generation = 0;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getCount(): number {
  if (!releases || !seen) return 0;
  const lastSeen = seen;
  return releases.filter((version) => compareVersions(version, lastSeen) > 0).length;
}

function newest(versions: string[]): string | null {
  return versions.reduce<string | null>((best, version) => (best === null || compareVersions(version, best) > 0 ? version : best), null);
}

/** Where a first visit starts: just before the latest release, so only that one counts as unread. */
export const BEFORE_FIRST_RELEASE = '0.0.0';

function firstVisitBaseline(versions: string[] | null): string | null {
  if (!versions) return null;
  const latest = newest(versions);
  if (latest === null) return null;
  return newest(versions.filter((version) => compareVersions(version, latest) < 0)) ?? BEFORE_FIRST_RELEASE;
}

function laterOf(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return compareVersions(a, b) >= 0 ? a : b;
}

function readStoredSeen(): string | null {
  try {
    const stored = localStorage.getItem(PATCH_NOTES_SEEN_STORAGE_KEY);
    return stored !== null && isValidVersion(stored) ? stored : null;
  } catch {
    return null;
  }
}

function writeStoredSeen(version: string): void {
  try {
    localStorage.setItem(PATCH_NOTES_SEEN_STORAGE_KEY, version);
  } catch {
    // Private mode or a full quota: the badge just won't persist for this guest.
  }
}

async function fetchReleases(): Promise<string[] | null> {
  try {
    const response = await fetch(`${PATCH_NOTES_ROOT}/index.json`, { cache: 'no-cache' });
    if (!response.ok) return null;
    const data: unknown = await response.json();
    const list = (data as { releases?: unknown }).releases;
    if (!Array.isArray(list)) return null;
    return list
      .map((release) => (release as { version?: unknown }).version)
      .filter((version): version is string => typeof version === 'string' && isValidVersion(version));
  } catch {
    return null;
  }
}

/** Loads (or re-loads) the release list once at a time. */
async function loadReleases(force = false): Promise<string[] | null> {
  if (releases && !force) return releases;
  if (!releasesRequest) {
    releasesRequest = (async () => {
      const list = await fetchReleases();
      releasesRequest = null;
      if (list) {
        releases = list;
        releasesLoadedAt = Date.now();
        emit();
      }
      return releases;
    })();
  }
  return releasesRequest;
}

function validSeen(version: string | undefined): string | null {
  return version && isValidVersion(version) ? version : null;
}

/** A later load of the shared badges (focus, another device) can move the mark forward, never back. */
subscribeNavBadges(() => {
  if (identity === null || identity === 'guest' || seen === null) return;
  const next = laterOf(seen, validSeen(getNavBadgesSnapshot().patchNotesSeen));
  if (next === seen) return;
  seen = next;
  emit();
});

/** Saves the seen release for a signed-in user. A failed save only means the badge may show again on another device. */
async function saveSeen(version: string): Promise<void> {
  try {
    await navBadgesApi.markPatchNotesSeen(version);
  } catch {
    // Ignored on purpose; see above.
  }
}

async function loadSeen(id: string, signedIn: boolean): Promise<void> {
  const run = ++generation;
  identity = id;
  seen = pendingSeen;
  pendingSeen = null;
  emit();

  const versions = await loadReleases();
  if (run !== generation) return;
  const baseline = firstVisitBaseline(versions);

  if (!signedIn) {
    // laterOf keeps a mark made while this was loading.
    const stored = laterOf(readStoredSeen(), seen);
    seen = stored ?? baseline;
    if (seen !== null && stored === null) writeStoredSeen(seen);
    emit();
    return;
  }

  syncNavBadgesSession(id);
  const badges = await loadNavBadges();
  if (run !== generation) return;
  // Unknown: show no badge rather than a wrong one, and don't overwrite what the server has.
  if (!badges) return;
  const fromServer = validSeen(badges.patchNotesSeen);
  // laterOf keeps a mark made while this was loading; a first visit leaves the latest release unread.
  const next = laterOf(fromServer, seen) ?? baseline;
  seen = next;
  emit();
  if (next !== null && next !== fromServer) void saveSeen(next);
}

/** The reader has opened Patch Notes up to `version`. Never moves back to an older release. */
export function markPatchNotesSeen(version: string): void {
  if (!isValidVersion(version)) return;
  if (identity === null) {
    pendingSeen = laterOf(pendingSeen, version);
    return;
  }
  if (seen !== null && compareVersions(version, seen) <= 0) return;
  seen = version;
  emit();
  if (identity === 'guest') writeStoredSeen(version);
  else void saveSeen(version);
}

/** The number of unread releases, kept in step with who is signed in. */
export function usePatchNotesBadgeCount(): number {
  const { isAuthenticated, isLoading, email } = useAuth();

  useEffect(() => {
    if (isLoading) return;
    const id = isAuthenticated ? `user:${email ?? ''}` : 'guest';
    if (id !== identity) void loadSeen(id, isAuthenticated);
  }, [isAuthenticated, isLoading, email]);

  useEffect(() => {
    const onFocus = () => {
      if (releasesLoadedAt > 0 && Date.now() - releasesLoadedAt > RELEASES_STALE_MS) void loadReleases(true);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  return useSyncExternalStore(subscribe, getCount);
}

export function resetPatchNotesBadgeForTesting(): void {
  releases = null;
  releasesLoadedAt = 0;
  releasesRequest = null;
  seen = null;
  identity = null;
  pendingSeen = null;
  generation += 1;
  emit();
}
