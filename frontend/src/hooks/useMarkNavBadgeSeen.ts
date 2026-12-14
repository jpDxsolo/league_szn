import { useEffect, useRef } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { badgeValue } from '../config/navConfig';
import type { NavBadgeSeenKey } from '../services/api/navBadges.api';
import { markNavBadgeSeen, useNavBadges } from './useNavBadges';

/**
 * BDG-07: the player is looking at the page behind `key`, so clear its menu
 * badge. Waits for the store to show a non-zero badge (it may load after the
 * page mounts), then marks it seen once per visit. Guests do nothing.
 */
export function useMarkNavBadgeSeen(key: NavBadgeSeenKey): void {
  const { isAuthenticated } = useAuth();
  const badges = useNavBadges();
  const value = badgeValue(key, badges);
  const marked = useRef(false);

  useEffect(() => {
    if (!isAuthenticated || marked.current || value === 0) return;
    marked.current = true;
    void markNavBadgeSeen(key);
  }, [isAuthenticated, key, value]);
}
