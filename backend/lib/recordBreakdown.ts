export interface WinLossRecord {
  wins: number;
  losses: number;
  draws: number;
}

/**
 * A player's record split by how each result was settled (SREC-01).
 * `standard` is the stored official W/L/D (the record standings use),
 * `simulated` is the stored sim record (`simWins`, `simLosses`, `simDraws`),
 * and `combined` is the two added together.
 */
export interface RecordBreakdown {
  standard: WinLossRecord;
  simulated: WinLossRecord;
  combined: WinLossRecord;
}

type RecordFields = {
  wins?: number;
  losses?: number;
  draws?: number;
  simWins?: number;
  simLosses?: number;
  simDraws?: number;
};

/** Splits a stored row (player or season standing) into official and sim records. */
export function splitRecord(stored: RecordFields): RecordBreakdown {
  const standard: WinLossRecord = {
    wins: stored.wins ?? 0,
    losses: stored.losses ?? 0,
    draws: stored.draws ?? 0,
  };
  const simulated: WinLossRecord = {
    wins: stored.simWins ?? 0,
    losses: stored.simLosses ?? 0,
    draws: stored.simDraws ?? 0,
  };
  return {
    standard,
    simulated,
    combined: {
      wins: standard.wins + simulated.wins,
      losses: standard.losses + simulated.losses,
      draws: standard.draws + simulated.draws,
    },
  };
}

/** The player's all-time record split into official and simulated results. */
export function buildRecordBreakdown(player: RecordFields): RecordBreakdown {
  return splitRecord(player);
}

/** The same split for one season, from that season's standing (0-0-0 when there is none). */
export function buildSeasonBreakdown(standing: RecordFields | undefined): RecordBreakdown {
  return splitRecord(standing ?? {});
}
