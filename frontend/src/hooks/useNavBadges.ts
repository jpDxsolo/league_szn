import { useEffect, useSyncExternalStore } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { navBadgesApi, type NavBadges, type NavBadgeSeenKey } from '../services/api/navBadges.api';

/*
 * BDG-06: one shared store for every menu badge. One GET /me/nav-badges after
 * sign-in, again on window focus once the last load is over 5 minutes old, and
 * no polling. Clearing a badge stores the server's reply. The patch notes badge
 * reads `patchNotesSeen` from here, and the Shop / Inventory pages write the
 * unused-items count here (see useInventoryCount).
 */

/** A tab left open re-reads the badges on focus once the last load is this old. */
export const NAV_BADGES_STALE_MS = 5 * 60_000;

const EMPTY: NavBadges = {};

let badges: NavBadges = EMPTY;
/** `user:<email>` when signed in, null when signed out, undefined until auth has loaded. */
let session: string | null | undefined;
let loadedAt = 0;
let attemptedAt = 0;
let request: Promise<NavBadges | null> | null = null;
let generation = 0;
/** Bumped by every local write, so a GET that started earlier doesn't undo it. */
let seenWrites = 0;
let inventoryWrites = 0;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

export function subscribeNavBadges(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getNavBadgesSnapshot(): NavBadges {
  return badges;
}

/** Store a server reply. Its unused-items count wins unless a newer one was written locally meanwhile. */
function applyResponse(response: NavBadges, keepInventory: boolean): void {
  const unusedInventory = keepInventory || typeof response.unusedInventory !== 'number' ? badges.unusedInventory : response.unusedInventory;
  badges = { ...response, unusedInventory };
  if (unusedInventory === undefined) delete badges.unusedInventory;
  emit();
}

/**
 * Switch the store to whoever is signed in (`user:<email>`), or clear it on
 * sign-out (null). Starts a load for a new signed-in user. Safe to call often.
 */
export function syncNavBadgesSession(id: string | null): void {
  if (id === session) return;
  const previous = session;
  session = id;
  generation += 1;
  request = null;
  loadedAt = 0;
  attemptedAt = 0;
  // A profile count read just before auth settled belongs to this user; anything else is stale.
  const keepInventory = id !== null && (previous === undefined || previous === null);
  badges = keepInventory && badges.unusedInventory !== undefined ? { unusedInventory: badges.unusedInventory } : EMPTY;
  emit();
  if (id !== null) void loadNavBadges();
}

/**
 * The signed-in user's badges: the stored ones if already loaded (unless
 * `force`), else one shared GET. Null when signed out or the GET failed.
 */
export async function loadNavBadges(force = false): Promise<NavBadges | null> {
  if (!session) return null;
  if (!force && loadedAt > 0) return badges;
  if (request) return request;
  const run = generation;
  const seenAtStart = seenWrites;
  const inventoryAtStart = inventoryWrites;
  attemptedAt = Date.now();
  const pending = (async (): Promise<NavBadges | null> => {
    try {
      const response = await navBadgesApi.get();
      if (run !== generation) return null;
      loadedAt = Date.now();
      // A badge cleared while this was in flight: its own reply is newer, keep that.
      if (seenWrites === seenAtStart) applyResponse(response, inventoryWrites !== inventoryAtStart);
      return badges;
    } catch {
      return null;
    } finally {
      if (run === generation) request = null;
    }
  })();
  request = pending;
  return pending;
}

/** Re-read the badges now (e.g. after a staff approval changes a queue). */
export async function refreshNavBadges(): Promise<void> {
  await loadNavBadges(true);
}

/** The player opened the page behind `key`: hide its badge now and store the server's reply. */
export async function markNavBadgeSeen(key: NavBadgeSeenKey): Promise<void> {
  if (!session) return;
  const run = generation;
  seenWrites += 1;
  const write = seenWrites;
  const inventoryAtStart = inventoryWrites;
  badges = { ...badges, [key]: key === 'standings' ? { movement: 0 } : { count: 0 } };
  emit();
  try {
    const response = await navBadgesApi.markSeen(key);
    if (run !== generation || write !== seenWrites) return;
    applyResponse(response, inventoryWrites !== inventoryAtStart);
  } catch {
    // Stays hidden here; the next load shows the server's view.
  }
}

/** Store a fresh unused-items count (from the profile or the Shop / Inventory pages). Missing leaves it as it is. */
export function setNavBadgesInventoryCount(next: number | undefined): void {
  if (typeof next !== 'number') return;
  inventoryWrites += 1;
  const value = Math.max(0, next);
  if (value === badges.unusedInventory) return;
  badges = { ...badges, unusedInventory: value };
  emit();
}

/** Every menu badge for the signed-in user, kept in step with who is signed in. */
export function useNavBadges(): NavBadges {
  const { isAuthenticated, isLoading, email } = useAuth();

  useEffect(() => {
    if (isLoading) return;
    syncNavBadgesSession(isAuthenticated ? `user:${email ?? ''}` : null);
  }, [isAuthenticated, isLoading, email]);

  useEffect(() => {
    const onFocus = () => {
      if (session && attemptedAt > 0 && Date.now() - attemptedAt > NAV_BADGES_STALE_MS) void loadNavBadges(true);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  return useSyncExternalStore(subscribeNavBadges, getNavBadgesSnapshot);
}

export function resetNavBadgesForTesting(): void {
  badges = EMPTY;
  session = undefined;
  loadedAt = 0;
  attemptedAt = 0;
  request = null;
  generation += 1;
  seenWrites = 0;
  inventoryWrites = 0;
  emit();
}
