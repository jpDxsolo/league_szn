import { describe, it, expect } from 'vitest';
import {
  activeFreeAgentReasons,
  contractExpiry,
  offerBuckets,
  recentlyEnded,
  unavailableReason,
  type CheckInSignal,
  type FreeAgentActivity,
} from '../gmDashboard';
import type { Contract, PlayerStrike } from '../../repositories/types';
import type { CurrentInjury } from '../../repositories/injuries';

const NOW = new Date('2026-12-18T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const at = (offsetMs: number): string => new Date(NOW.getTime() + offsetMs).toISOString();

const SEASON = { seasonId: 's1', endDate: at(30 * DAY) };

describe('contractExpiry', () => {
  const matches = (matchesTotal: number | undefined, matchesPlayed: number) => ({
    type: 'matches' as const,
    status: 'active' as const,
    matchesTotal,
    matchesPlayed,
  });

  it('flags a match contract with 2 matches left', () => {
    expect(contractExpiry(matches(5, 3), null, NOW)).toEqual({ expiringSoon: true, matchesLeft: 2 });
  });

  it('does not flag a match contract with 3 matches left', () => {
    expect(contractExpiry(matches(5, 2), null, NOW)).toEqual({ expiringSoon: false, matchesLeft: 3 });
  });

  it('flags a tryout the same way and never reports below 0 left', () => {
    expect(contractExpiry({ ...matches(2, 3), type: 'tryout' }, null, NOW)).toEqual({ expiringSoon: true, matchesLeft: 0 });
  });

  it('reads a missing matchesPlayed as 0', () => {
    const contract = { type: 'tryout' as const, status: 'active' as const, matchesTotal: 2 } as Pick<Contract, 'type' | 'status' | 'matchesTotal' | 'matchesPlayed'>;
    expect(contractExpiry(contract, null, NOW)).toEqual({ expiringSoon: true, matchesLeft: 2 });
  });

  it('does not flag a match contract without matchesTotal', () => {
    expect(contractExpiry(matches(undefined, 1), null, NOW)).toEqual({ expiringSoon: false });
  });

  it('never flags a contract that is not active', () => {
    expect(contractExpiry({ ...matches(5, 5), status: 'offered' }, null, NOW)).toEqual({ expiringSoon: false });
  });

  const season = { type: 'season' as const, status: 'active' as const, matchesPlayed: 0, seasonId: 's1' };

  it('flags a season contract when the season ends in 13 days', () => {
    const endDate = at(13 * DAY);
    expect(contractExpiry(season, { seasonId: 's1', endDate }, NOW)).toEqual({ expiringSoon: true, seasonEndsAt: endDate });
  });

  it('flags a season contract when the season ends in exactly 14 days', () => {
    expect(contractExpiry(season, { seasonId: 's1', endDate: at(14 * DAY) }, NOW).expiringSoon).toBe(true);
  });

  it('flags a season contract whose season end date has passed', () => {
    expect(contractExpiry(season, { seasonId: 's1', endDate: at(-DAY) }, NOW).expiringSoon).toBe(true);
  });

  it('does not flag a season contract when the season ends in 15 days', () => {
    const endDate = at(15 * DAY);
    expect(contractExpiry(season, { seasonId: 's1', endDate }, NOW)).toEqual({ expiringSoon: false, seasonEndsAt: endDate });
  });

  it('accepts a date-only end date', () => {
    expect(contractExpiry(season, { seasonId: 's1', endDate: '2026-12-25' }, NOW).expiringSoon).toBe(true);
  });

  it('does not flag a season contract when the season has no end date', () => {
    expect(contractExpiry(season, { seasonId: 's1' }, NOW)).toEqual({ expiringSoon: false });
  });

  it('does not flag a season contract with no active season', () => {
    expect(contractExpiry(season, null, NOW)).toEqual({ expiringSoon: false });
  });

  it('does not flag a season contract for another season', () => {
    expect(contractExpiry(season, { seasonId: 's2', endDate: at(DAY) }, NOW)).toEqual({ expiringSoon: false });
  });

  it('uses the active season for a season contract with no seasonId', () => {
    const { seasonId: _omit, ...noSeason } = season;
    expect(contractExpiry(noSeason, { seasonId: 's1', endDate: at(DAY) }, NOW).expiringSoon).toBe(true);
  });

  it('does not flag a season contract when the end date does not parse', () => {
    expect(contractExpiry(season, { seasonId: 's1', endDate: 'soon' }, NOW)).toEqual({ expiringSoon: false });
  });
});

describe('offerBuckets', () => {
  type Offer = Pick<Contract, 'contractId' | 'status' | 'awaiting' | 'offerExpiresAt'>;
  const offer = (contractId: string, expiresIn: number, extra: Partial<Offer> = {}): Offer => ({
    contractId,
    status: 'offered',
    offerExpiresAt: at(expiresIn),
    ...extra,
  });

  it('puts awaiting gm in waitingOnGm and awaiting player or missing in waitingOnPlayer', () => {
    const result = offerBuckets([
      offer('gm', 48 * HOUR, { awaiting: 'gm' }),
      offer('player', 48 * HOUR, { awaiting: 'player' }),
      offer('legacy', 48 * HOUR),
    ], NOW);
    expect(result.waitingOnGm.map((item) => item.contractId)).toEqual(['gm']);
    expect(result.waitingOnPlayer.map((item) => item.contractId).sort()).toEqual(['legacy', 'player']);
  });

  it('flags an offer expiring in 23 hours but not one in 25 hours', () => {
    const result = offerBuckets([offer('late', 25 * HOUR), offer('soon', 23 * HOUR)], NOW);
    expect(result.waitingOnPlayer).toEqual([
      expect.objectContaining({ contractId: 'soon', expiresSoon: true }),
      expect.objectContaining({ contractId: 'late', expiresSoon: false }),
    ]);
  });

  it('sorts soonest expiry first', () => {
    const result = offerBuckets([
      offer('c', 72 * HOUR, { awaiting: 'gm' }),
      offer('a', 2 * HOUR, { awaiting: 'gm' }),
      offer('b', 30 * HOUR, { awaiting: 'gm' }),
    ], NOW);
    expect(result.waitingOnGm.map((item) => item.contractId)).toEqual(['a', 'b', 'c']);
  });

  it('ignores offers that already expired and rows that are not offered', () => {
    const result = offerBuckets([
      offer('expired', -HOUR),
      offer('exactly-now', 0),
      offer('active', 48 * HOUR, { status: 'active' }),
      offer('countered', 48 * HOUR, { status: 'countered', awaiting: 'gm' }),
    ], NOW);
    expect(result).toEqual({ waitingOnGm: [], waitingOnPlayer: [] });
  });
});

describe('recentlyEnded', () => {
  type Ended = Pick<Contract, 'contractId' | 'playerId' | 'status' | 'endedAt'>;
  const ended = (contractId: string, playerId: string, endedAgo: number, status: Contract['status'] = 'completed'): Ended => ({
    contractId,
    playerId,
    status,
    endedAt: at(-endedAgo),
  });
  const freeAgent = (playerId: string) => ({ playerId });
  const signed = (playerId: string) => ({ playerId, activeContractId: 'new' });

  it('lists a contract that ended 13 days ago for a player still unsigned', () => {
    const result = recentlyEnded([ended('c1', 'p1', 13 * DAY)], [freeAgent('p1')], NOW);
    expect(result.map((row) => row.contractId)).toEqual(['c1']);
  });

  it('leaves out a player who has re-signed', () => {
    expect(recentlyEnded([ended('c1', 'p1', DAY)], [signed('p1')], NOW)).toEqual([]);
  });

  it('leaves out a contract that ended 15 days ago', () => {
    expect(recentlyEnded([ended('c1', 'p1', 15 * DAY)], [freeAgent('p1')], NOW)).toEqual([]);
  });

  it('leaves out players it cannot find and rows with an end in the future', () => {
    expect(recentlyEnded([ended('c1', 'ghost', DAY), ended('c2', 'p1', -DAY)], [freeAgent('p1')], NOW)).toEqual([]);
  });

  it.each(['expired', 'completed', 'released', 'declined'] as const)('includes %s', (status) => {
    expect(recentlyEnded([ended('c1', 'p1', DAY, status)], [freeAgent('p1')], NOW)).toHaveLength(1);
  });

  it.each(['countered', 'withdrawn', 'active', 'offered'] as const)('excludes %s', (status) => {
    expect(recentlyEnded([ended('c1', 'p1', DAY, status)], [freeAgent('p1')], NOW)).toEqual([]);
  });

  it('skips rows with no endedAt', () => {
    const row: Ended = { contractId: 'c1', playerId: 'p1', status: 'completed' };
    expect(recentlyEnded([row], [freeAgent('p1')], NOW)).toEqual([]);
  });

  it('keeps one row per player, the latest, and sorts latest first', () => {
    const result = recentlyEnded([
      ended('p1-old', 'p1', 5 * DAY, 'declined'),
      ended('p2', 'p2', 3 * DAY),
      ended('p1-new', 'p1', 1 * DAY, 'released'),
      ended('p1-older', 'p1', 9 * DAY, 'expired'),
    ], [freeAgent('p1'), freeAgent('p2')], NOW);
    expect(result.map((row) => row.contractId)).toEqual(['p1-new', 'p2']);
  });
});

describe('activeFreeAgentReasons', () => {
  const player = { currentWrestler: 'Kane' };
  const activity = (overrides: Partial<FreeAgentActivity> = {}): FreeAgentActivity => ({
    hasSeasonStanding: false,
    checkIns: [],
    ...overrides,
  });
  const checkIn = (status: CheckInSignal['status'], ago: number, seasonId?: string): CheckInSignal => ({
    status,
    checkedInAt: at(-ago),
    ...(seasonId && { seasonId }),
  });

  describe('with an active season', () => {
    it('counts a free agent with a standings row as played', () => {
      expect(activeFreeAgentReasons(player, activity({ hasSeasonStanding: true }), SEASON, NOW)).toEqual(['played']);
    });

    it('counts an available check-in for an event in the season', () => {
      expect(activeFreeAgentReasons(player, activity({ checkIns: [checkIn('available', 60 * DAY, 's1')] }), SEASON, NOW))
        .toEqual(['checkedIn']);
    });

    it('counts a tentative check-in too', () => {
      expect(activeFreeAgentReasons(player, activity({ checkIns: [checkIn('tentative', DAY, 's1')] }), SEASON, NOW))
        .toEqual(['checkedIn']);
    });

    it('returns both reasons when both apply', () => {
      const both = activity({ hasSeasonStanding: true, checkIns: [checkIn('available', DAY, 's1')] });
      expect(activeFreeAgentReasons(player, both, SEASON, NOW)).toEqual(['played', 'checkedIn']);
    });

    it('does not count an unavailable check-in', () => {
      expect(activeFreeAgentReasons(player, activity({ checkIns: [checkIn('unavailable', DAY, 's1')] }), SEASON, NOW))
        .toEqual([]);
    });

    it('does not count a check-in for another season or no season', () => {
      const checkIns = [checkIn('available', DAY, 's0'), checkIn('available', DAY)];
      expect(activeFreeAgentReasons(player, activity({ checkIns }), SEASON, NOW)).toEqual([]);
    });

    it('ignores a recent match when the season has no standings row', () => {
      expect(activeFreeAgentReasons(player, activity({ lastMatchDate: at(-DAY) }), SEASON, NOW)).toEqual([]);
    });
  });

  describe('with no active season', () => {
    it('counts a match in the last 14 days as played', () => {
      expect(activeFreeAgentReasons(player, activity({ lastMatchDate: at(-13 * DAY) }), null, NOW)).toEqual(['played']);
    });

    it('does not count a match 15 days ago', () => {
      expect(activeFreeAgentReasons(player, activity({ lastMatchDate: at(-15 * DAY) }), null, NOW)).toEqual([]);
    });

    it('counts an available check-in in the last 14 days and ignores older or unavailable ones', () => {
      expect(activeFreeAgentReasons(player, activity({ checkIns: [checkIn('available', 2 * DAY)] }), null, NOW))
        .toEqual(['checkedIn']);
      expect(activeFreeAgentReasons(player, activity({
        checkIns: [checkIn('available', 15 * DAY), checkIn('unavailable', DAY)],
      }), null, NOW)).toEqual([]);
    });

    it('ignores a standings row', () => {
      expect(activeFreeAgentReasons(player, activity({ hasSeasonStanding: true }), null, NOW)).toEqual([]);
    });
  });

  it('never lists a signed player', () => {
    const signed = { ...player, activeContractId: 'c1' };
    expect(activeFreeAgentReasons(signed, activity({ hasSeasonStanding: true }), SEASON, NOW)).toEqual([]);
  });

  it('never lists a player without a wrestler', () => {
    const hidden = { currentWrestler: 'Needs Wrestler' };
    expect(activeFreeAgentReasons(hidden, activity({ hasSeasonStanding: true }), SEASON, NOW)).toEqual([]);
  });

  it('never lists a deactivated player', () => {
    const deactivated = { ...player, deactivatedAt: at(-DAY) };
    expect(activeFreeAgentReasons(deactivated, activity({ hasSeasonStanding: true }), SEASON, NOW)).toEqual([]);
  });
});

describe('unavailableReason', () => {
  const strike = (strikeId: string, ago: number): PlayerStrike => ({
    strikeId,
    issuedAt: at(-ago),
    issuedBy: 'admin',
    issuedByName: 'Admin',
    reason: 'No show',
  });
  const injury = (returnsIn: number): CurrentInjury => ({
    injuryId: 'i1',
    startedAt: at(-7 * DAY),
    returnsAt: at(returnsIn),
    severity: 'moderate',
    weeks: 2,
    source: 'match',
  } as CurrentInjury);

  it('is null for a clear player', () => {
    expect(unavailableReason({}, NOW)).toBeNull();
  });

  it('is null for a warned player', () => {
    expect(unavailableReason({ strikes: [strike('s1', DAY)] }, NOW)).toBeNull();
  });

  it('is injured while the injury has not reached returnsAt', () => {
    expect(unavailableReason({ currentInjury: injury(3 * DAY) }, NOW)).toBe('injured');
  });

  it('is null once returnsAt has passed', () => {
    expect(unavailableReason({ currentInjury: injury(-DAY) }, NOW)).toBeNull();
  });

  it('is deactivated for a deactivated player', () => {
    expect(unavailableReason({ deactivatedAt: at(-DAY) }, NOW)).toBe('deactivated');
  });

  it('is signup-blocked within 7 days of a second strike', () => {
    expect(unavailableReason({ strikes: [strike('s1', 2 * DAY), strike('s2', DAY)] }, NOW)).toBe('signup-blocked');
  });

  it('is cooldown after the block ends but before the cooldown does', () => {
    expect(unavailableReason({ strikes: [strike('s1', 10 * DAY), strike('s2', 9 * DAY)] }, NOW)).toBe('cooldown');
  });

  it('puts deactivated before injured', () => {
    expect(unavailableReason({ deactivatedAt: at(-DAY), currentInjury: injury(DAY) }, NOW)).toBe('deactivated');
  });

  it('puts injured before a sign-up block', () => {
    const both = { strikes: [strike('s1', 2 * DAY), strike('s2', DAY)], currentInjury: injury(DAY) };
    expect(unavailableReason(both, NOW)).toBe('injured');
  });
});
