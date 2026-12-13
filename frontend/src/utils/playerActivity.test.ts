import { describe, it, expect } from 'vitest';
import { daysSinceLastMatch, INACTIVE_DAYS, isInactive } from './playerActivity';

const NOW = Date.parse('2026-12-13T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW - days * 24 * 60 * 60 * 1000).toISOString();

describe('daysSinceLastMatch', () => {
  it('counts whole days since the last match', () => {
    expect(daysSinceLastMatch({ lastMatchDate: daysAgo(3) }, NOW)).toBe(3);
  });

  it('returns null with no match or an unreadable date', () => {
    expect(daysSinceLastMatch({}, NOW)).toBeNull();
    expect(daysSinceLastMatch({ lastMatchDate: 'not-a-date' }, NOW)).toBeNull();
  });

  it('never goes below zero for a future date', () => {
    expect(daysSinceLastMatch({ lastMatchDate: daysAgo(-2) }, NOW)).toBe(0);
  });
});

describe('isInactive', () => {
  it('flags players at or past INACTIVE_DAYS, and players who never had a match', () => {
    expect(isInactive({ lastMatchDate: daysAgo(INACTIVE_DAYS - 1) }, NOW)).toBe(false);
    expect(isInactive({ lastMatchDate: daysAgo(INACTIVE_DAYS) }, NOW)).toBe(true);
    expect(isInactive({}, NOW)).toBe(true);
  });
});
