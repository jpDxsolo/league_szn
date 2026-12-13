import { describe, expect, it } from 'vitest';
import { buildRecordBreakdown, buildSeasonBreakdown } from '../recordBreakdown';

describe('buildRecordBreakdown', () => {
  it('takes the stored W/L/D as standard and the stored sim record as simulated', () => {
    const breakdown = buildRecordBreakdown({
      wins: 9, losses: 3, draws: 1, simWins: 1, simLosses: 1, simDraws: 0,
    });
    expect(breakdown).toEqual({
      standard: { wins: 9, losses: 3, draws: 1 },
      simulated: { wins: 1, losses: 1, draws: 0 },
      combined: { wins: 10, losses: 4, draws: 1 },
    });
  });

  it('reads missing counters as 0', () => {
    const breakdown = buildRecordBreakdown({ simWins: 2 });
    expect(breakdown.standard).toEqual({ wins: 0, losses: 0, draws: 0 });
    expect(breakdown.simulated).toEqual({ wins: 2, losses: 0, draws: 0 });
    expect(breakdown.combined).toEqual({ wins: 2, losses: 0, draws: 0 });
  });
});

describe('buildSeasonBreakdown', () => {
  it('splits the season standing the same way', () => {
    const breakdown = buildSeasonBreakdown({ wins: 2, losses: 1, draws: 0, simWins: 1 });
    expect(breakdown).toEqual({
      standard: { wins: 2, losses: 1, draws: 0 },
      simulated: { wins: 1, losses: 0, draws: 0 },
      combined: { wins: 3, losses: 1, draws: 0 },
    });
  });

  it('gives 0-0-0 rows for a season with no standing', () => {
    const breakdown = buildSeasonBreakdown(undefined);
    expect(breakdown.combined).toEqual({ wins: 0, losses: 0, draws: 0 });
  });
});
