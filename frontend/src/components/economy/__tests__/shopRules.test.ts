import { describe, it, expect } from 'vitest';
import type { Match } from '../../../types';
import { boostableMatches, formatMoney, injuryWeeksLeft, shopBlockReason, type ShopContext } from '../shopItems';
import { activeNoShow, canMarkNoShow } from '../noShowRules';
import { splitFines } from '../economyDisplay';

const NONE = new Set<never>();

const context = (overrides: Partial<ShopContext> = {}): ShopContext => ({
  balance: 1000,
  price: 100,
  hasPendingRequest: false,
  pendingItems: NONE,
  ...overrides,
});

const match = (overrides: Partial<Match>): Match => ({
  matchId: 'm1',
  date: '2026-12-01T20:00:00Z',
  matchFormat: 'singles',
  participants: ['me', 'them'],
  isChampionship: false,
  status: 'scheduled',
  createdAt: '2026-11-01T00:00:00Z',
  userHasRated: false,
  userRating: null,
  ...overrides,
});

describe('shopBlockReason', () => {
  it('sells every item by default now that their effects work (ECO-10)', () => {
    expect(shopBlockReason('injuryShield', context({ pendingItems: undefined }))).toBeNull();
    expect(shopBlockReason('staminaTopUp', context({ pendingItems: undefined }))).toBeNull();
    expect(shopBlockReason('simInterference', context({ pendingItems: undefined }))).toBeNull();
    expect(shopBlockReason('rehab', context({ pendingItems: undefined }))).toBeNull();
  });

  it('still lists an item in the pending set as coming soon', () => {
    expect(shopBlockReason('injuryShield', context({ pendingItems: new Set(['injuryShield']) }))).toBe('comingSoon');
  });

  it('locks every item while the player is in debt', () => {
    expect(shopBlockReason('gmInterference', context({ balance: -1 }))).toBe('inDebt');
    expect(shopBlockReason('staminaTopUp', context({ balance: -1, price: 0 }))).toBe('inDebt');
  });

  it('needs the price covered', () => {
    expect(shopBlockReason('staminaTopUp', context({ balance: 99 }))).toBe('insufficientFunds');
    expect(shopBlockReason('staminaTopUp', context({ balance: 100 }))).toBeNull();
  });

  it('sells items to hold: no injury, match or free shield slot needed to buy (SHOP-02)', () => {
    // These are checked when the item is used from the inventory instead.
    for (const item of ['rehab', 'simInterference', 'injuryShield', 'staminaTopUp'] as const) {
      expect(shopBlockReason(item, context())).toBeNull();
    }
  });

  it('allows one open GM interference request at a time', () => {
    expect(shopBlockReason('gmInterference', context({ hasPendingRequest: true }))).toBe('requestPending');
    expect(shopBlockReason('gmInterference', context())).toBeNull();
  });
});

describe('injuryWeeksLeft', () => {
  const now = new Date('2026-11-24T12:00:00Z');

  it('rounds the time left up to whole weeks', () => {
    expect(injuryWeeksLeft('2026-12-06T05:00:00Z', now)).toBe(2);
    expect(injuryWeeksLeft('2026-11-29T05:00:00Z', now)).toBe(1);
  });

  it('is null with no injury or one that is over', () => {
    expect(injuryWeeksLeft(undefined, now)).toBeNull();
    expect(injuryWeeksLeft('2026-11-22T05:00:00Z', now)).toBeNull();
  });
});

describe('boostableMatches', () => {
  it('keeps scheduled matches the player is in and has not boosted, soonest first', () => {
    const matches = [
      match({ matchId: 'late', date: '2026-12-09T00:00:00Z' }),
      match({ matchId: 'early', date: '2026-12-02T00:00:00Z' }),
      match({ matchId: 'boosted', simBoosts: [{ playerId: 'me', boost: 5, purchasedAt: 'x' }] }),
      match({ matchId: 'theirs-boosted', simBoosts: [{ playerId: 'them', boost: 5, purchasedAt: 'x' }] }),
      match({ matchId: 'not-mine', participants: ['a', 'b'] }),
      match({ matchId: 'done', status: 'completed' }),
    ];
    expect(boostableMatches(matches, 'me').map((entry) => entry.matchId)).toEqual(['theirs-boosted', 'early', 'late']);
  });
});

describe('formatMoney', () => {
  it('puts the sign before the symbol', () => {
    expect(formatMoney(-50, '$', 'en-US')).toBe('-$50');
    expect(formatMoney(1200, '€', 'en-US')).toBe('€1,200');
  });
});

describe('no-show rules', () => {
  const now = new Date('2026-11-20T00:00:00Z');

  it('allows scheduled matches and completed ones for a week', () => {
    expect(canMarkNoShow({ status: 'scheduled' }, now)).toBe(true);
    expect(canMarkNoShow({ status: 'completed', completedAt: '2026-11-15T00:00:00Z' }, now)).toBe(true);
    expect(canMarkNoShow({ status: 'completed', completedAt: '2026-11-10T00:00:00Z' }, now)).toBe(false);
    expect(canMarkNoShow({ status: 'open-signups' }, now)).toBe(false);
  });

  it('finds only a mark that was not undone', () => {
    const marks = [
      { playerId: 'p1', markedAt: 'a', undoneAt: 'b' },
      { playerId: 'p2', markedAt: 'c' },
    ];
    expect(activeNoShow(marks, 'p1')).toBeNull();
    expect(activeNoShow(marks, 'p2')).toEqual({ playerId: 'p2', markedAt: 'c' });
  });
});

describe('splitFines', () => {
  it('pairs each rescind with its fine', () => {
    const base = { playerId: 'p', createdAt: 'x', balanceAfter: 0 };
    const { fines, rescinded } = splitFines([
      { ...base, entryId: 'r1', kind: 'fineRescinded', amount: 50, refType: 'ledgerEntry', refId: 'f1' },
      { ...base, entryId: 'f2', kind: 'fine', amount: -20 },
      { ...base, entryId: 'f1', kind: 'fine', amount: -50 },
      { ...base, entryId: 'pay', kind: 'perMatchPay', amount: 100 },
    ]);
    expect(fines.map((fine) => fine.entryId)).toEqual(['f2', 'f1']);
    expect([...rescinded]).toEqual(['f1']);
  });
});
