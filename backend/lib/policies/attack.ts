/**
 * How a shop attack turns out (ATK-03). Pure and deterministic: every roll
 * comes from `attackSeed`, so the preview and the real run of the same attack
 * under the same tunables version always agree.
 *
 * Reuses the fatigue maths (`fatigue.ts`): stamina floors through
 * `applyDrain`, the injury chance is `injuryChance` for a standard match ×
 * the attack's risk (capped at MAX_INJURY_CHANCE), and severity and weeks come
 * from the same seeded draw as a match injury.
 *
 * Consumer: ATK-05 (use an attack). No writes here.
 */

import {
  MAX_INJURY_CHANCE,
  applyDrain,
  hash32,
  injuryChance,
  rollInjuryAtChance,
  type InjuryRoll,
} from './fatigue';
import type { InjuryTunables } from './fatigueDefaults';
import { createRng } from './matchSim';

/**
 * The attack numbers from the shop settings. Field for field the same as
 * ATK-01's `AttackItem` / `MaskedAttackItem`, so either can be passed straight in.
 */
export interface AttackRollSettings {
  /** Stamina the target loses (the attacker on a backfire). */
  targetStaminaDamage: number;
  /** Stamina the attacker spends when the attack lands. */
  attackerStaminaCost: number;
  /** Injury risk multiplier for whoever takes the hit, 0 to 5. */
  targetInjuryRisk: number;
  /** Injury risk multiplier for the attacker when the attack lands, 0 to 5. */
  attackerInjuryRisk: number;
  /** Chance in [0, 1] that the attack backfires on the attacker. */
  backfireChance: number;
  /** Masked attacks only: chance in [0, 1] that a backfire reveals the attacker. */
  unmaskOnBackfireChance?: number;
}

/** What each roll of one attack is for; each gets its own seed. */
export type AttackRollRole = 'backfire' | 'unmask' | 'attacker' | 'target';

/**
 * The seed for one roll of one attack under one tunables version, built like
 * `rollSeed` for match injuries.
 */
export function attackSeed(attackId: string, role: AttackRollRole, version: number): number {
  return hash32(`attack|${attackId}|${role}|${version}`);
}

export interface AttackSideInput {
  stamina: number;
  /** Already injured: loses stamina but never rolls, so injuries never stack. */
  injured: boolean;
  /** Active injury shield's `chanceReduction` in [0, 1]; missing or 0 = no shield. */
  shieldReduction?: number;
}

export interface AttackSideResult {
  staminaBefore: number;
  staminaAfter: number;
  /** null when this side didn't roll (took no hit, or was already injured). */
  injury: InjuryRoll | null;
  /** True when this side's injury shield lowered a roll: one shield match is used up. */
  shieldMatchUsed: boolean;
}

export interface ResolveAttackInput {
  attackId: string;
  item: AttackRollSettings;
  masked: boolean;
  attacker: AttackSideInput;
  target: AttackSideInput;
  tunables: InjuryTunables;
}

export interface AttackResult {
  backfired: boolean;
  /** The uniform backfire draw in [0, 1); backfired when roll < backfireChance. */
  backfireRoll: number;
  /** Only ever true for a masked attack that backfired. */
  unmasked: boolean;
  /** The unmask draw; only present when a masked attack backfired. */
  unmaskRoll?: number;
  attacker: AttackSideResult;
  target: AttackSideResult;
}

interface SideHit {
  staminaLoss: number;
  risk: number;
}

function resolveSide(
  attackId: string,
  role: 'attacker' | 'target',
  side: AttackSideInput,
  hit: SideHit | null,
  tunables: InjuryTunables,
): AttackSideResult {
  const staminaAfter = applyDrain(side.stamina, hit?.staminaLoss ?? 0, tunables);
  if (!hit || side.injured) {
    return { staminaBefore: side.stamina, staminaAfter, injury: null, shieldMatchUsed: false };
  }

  const chanceReduction = side.shieldReduction ?? 0;
  const risk = Math.max(0, hit.risk);
  const chance = Math.min(
    MAX_INJURY_CHANCE,
    injuryChance(staminaAfter, 'standard', tunables, { chanceReduction }) * risk,
  );
  const injury = rollInjuryAtChance(chance, staminaAfter, attackSeed(attackId, role, tunables.version), tunables);
  return {
    staminaBefore: side.stamina,
    staminaAfter,
    injury,
    shieldMatchUsed: chanceReduction > 0 && risk > 0,
  };
}

/**
 * Resolves one attack.
 *
 * - Backfire (roll < backfireChance): the attacker takes the target's damage
 *   and rolls at `targetInjuryRisk`; the target takes nothing.
 * - Otherwise the target loses `targetStaminaDamage` and rolls at
 *   `targetInjuryRisk`, and the attacker loses `attackerStaminaCost` and rolls
 *   at `attackerInjuryRisk`.
 * - A masked attack that backfires also rolls to unmask the attacker.
 */
export function resolveAttack(input: ResolveAttackInput): AttackResult {
  const { attackId, item, masked, tunables } = input;
  const version = tunables.version;

  const backfireRoll = createRng(attackSeed(attackId, 'backfire', version))();
  const backfired = backfireRoll < item.backfireChance;

  const hitTaken: SideHit = { staminaLoss: item.targetStaminaDamage, risk: item.targetInjuryRisk };
  const attackerHit: SideHit = backfired
    ? hitTaken
    : { staminaLoss: item.attackerStaminaCost, risk: item.attackerInjuryRisk };
  const targetHit: SideHit | null = backfired ? null : hitTaken;

  const result: AttackResult = {
    backfired,
    backfireRoll,
    unmasked: false,
    attacker: resolveSide(attackId, 'attacker', input.attacker, attackerHit, tunables),
    target: resolveSide(attackId, 'target', input.target, targetHit, tunables),
  };

  if (masked && backfired) {
    const unmaskRoll = createRng(attackSeed(attackId, 'unmask', version))();
    result.unmaskRoll = unmaskRoll;
    result.unmasked = unmaskRoll < (item.unmaskOnBackfireChance ?? 0);
  }

  return result;
}
