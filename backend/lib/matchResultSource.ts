/**
 * Official or simulated result (SREC-01).
 *
 * A match settled by the official sim stores `resultSource: 'simulation'` and
 * counts towards the sim record (`simWins`, `simLosses`, `simDraws`). Every
 * other result, including legacy rows with no `resultSource`, is official and
 * counts towards the W/L/D record.
 */
import type { Match } from './repositories';

/** True unless the match was settled by the official sim. */
export function isOfficialResult(match: Pick<Match, 'resultSource'>): boolean {
  return match.resultSource !== 'simulation';
}
