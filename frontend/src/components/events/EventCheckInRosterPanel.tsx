import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { eventsApi } from '../../services/api/events.api';
import { divisionsApi } from '../../services/api/divisions.api';
import type { Division } from '../../types';
import Avatar from '../ui/Avatar';
import Button from '../ui/Button';
import Skeleton from '../ui/Skeleton';
import WrestlerName from '../ui/WrestlerName';
import { isNeedsWrestler } from '../../utils/needsWrestler';
import { wrestlerDisplayName } from '../../utils/playerName';
import type {
  EventCheckInRoster,
  EventCheckInPlayerSummary,
} from '../../types/event';
import './EventCheckInRosterPanel.css';

interface EventCheckInRosterPanelProps {
  eventId: string;
  bookedPlayerIds?: ReadonlySet<string>;
}

// Unavailable players are not bookable, so they get a count in the header
// instead of their own column.
type BucketKey = 'available' | 'tentative' | 'noResponse';

const BUCKET_ORDER: BucketKey[] = ['available', 'tentative', 'noResponse'];

const UNASSIGNED_KEY = '__unassigned__';

interface AvailableDivisionGroup {
  id: string;
  name: string;
  players: EventCheckInPlayerSummary[];
}

function PlayerChip({
  player,
  isBooked = false,
  bookedLabel,
}: {
  player: EventCheckInPlayerSummary;
  isBooked?: boolean;
  bookedLabel?: string;
}) {
  return (
    <li
      className={`checkin-roster-chip${isBooked ? ' checkin-roster-chip--booked' : ''}`}
    >
      <Avatar src={player.imageUrl} name={player.name} size="sm" />
      <div className="checkin-roster-chip-text">
        <span className="checkin-roster-chip-name">{player.name}</span>
        {/* A player with no wrestler is named by the line above already. */}
        {!isNeedsWrestler(player.currentWrestler) && (
          <WrestlerName className="checkin-roster-chip-wrestler" player={player} />
        )}
      </div>
      {isBooked && (
        <span
          className="checkin-roster-chip-booked"
          title={bookedLabel}
          aria-label={bookedLabel}
        >
          {bookedLabel}
        </span>
      )}
    </li>
  );
}

export default function EventCheckInRosterPanel({
  eventId,
  bookedPlayerIds,
}: EventCheckInRosterPanelProps) {
  const { t } = useTranslation();
  const [roster, setRoster] = useState<EventCheckInRoster | null>(null);
  const [divisions, setDivisions] = useState<Division[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    let cancelled = false;
    divisionsApi
      .getAll()
      .then((data) => {
        if (!cancelled) setDivisions(data);
      })
      .catch(() => {
        // Silently fall back to a flat list if divisions can't be loaded
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const availableGroups = useMemo<AvailableDivisionGroup[] | null>(() => {
    if (!roster) return null;
    if (divisions.length === 0) return null;
    const divisionNames = new Map(divisions.map((d) => [d.divisionId, d.name]));
    const buckets = new Map<string, EventCheckInPlayerSummary[]>();
    for (const player of roster.available) {
      const key =
        player.divisionId && divisionNames.has(player.divisionId)
          ? player.divisionId
          : UNASSIGNED_KEY;
      const list = buckets.get(key);
      if (list) {
        list.push(player);
      } else {
        buckets.set(key, [player]);
      }
    }
    const ordered: AvailableDivisionGroup[] = [];
    for (const division of divisions) {
      const players = buckets.get(division.divisionId);
      if (players && players.length > 0) {
        ordered.push({
          id: division.divisionId,
          name: division.name,
          players,
        });
      }
    }
    const unassigned = buckets.get(UNASSIGNED_KEY);
    if (unassigned && unassigned.length > 0) {
      ordered.push({
        id: UNASSIGNED_KEY,
        name: t('events.checkIn.roster.unassigned', {
          defaultValue: 'Unassigned',
        }),
        players: unassigned,
      });
    }
    return ordered;
  }, [roster, divisions, t]);

  const bookedLabel = t('events.checkIn.roster.booked', {
    defaultValue: 'Booked',
  });

  const fetchRoster = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await eventsApi.getCheckIns(eventId);
      setRoster(data);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    void fetchRoster();
  }, [fetchRoster]);

  const handleCopy = useCallback(async () => {
    if (!roster) return;
    const lines: string[] = [];
    for (const key of BUCKET_ORDER) {
      const bucket = roster[key];
      const label = t(`events.checkIn.roster.${key}`, {
        defaultValue:
          key === 'noResponse'
            ? 'No Response'
            : key.charAt(0).toUpperCase() + key.slice(1),
      });
      lines.push(`${label} (${bucket.length}):`);
      for (const player of bucket) {
        lines.push(
          isNeedsWrestler(player.currentWrestler)
            ? `  - ${player.name}`
            : `  - ${player.name} (${wrestlerDisplayName(player)})`,
        );
      }
      lines.push('');
    }
    const text = lines.join('\n').trimEnd();
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failures silently
    }
  }, [roster, t]);

  if (loading && !roster) {
    return (
      <div className="checkin-roster-panel">
        <Skeleton variant="block" count={2} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="checkin-roster-panel">
        <p className="checkin-roster-error" role="alert">
          {t('events.checkIn.roster.error', {
            defaultValue: 'Failed to load check-in roster.',
          })}
        </p>
      </div>
    );
  }

  if (!roster) {
    return null;
  }

  const isEmpty = BUCKET_ORDER.every((key) => roster[key].length === 0);
  const unavailableCount = roster.unavailable.length;

  return (
    <div className="checkin-roster-panel">
      <div className="checkin-roster-header">
        <div className="checkin-roster-heading">
          <h2 className="checkin-roster-title">
            {t('events.checkIn.roster.title', {
              defaultValue: 'Check-in Roster',
            })}
          </h2>
          {unavailableCount > 0 && (
            <p className="checkin-roster-unavailable-count">
              {t('events.checkIn.roster.unavailableCount', {
                count: unavailableCount,
                defaultValue: '{{count}} unavailable',
              })}
            </p>
          )}
        </div>
        <div className="checkin-roster-actions">
          <Button variant="secondary" size="sm" onClick={() => void fetchRoster()} disabled={loading}>
            {t('events.checkIn.roster.refresh', { defaultValue: 'Refresh' })}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => void handleCopy()} disabled={isEmpty}>
            {t('events.checkIn.roster.copy', {
              defaultValue: 'Copy as text',
            })}
          </Button>
          {copied && (
            <span className="checkin-roster-copied" role="status">
              {t('events.checkIn.roster.copySuccess', {
                defaultValue: 'Copied!',
              })}
            </span>
          )}
        </div>
      </div>

      {isEmpty ? (
        <p className="checkin-roster-empty">
          {t('events.checkIn.roster.empty', {
            defaultValue: 'No check-ins yet.',
          })}
        </p>
      ) : (
        <div className="checkin-roster-grid">
          {BUCKET_ORDER.map((key) => {
            const bucket = roster[key];
            const label = t(`events.checkIn.roster.${key}`, {
              defaultValue:
                key === 'noResponse'
                  ? 'No Response'
                  : key.charAt(0).toUpperCase() + key.slice(1),
            });
            const showGrouped = key === 'available' && availableGroups;
            return (
              <div key={key} className="checkin-roster-column">
                <h4 className="checkin-roster-column-title">
                  {label} ({bucket.length})
                </h4>
                {showGrouped ? (
                  <div className="checkin-roster-division-groups">
                    {availableGroups.map((group) => (
                      <div
                        key={group.id}
                        className="checkin-roster-division-group"
                      >
                        <h5 className="checkin-roster-division-title">
                          {group.name} ({group.players.length})
                        </h5>
                        <ul className="checkin-roster-list">
                          {group.players.map((player) => (
                            <PlayerChip
                              key={player.playerId}
                              player={player}
                              isBooked={bookedPlayerIds?.has(player.playerId)}
                              bookedLabel={bookedLabel}
                            />
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                ) : (
                  <ul className="checkin-roster-list">
                    {bucket.map((player) => (
                      <PlayerChip
                        key={player.playerId}
                        player={player}
                        isBooked={
                          key === 'available'
                            ? bookedPlayerIds?.has(player.playerId)
                            : false
                        }
                        bookedLabel={bookedLabel}
                      />
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
