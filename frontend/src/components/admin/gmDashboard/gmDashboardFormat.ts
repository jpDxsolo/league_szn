const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export type TimeLeftUnit = 'minutes' | 'hours' | 'days';

/** How long until `iso`, in the largest unit that reads well; null once it has passed. */
export function timeLeft(iso: string, now: number): { unit: TimeLeftUnit; count: number } | null {
  const remaining = Date.parse(iso) - now;
  if (Number.isNaN(remaining) || remaining <= 0) return null;
  if (remaining < HOUR_MS) return { unit: 'minutes', count: Math.max(1, Math.floor(remaining / MINUTE_MS)) };
  if (remaining < 2 * DAY_MS) return { unit: 'hours', count: Math.floor(remaining / HOUR_MS) };
  return { unit: 'days', count: Math.floor(remaining / DAY_MS) };
}
