import { useEffect, useSyncExternalStore } from 'react';
import { useAuth } from '../contexts/AuthContext';
import type { OwnEconomyFields } from '../services/api/shop.api';
import { getNavBadgesSnapshot, setNavBadgesInventoryCount, subscribeNavBadges } from './useNavBadges';

/*
 * SHOP-06: how many bought items are waiting in the player's inventory, for
 * the nav badge. One shared value, no polling. It is set from every fresh
 * `GET /players/me`: the session profile, and the Shop and Inventory pages,
 * which re-read the profile after a purchase or a use. BDG-06: the value lives
 * in the shared nav badge store, which GET /me/nav-badges also fills; the newer
 * of the two wins.
 */

let lastProfile: unknown = null;

function getSnapshot(): number {
  return getNavBadgesSnapshot().unusedInventory ?? 0;
}

/** Store a fresh count. A missing value (an older API) leaves the count as it is. */
export function setInventoryCount(next: number | undefined): void {
  setNavBadgesInventoryCount(next);
}

/** The current count, kept in step with the signed-in player's profile. */
export function useInventoryCount(): number {
  const { profile } = useAuth();

  useEffect(() => {
    // Only a newly loaded profile counts; a remount must not bring back an older number.
    if (profile === lastProfile) return;
    lastProfile = profile;
    if (!profile) setInventoryCount(0);
    else setInventoryCount((profile as typeof profile & OwnEconomyFields).unusedInventoryCount);
  }, [profile]);

  return useSyncExternalStore(subscribeNavBadges, getSnapshot);
}
