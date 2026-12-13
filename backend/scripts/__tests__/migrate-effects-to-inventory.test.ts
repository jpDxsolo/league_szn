import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { buildInMemoryRepositories } from '../../lib/repositories/inMemory';
import type { Repositories } from '../../lib/repositories';
import type { PlayerEffect } from '../../lib/repositories/types';
import {
  migrateEffectsToInventory,
  parseArgs,
  planMoves,
  toInventoryItem,
} from '../migrate-effects-to-inventory';

let repos: Repositories;
let playerId: string;
let otherId: string;

const shield = (effectId: string, matchesLeft: number): PlayerEffect => ({
  effectId,
  kind: 'injuryShield',
  reduction: 0.5,
  matchesLeft,
  purchasedAt: '2026-11-01T00:00:00.000Z',
  purchaseKey: `shop#injuryShield#${effectId}`,
});
const rehab = (effectId: string): PlayerEffect => ({
  effectId,
  kind: 'rehab',
  weeksOff: 1,
  purchasedAt: '2026-11-02T00:00:00.000Z',
  purchaseKey: `shop#rehab#${effectId}`,
});
const topUp = (effectId: string): PlayerEffect => ({
  effectId,
  kind: 'staminaTopUp',
  amount: 20,
  purchasedAt: '2026-11-03T00:00:00.000Z',
  purchaseKey: `shop#staminaTopUp#${effectId}`,
});

/** Pays for an effect the pre-SHOP-02 way: a purchase entry that appends it to `Player.effects`. */
async function buyOld(targetId: string, effect: PlayerEffect, price: number): Promise<void> {
  await repos.runInTransaction(async (tx) => {
    tx.postLedgerEntry({
      playerId: targetId,
      kind: 'purchase',
      amount: -price,
      idempotencyKey: effect.purchaseKey,
      ref: { type: 'shop', id: effect.kind },
      appendPlayerEffects: [effect],
    });
  });
}

async function fund(targetId: string, amount: number): Promise<void> {
  await repos.runInTransaction(async (tx) => {
    tx.postLedgerEntry({ playerId: targetId, kind: 'gmAdjust', amount, idempotencyKey: `fund#${targetId}` });
  });
}

const effectsOf = async (id: string) => (await repos.roster.players.findById(id))?.effects ?? [];

beforeEach(async () => {
  repos = buildInMemoryRepositories();
  playerId = (await repos.roster.players.create({ name: 'Buyer', currentWrestler: 'The Rock' })).playerId;
  otherId = (await repos.roster.players.create({ name: 'Other', currentWrestler: 'Edge' })).playerId;
  await fund(playerId, 5000);
  await fund(otherId, 5000);
  await buyOld(playerId, shield('s1', 2), 300);
  await buyOld(playerId, rehab('r1'), 400);
  await buyOld(playerId, topUp('t1'), 150);
  await buyOld(otherId, topUp('t2'), 150);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

const quiet = () => {};

describe('planMoves', () => {
  it('picks pending rehab and stamina top-ups and leaves shields', () => {
    const moves = planMoves([{ playerId: 'p1', effects: [shield('s', 3), rehab('r'), topUp('t')] }, { playerId: 'p2' }]);
    expect(moves.map((move) => move.effect.effectId)).toEqual(['r', 't']);
  });
});

describe('toInventoryItem', () => {
  it('keeps the effect id, purchase time and key, as an unused item', () => {
    expect(toInventoryItem('p1', rehab('r') as never, 400)).toEqual({
      playerId: 'p1',
      itemId: 'r',
      item: 'rehab',
      status: 'unused',
      purchasedAt: '2026-11-02T00:00:00.000Z',
      purchaseKey: 'shop#rehab#r',
      price: 400,
    });
  });
});

describe('migrateEffectsToInventory', () => {
  it('dry run reports the pending effects and changes nothing', async () => {
    const before = await effectsOf(playerId);
    const lines: string[] = [];

    const result = await migrateEffectsToInventory(repos, { apply: false }, (line) => lines.push(line));

    expect(result).toEqual({ pending: 3, moved: 0, failed: [] });
    expect(await effectsOf(playerId)).toEqual(before);
    expect(await repos.inventory.listForPlayer(playerId)).toEqual([]);
    expect(await repos.inventory.listForPlayer(otherId)).toEqual([]);
    expect(lines.some((line) => line.startsWith('Dry run'))).toBe(true);
  });

  it('--apply turns pending effects into unused items once, leaves the shield, and a re-run does nothing', async () => {
    const before = await repos.roster.players.findById(playerId);
    const result = await migrateEffectsToInventory(repos, { apply: true }, quiet);
    expect(result).toEqual({ pending: 3, moved: 3, failed: [] });

    expect(await effectsOf(playerId)).toEqual([shield('s1', 2)]);
    expect(await effectsOf(otherId)).toEqual([]);

    const items = await repos.inventory.listForPlayer(playerId);
    expect(items).toHaveLength(2);
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ itemId: 'r1', item: 'rehab', status: 'unused', price: 400, purchaseKey: 'shop#rehab#r1' }),
      expect.objectContaining({ itemId: 't1', item: 'staminaTopUp', status: 'unused', price: 150 }),
    ]));
    expect(await repos.inventory.listForPlayer(otherId)).toEqual([
      expect.objectContaining({ itemId: 't2', item: 'staminaTopUp', status: 'unused' }),
    ]);
    // Stamina, injury and balance are untouched: nothing was applied or refunded.
    const player = await repos.roster.players.findById(playerId);
    expect(player?.stamina).toBe(before?.stamina);
    expect(player?.currentInjury).toEqual(before?.currentInjury);
    expect(player?.balance).toBe(5000 - 300 - 400 - 150);

    const rerun = await migrateEffectsToInventory(repos, { apply: true }, quiet);
    expect(rerun).toEqual({ pending: 0, moved: 0, failed: [] });
    expect(await repos.inventory.listForPlayer(playerId)).toHaveLength(2);
    expect(await repos.inventory.listForPlayer(otherId)).toHaveLength(1);
  });

  it('uses price 0 when the purchase entry cannot be found', async () => {
    const lonely = (await repos.roster.players.create({ name: 'Lonely', currentWrestler: 'Kane' })).playerId;
    // The effect arrives on a posting whose key is not its purchaseKey.
    await repos.runInTransaction(async (tx) => {
      tx.postLedgerEntry({
        playerId: lonely, kind: 'gmAdjust', amount: 1, idempotencyKey: 'not-the-purchase', appendPlayerEffects: [topUp('t9')],
      });
    });

    await migrateEffectsToInventory(repos, { apply: true }, quiet);

    expect(await repos.inventory.get(lonely, 't9')).toMatchObject({ price: 0, status: 'unused' });
    expect(await effectsOf(lonely)).toEqual([]);
  });
});

describe('parseArgs', () => {
  it('is a dry run unless --apply is given, and needs a stage', () => {
    expect(parseArgs(['--stage', 'devtest'])).toEqual({ stage: 'devtest', apply: false });
    expect(parseArgs(['--stage=offline', '--apply'])).toEqual({ stage: 'offline', apply: true });
    expect(() => parseArgs([])).toThrow(/--stage/);
    expect(() => parseArgs(['--stage', 'devtest', '--force'])).toThrow(/Unknown argument/);
  });
});
