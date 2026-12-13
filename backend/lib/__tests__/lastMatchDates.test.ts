import { describe, it, expect } from 'vitest';
import { lastMatchDates } from '../lastMatchDates';
import type { Match } from '../repositories/types';

const match = (matchId: string, date: string | undefined, participants: string[]) =>
  ({ matchId, date, participants, status: 'completed' }) as unknown as Match;

describe('lastMatchDates', () => {
  it('keeps the latest date per requested player', () => {
    const result = lastMatchDates(
      [
        match('m1', '2026-11-01T20:00:00.000Z', ['a', 'b']),
        match('m2', '2026-10-01T20:00:00.000Z', ['a']),
        match('m3', '2026-12-01T20:00:00.000Z', ['b', 'c']),
      ],
      new Set(['a', 'b']),
    );
    expect(Object.fromEntries(result)).toEqual({
      a: '2026-11-01T20:00:00.000Z',
      b: '2026-12-01T20:00:00.000Z',
    });
  });

  it('skips matches without a date and players with no match', () => {
    const result = lastMatchDates([match('m1', undefined, ['a'])], new Set(['a', 'z']));
    expect(result.size).toBe(0);
  });
});
