import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ECO-10: shop effects in injuries and the sim, against the in-memory store.

vi.mock('uuid', async () => {
  const { randomUUID } = await import('node:crypto');
  return { v4: () => randomUUID() };
});
vi.mock('../../asyncLambda', () => ({ invokeAsync: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../progression/trigger', () => ({ triggerProgressionRecompute: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../matchPay', () => ({
  settleMatchPay: vi.fn().mockResolvedValue(undefined),
  reverseMatchPay: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../refundSimBoosts', () => ({ refundSimBoosts: vi.fn().mockResolvedValue(0) }));
vi.mock('../../../functions/matches/updateGroupStats', () => ({ updateGroupStats: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../notifications', () => ({ createNotification: vi.fn().mockResolvedValue(undefined) }));

import { buildInMemoryRepositories, type InMemoryCompetitionRepository, type InMemoryRosterRepository } from '../../repositories/inMemory';
import { resetRepositoriesForTesting, setRepositoriesForTesting, type Repositories } from '../../repositories';
import { ConcurrencyError } from '../../repositories/errors';
import { toCurrentInjury, type Injury } from '../../repositories/injuries';
import type {
  InjuryShieldEffect,
  Match,
  Player,
  StaminaTopUpEffect,
} from '../../repositories/types';
import { recordMatchResult } from '../../services/recordMatchResult';
import { DEFAULT_INJURY_TUNABLES, toInjuryTunablesInput, type InjuryChanceBand } from '../../policies/fatigueDefaults';
import { returnDate } from '../../policies/fatigue';
import { refundSimBoosts } from '../refundSimBoosts';
import {
  activeInjuryShield,
  consumeInjuryShields,
  injuryShieldReduction,
  planInjuryShield,
  planRehab,
  planStaminaTopUp,
  rehabReturnDate,
  toppedUpStamina,
} from '../applyEffects';

const TZ = 'America/New_York';
const NOW = '2026-11-24T20:00:00.000Z'; // Tuesday

const meta = (effectId: string) => ({ effectId, purchasedAt: NOW, purchaseKey: `key-${effectId}` });
const shield = (effectId: string, matchesLeft: number, reduction = 0.5): InjuryShieldEffect =>
  ({ ...meta(effectId), kind: 'injuryShield', reduction, matchesLeft });
const topUp = (effectId: string, amount = 20): StaminaTopUpEffect => ({ ...meta(effectId), kind: 'staminaTopUp', amount });

let repos: Repositories;

function seedPlayer(playerId: string, overrides: Partial<Player> = {}): void {
  (repos.roster as unknown as InMemoryRosterRepository).playersStore.set(playerId, {
    playerId,
    name: playerId,
    currentWrestler: playerId,
    userId: `user-${playerId}`,
    wins: 0,
    losses: 0,
    draws: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  } as Player);
}

function seedMatch(match: Partial<Match> & { matchId: string }): void {
  (repos.competition as unknown as InMemoryCompetitionRepository).matchesStore.set(match.matchId, {
    date: NOW,
    status: 'scheduled',
    participants: ['p1', 'p2'],
    matchFormat: 'singles',
    createdAt: NOW,
    ...match,
  } as Match);
}

async function seedInjury(playerId: string, startedAt: string, weeks: number): Promise<Injury> {
  const injury: Injury = {
    playerId,
    startedAt,
    injuryId: `inj-${playerId}`,
    source: 'match',
    severity: 'major',
    weeks,
    returnsAt: returnDate(startedAt, weeks, TZ).toISOString(),
    changes: [],
  };
  await repos.runInTransaction(async (tx) => {
    tx.putInjury(injury);
    tx.updatePlayerCondition(playerId, { currentInjury: toCurrentInjury(injury) });
  });
  return injury;
}

async function useBands(injuryChanceBands: InjuryChanceBand[]): Promise<void> {
  await repos.user.siteConfig.saveInjuryTunables(
    { ...toInjuryTunablesInput(DEFAULT_INJURY_TUNABLES), injuryChanceBands },
    'gm',
  );
}

const player = async (playerId: string) => (await repos.roster.players.findById(playerId))!;

beforeEach(async () => {
  vi.clearAllMocks();
  repos = buildInMemoryRepositories();
  setRepositoriesForTesting(repos);
  await repos.user.siteConfig.updateFeatures({ injuries: true, economy: true });
});

afterEach(() => resetRepositoriesForTesting());

describe('injury shield', () => {
  it('reads the active shield only', () => {
    expect(injuryShieldReduction({ effects: [topUp('t'), shield('s', 2, 0.4)] })).toBe(0.4);
    expect(activeInjuryShield({ effects: [topUp('t'), shield('s', 2)] })?.index).toBe(1);
    expect(injuryShieldReduction({ effects: [shield('s', 0)] })).toBe(0);
    expect(injuryShieldReduction({})).toBe(0);
  });

  it('a shielded roll uses the reduced chance, is marked shielded and counts one match down', async () => {
    await useBands([{ minStamina: 0, chance: 0.4 }]);
    seedPlayer('p1', { effects: [shield('s1', 3, 0.5)] });
    seedPlayer('p2');
    seedMatch({ matchId: 'm1' });

    const outcome = await recordMatchResult({ matchId: 'm1', winners: ['p1'], losers: ['p2'] }, { source: 'manual' });

    const report = outcome.match.conditionReport!;
    const shielded = report.find((entry) => entry.playerId === 'p1')!;
    const plain = report.find((entry) => entry.playerId === 'p2')!;
    expect(shielded.shielded).toBe(true);
    expect(shielded.chance).toBeCloseTo(plain.chance * 0.5, 10);
    expect(plain.shielded).toBeUndefined();
    expect((await player('p1')).effects).toEqual([shield('s1', 2, 0.5)]);
  });

  it('a shield on its last match is removed after use', async () => {
    await useBands([{ minStamina: 0, chance: 0 }]);
    seedPlayer('p1', { effects: [topUp('t1'), shield('s1', 1)] });
    seedPlayer('p2');
    seedMatch({ matchId: 'm1' });

    await recordMatchResult({ matchId: 'm1', winners: ['p1'], losers: ['p2'] }, { source: 'manual' });

    expect((await player('p1')).effects).toEqual([topUp('t1')]);
  });

  it('does nothing while the injuries feature is off', async () => {
    await repos.user.siteConfig.updateFeatures({ injuries: false });
    seedPlayer('p1', { effects: [shield('s1', 3)] });
    seedPlayer('p2');
    seedMatch({ matchId: 'm1' });

    await recordMatchResult({ matchId: 'm1', winners: ['p1'], losers: ['p2'] }, { source: 'manual' });

    expect((await player('p1')).effects).toEqual([shield('s1', 3)]);
  });

  it('consumeInjuryShields skips a player whose shield is gone', async () => {
    seedPlayer('p1', { effects: [topUp('t1')] });
    await consumeInjuryShields(['p1', 'missing']);
    expect((await player('p1')).effects).toEqual([topUp('t1')]);
  });

  it('a stale effect position fails the write (used exactly once)', async () => {
    seedPlayer('p1', { effects: [shield('s1', 2)] });
    await expect(repos.runInTransaction(async (tx) => {
      tx.updatePlayerCondition('p1', { useEffect: { effectId: 's1', index: 0, matchesLeft: { before: 3, after: 2 } } });
    })).rejects.toBeInstanceOf(ConcurrencyError);
    await expect(repos.runInTransaction(async (tx) => {
      tx.updatePlayerCondition('p1', { useEffect: { effectId: 'other', index: 0 } });
    })).rejects.toBeInstanceOf(ConcurrencyError);
    expect((await player('p1')).effects).toEqual([shield('s1', 2)]);
  });
});

describe('rehabReturnDate', () => {
  it('moves the return one league week earlier, still on a Sunday boundary', () => {
    const startedAt = '2026-11-03T20:00:00.000Z';
    const returnsAt = returnDate(startedAt, 6, TZ).toISOString();
    const moved = rehabReturnDate({ startedAt, returnsAt }, 1, NOW, TZ);
    expect(moved).toBe(returnDate(startedAt, 5, TZ).toISOString());
  });

  it('never goes below one week from the injury start', () => {
    const startedAt = '2026-11-23T20:00:00.000Z';
    const returnsAt = returnDate(startedAt, 2, TZ).toISOString();
    const moved = rehabReturnDate({ startedAt, returnsAt }, 5, '2026-11-24T00:00:00.000Z', TZ);
    expect(moved).toBe(returnDate(startedAt, 1, TZ).toISOString());
  });

  it('never goes before the next boundary from now, nor later than it was', () => {
    const startedAt = '2026-10-01T20:00:00.000Z';
    const returnsAt = returnDate(startedAt, 10, TZ).toISOString();
    expect(rehabReturnDate({ startedAt, returnsAt }, 20, NOW, TZ)).toBe(returnDate(NOW, 0, TZ).toISOString());
    expect(rehabReturnDate({ startedAt, returnsAt }, 0, NOW, TZ)).toBe(returnsAt);
  });
});

// SHOP-03: the planners `useInventoryItem` stages (the pending path is gone).
describe('planStaminaTopUp', () => {
  it('adds stamina capped at the maximum, guarded on the stamina as read', async () => {
    expect(toppedUpStamina(90, 20, 100)).toBe(100);
    expect(toppedUpStamina(30, 20, 100)).toBe(50);
    expect(planStaminaTopUp({ stamina: 90 }, 20, 100)).toEqual({ patch: { stamina: 100 }, guard: { stamina: 90 } });
    expect(planStaminaTopUp({}, 20, 100)).toEqual({ patch: { stamina: 100 }, guard: { stamina: null } });

    seedPlayer('p1', { stamina: 30 });
    const { patch, guard } = planStaminaTopUp(await player('p1'), 20, 100);
    await repos.runInTransaction(async (tx) => tx.updatePlayerCondition('p1', patch, guard));
    expect((await player('p1')).stamina).toBe(50);
    // The same plan again is stale: stamina moved since it was read.
    await expect(repos.runInTransaction(async (tx) => tx.updatePlayerCondition('p1', patch, guard)))
      .rejects.toBeInstanceOf(ConcurrencyError);
  });
});

describe('planRehab', () => {
  it('shortens the active injury and logs a rehab change', async () => {
    const startedAt = '2026-11-23T20:00:00.000Z';
    seedPlayer('p1');
    const injury = await seedInjury('p1', startedAt, 4);

    const plan = planRehab(await player('p1'), 1, NOW, TZ)!;
    const expected = returnDate(startedAt, 3, TZ).toISOString();
    expect(plan).toMatchObject({ returnsAtBefore: injury.returnsAt, returnsAt: expected });
    await repos.runInTransaction(async (tx) => {
      tx.updateInjury('p1', plan.injuryStartedAt, plan.injuryPatch);
      tx.updatePlayerCondition('p1', plan.conditionPatch, plan.guard);
    });

    const stored = await player('p1');
    expect(stored.currentInjury).toMatchObject({ injuryId: injury.injuryId, returnsAt: expected, weeks: 3 });
    const row = await repos.injuries.get('p1', startedAt);
    expect(row?.returnsAt).toBe(expected);
    expect(row?.changes).toEqual([expect.objectContaining({
      kind: 'rehab',
      by: 'user-p1',
      returnsAtBefore: injury.returnsAt,
      returnsAtAfter: expected,
      weeksBefore: 4,
      weeksAfter: 3,
    })]);
  });

  it('is null without an active injury', () => {
    expect(planRehab({ playerId: 'p1', userId: 'u1' }, 1, NOW, TZ)).toBeNull();
  });
});

describe('planInjuryShield', () => {
  it('appends the shield, guarded on the number of effects as read', async () => {
    seedPlayer('p1', { effects: [topUp('t1')] });
    const { patch, guard } = planInjuryShield(await player('p1'), shield('s1', 3));
    expect(guard).toEqual({ effectCount: 1 });
    await repos.runInTransaction(async (tx) => tx.updatePlayerCondition('p1', patch, guard));
    expect((await player('p1')).effects).toEqual([topUp('t1'), shield('s1', 3)]);
    // A second shield staged from the same read is refused.
    await expect(repos.runInTransaction(async (tx) => tx.updatePlayerCondition('p1', patch, guard)))
      .rejects.toBeInstanceOf(ConcurrencyError);
  });

  it('works on a player with no effects yet', async () => {
    seedPlayer('p1');
    const { patch, guard } = planInjuryShield(await player('p1'), shield('s1', 3));
    await repos.runInTransaction(async (tx) => tx.updatePlayerCondition('p1', patch, guard));
    expect((await player('p1')).effects).toEqual([shield('s1', 3)]);
  });
});

describe('sim boosts on the result path', () => {
  it('a simulated result never refunds its boosts', async () => {
    await repos.user.siteConfig.updateFeatures({ injuries: false });
    seedPlayer('p1');
    seedPlayer('p2');
    seedMatch({ matchId: 'm1', simBoosts: [{ playerId: 'p1', boost: 5, purchasedAt: NOW, purchaseKey: 'k1' }] });

    await recordMatchResult({ matchId: 'm1', winners: ['p1'], losers: ['p2'] }, { source: 'sim' });

    expect(refundSimBoosts).not.toHaveBeenCalled();
  });
});
