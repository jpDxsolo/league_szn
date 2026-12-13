import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { useSiteConfig } from '../contexts/SiteConfigContext';
import { notificationsApi } from '../services/api/notifications.api';
import { waitForPageRequests } from '../utils/deferShellRequest';
import type { AppNotification } from '../types';
import { MY_CONTRACT_PATH, MY_WALLET_PATH } from './economy/wallet';
import './NotificationBell.css';
import { usePollWhileVisible } from '../hooks/usePollWhileVisible';

const POLL_INTERVAL_MS = 60_000;
const NOTIFICATIONS_LIMIT = 20;

function formatRelativeTime(dateStr: string, t: (key: string, opts?: Record<string, unknown>) => string): string {
  const now = Date.now();
  const then = new Date(dateStr).getTime();
  const diffMs = now - then;

  if (diffMs < 0) return t('notifications.justNow');

  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return t('notifications.justNow');
  if (minutes < 60) return t('notifications.minutesAgo', { count: minutes });

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('notifications.hoursAgo', { count: hours });

  const days = Math.floor(hours / 24);
  return t('notifications.daysAgo', { count: days });
}

function sourceTypeLabel(sourceType: AppNotification['sourceType']): string {
  switch (sourceType) {
    case 'promo': return 'notifications.typePromo';
    case 'challenge': return 'notifications.typeChallenge';
    case 'rivalry': return 'notifications.typeRivalry';
    case 'match': return 'notifications.typeMatch';
    case 'storyline_request': return 'notifications.typeStoryline';
    case 'announcement': return 'notifications.typeAnnouncement';
    case 'stable': return 'notifications.typeStable';
    case 'tag_team': return 'notifications.typeTagTeam';
    case 'transfer': return 'notifications.typeTransfer';
    case 'discipline': return 'notifications.typeDiscipline';
    case 'progression': return 'notifications.typeProgression';
    case 'contract': return 'notifications.typeContract';
    case 'economy': return 'notifications.typeEconomy';
    case 'injury': return 'notifications.typeInjury'; // INJ-12
    default: return 'notifications.typeAnnouncement';
  }
}

// ECO-14: GM interference notifications route by type, ahead of the source-type switches.
function gmInterferenceRoute(notification: AppNotification): { path: string; labelKey: string } | null {
  if (notification.type === 'gm_interference_requested') {
    return { path: '/admin/gm-interference', labelKey: 'notifications.typeGmInterference' };
  }
  if (notification.type === 'gm_interference_resolved') {
    return { path: '/shop', labelKey: 'notifications.typeGmInterference' };
  }
  return null;
}

// SHOP-04: staff notices about shop purchases and used items open the Finances page (home while the economy is off).
// TODO(FINP-02): open the player's inventory drawer on the Finances page.
const SHOP_NOTIFICATION_ICONS: Partial<Record<AppNotification['type'], string>> = {
  shop_purchase: '🛒',
  shop_item_applied: '🎒',
};

function shopRoute(notification: AppNotification, economyEnabled: boolean): { path: string; labelKey: string } | null {
  if (notification.type === 'shop_purchase') {
    return { path: economyEnabled ? '/admin/finances' : '/', labelKey: 'notifications.typeShopPurchase' };
  }
  if (notification.type === 'shop_item_applied') {
    return { path: economyEnabled ? '/admin/finances' : '/', labelKey: 'notifications.typeShopItemApplied' };
  }
  return null;
}

// INJ-11: the staff injury notice opens the Injury Report (home while injuries are off).
function injuryStaffRoute(notification: AppNotification, injuriesEnabled: boolean): { path: string; labelKey: string } | null {
  if (notification.type !== 'injury_staff_notice') return null;
  return { path: injuriesEnabled ? '/admin/injury-report' : '/', labelKey: 'notifications.typeInjury' };
}

// INJ-12: injury and stamina notifications open the player's own profile, where the meter and history are.
const INJURY_NOTIFICATION_TYPES: ReadonlySet<AppNotification['type']> = new Set<AppNotification['type']>([
  'injury_sustained', 'injury_recovered', 'injury_healed', 'injury_updated', 'injury_added', 'stamina_adjusted',
]);

function injuryRoute(notification: AppNotification): { path: string; labelKey: string } | null {
  if (!INJURY_NOTIFICATION_TYPES.has(notification.type) && notification.sourceType !== 'injury') return null;
  return { path: '/profile', labelKey: 'notifications.typeInjury' };
}

/** ECO-13: where a contract or money notification goes, or null when it isn't one. Home while the economy is off. */
function economyNavigationPath(notification: AppNotification, economyEnabled: boolean): string | null {
  let path: string;
  switch (notification.type) {
    case 'contract_offer':
    case 'contract_offer_expired':
    case 'contract_released':
    case 'contract_completed':
      path = MY_CONTRACT_PATH;
      break;
    // Sent to GMs when a player answers an offer.
    case 'contract_offer_accepted':
    case 'contract_offer_declined':
      path = '/admin/contracts';
      break;
    // Fines can carry a match as their source; they still belong on the wallet.
    case 'no_show_marked':
    case 'fine_issued':
    case 'fine_rescinded':
    case 'balance_negative':
    case 'bonus_issued':
    case 'bonus_rescinded':
      path = MY_WALLET_PATH;
      break;
    default:
      if (notification.sourceType === 'contract') path = MY_CONTRACT_PATH;
      else if (notification.sourceType === 'economy') path = MY_WALLET_PATH;
      else return null;
  }
  return economyEnabled ? path : '/';
}

function getNavigationPath(
  notification: AppNotification,
  playerId: string | null,
  transfersEnabled: boolean,
  economyEnabled: boolean,
): string {
  const economyPath = economyNavigationPath(notification, economyEnabled);
  if (economyPath) return economyPath;
  switch (notification.sourceType) {
    case 'promo':
      return notification.sourceId ? `/promos/${notification.sourceId}` : '/promos';
    case 'challenge':
      return notification.sourceId ? `/challenges/${notification.sourceId}` : '/challenges';
    case 'rivalry':
      return notification.sourceId ? `/rivalries/${notification.sourceId}` : '/rivalries';
    case 'match': {
      const params = new URLSearchParams({ status: 'scheduled' });
      if (playerId) params.set('playerId', playerId);
      return `/matches?${params.toString()}`;
    }
    case 'stable': return '/my-faction';
    case 'tag_team': return '/my-tag-team';
    case 'announcement': return '/';
    case 'transfer': return transfersEnabled ? '/profile' : '/';
    case 'storyline_request': return '/profile';
    case 'discipline': return '/profile';
    case 'progression':
      // Considerations and milestones carry the playerId as sourceId; an executed move carries the eventId.
      return notification.type !== 'progression_executed' && notification.sourceId
        ? `/player/${notification.sourceId}`
        : '/profile';
    // BLD-04: the build is edited from the player's own profile.
    case 'build': return '/profile';
    default: return '/';
  }
}

export default function NotificationBell() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isAuthenticated, playerId } = useAuth();
  const { features } = useSiteConfig();

  const [unreadCount, setUnreadCount] = useState(0);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const bellRef = useRef<HTMLDivElement>(null);

  const shouldShow = isAuthenticated && features.notifications;

  const fetchUnreadCount = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await notificationsApi.getUnreadCount(signal);
      setUnreadCount(result.count);
    } catch {
      // Silently ignore fetch errors (e.g., aborted, network)
    }
  }, []);

  const fetchNotifications = useCallback(async (signal?: AbortSignal) => {
    setIsLoading(true);
    try {
      const result = await notificationsApi.getAll(NOTIFICATIONS_LIMIT, undefined, signal);
      setNotifications(result.notifications);
    } catch {
      // Silently ignore
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Poll unread count
  useEffect(() => {
    if (!shouldShow) return;

    const controller = new AbortController();
    const fetchFirstCount = async () => {
      await waitForPageRequests(controller.signal);
      if (!controller.signal.aborted) await fetchUnreadCount(controller.signal);
    };
    void fetchFirstCount();

    return () => {
      controller.abort();
    };
  }, [shouldShow, fetchUnreadCount]);

  usePollWhileVisible(() => {
    void fetchUnreadCount();
  }, POLL_INTERVAL_MS, shouldShow);

  // Fetch notifications when dropdown opens
  useEffect(() => {
    if (!isOpen) return;

    const controller = new AbortController();
    fetchNotifications(controller.signal);

    return () => {
      controller.abort();
    };
  }, [isOpen, fetchNotifications]);

  // Close dropdown on outside click
  useEffect(() => {
    if (!isOpen) return;

    const handleMouseDown = (e: MouseEvent) => {
      if (bellRef.current && !bellRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    return () => document.removeEventListener('mousedown', handleMouseDown);
  }, [isOpen]);

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  const handleToggle = useCallback(() => {
    setIsOpen(prev => !prev);
  }, []);

  const handleNotificationClick = useCallback(async (notification: AppNotification) => {
    if (!notification.isRead) {
      try {
        await notificationsApi.markRead(notification.notificationId);
        setNotifications(prev =>
          prev.map(n => n.notificationId === notification.notificationId ? { ...n, isRead: true } : n)
        );
        setUnreadCount(prev => Math.max(0, prev - 1));
      } catch {
        // Silently ignore
      }
    }

    setIsOpen(false);
    // BLD-15: an over-budget build opens the build editor straight away.
    if (notification.type === 'build_over_budget') {
      navigate('/profile', { state: { editBuild: true } });
      return;
    }
    navigate(gmInterferenceRoute(notification)?.path
      ?? shopRoute(notification, Boolean(features.economy))?.path
      ?? injuryStaffRoute(notification, features.injuries)?.path
      ?? injuryRoute(notification)?.path
      ?? getNavigationPath(notification, playerId, features.transfers, Boolean(features.economy)));
  }, [navigate, playerId, features.transfers, features.economy, features.injuries]);

  const handleDeleteNotification = useCallback(async (e: React.MouseEvent, notification: AppNotification) => {
    e.stopPropagation();
    try {
      await notificationsApi.delete(notification.notificationId);
      setNotifications(prev => prev.filter(n => n.notificationId !== notification.notificationId));
      if (!notification.isRead) {
        setUnreadCount(prev => Math.max(0, prev - 1));
      }
    } catch {
      // Silently ignore
    }
  }, []);

  if (!shouldShow) return null;

  return (
    <div className="notification-bell" ref={bellRef}>
      <button
        type="button"
        className="notification-bell-btn"
        onClick={handleToggle}
        aria-label={t('notifications.bell')}
        aria-expanded={isOpen}
      >
        <svg
          className="notification-bell-icon"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {unreadCount > 0 && (
          <span className="notification-bell-badge">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div className="notification-dropdown">
          <div className="notification-dropdown-header">
            <span className="notification-dropdown-title">{t('notifications.title')}</span>
          </div>

          <div className="notification-dropdown-list">
            {isLoading && notifications.length === 0 && (
              <div className="notification-empty">{t('common.loading')}</div>
            )}
            {!isLoading && notifications.length === 0 && (
              <div className="notification-empty">{t('notifications.empty')}</div>
            )}
            {notifications.map(notification => (
              <div
                key={notification.notificationId}
                className={`notification-item ${notification.isRead ? 'read' : 'unread'}`}
              >
                <button
                  type="button"
                  className="notification-item-content"
                  onClick={() => handleNotificationClick(notification)}
                >
                  <span className="notification-item-badge-label">
                    {SHOP_NOTIFICATION_ICONS[notification.type] && (
                      <span className="notification-item-icon" aria-hidden="true">
                        {SHOP_NOTIFICATION_ICONS[notification.type]}{' '}
                      </span>
                    )}
                    {t(gmInterferenceRoute(notification)?.labelKey
                      ?? shopRoute(notification, Boolean(features.economy))?.labelKey
                      ?? injuryStaffRoute(notification, features.injuries)?.labelKey
                      ?? injuryRoute(notification)?.labelKey
                      ?? sourceTypeLabel(notification.sourceType))}
                  </span>
                  <span className="notification-item-message">{notification.message}</span>
                  <span className="notification-item-time">
                    {formatRelativeTime(notification.createdAt, t)}
                  </span>
                </button>
                <button
                  type="button"
                  className="notification-delete-btn"
                  onClick={(e) => handleDeleteNotification(e, notification)}
                  aria-label={t('notifications.delete')}
                  title={t('notifications.delete')}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="3 6 5 6 21 6" />
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                    <line x1="10" y1="11" x2="10" y2="17" />
                    <line x1="14" y1="11" x2="14" y2="17" />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
