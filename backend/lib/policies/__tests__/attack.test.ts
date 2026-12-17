import { describe, it, expect } from 'vitest';
import {
  attackSeed,
  resolveAttack,
  type AttackRollSettings,
  type AttackSideInput,
  type ResolveAttackInput,
} from '../attack';
import { MAX_INJURY_CHANCE, injuryChance, rollInjury, rollSeed } from '../fatigue';
import { DEFAULT_INJURY_TUNABLES, type InjuryTunables } from '../fatigueDefaults';

function tunables(overrides: Partial<InjuryTunables> = {}): InjuryTunables {
  return { ...structuredClone(DEFAULT_INJURY_TUNABLES), ...overrides };
}

/** The ATK-01 attack defaults, with no backfire unless a test asks for one. */
function item(overrides: Partial<AttackRollSettings> = {}): AttackRollSettings {
  return {
    targetStaminaDamage: 25,
    attackerStaminaCost: 10,
    targetInjuryRisk: 1.5,
    attackerInjuryRisk: 0.5,
    backfireChance: 0,
    ...overrides,
  };
}

function side(overrides: Partial<AttackSideInput> = {}): AttackSideInput {
  return { stamina: 100, injured: false, ...overrides };
}

function attack(overrides: Partial<ResolveAttackInput> = {}): ResolveAttackInput {
  return {
    attackId: 'atk-1',
    item: item(),
    masked: false,
    attacker: side(),
    target: side(),
    tunables: tunables(),
    ...overrides,
  };
}

/** Every band at chance 1, so injuryChance is MAX_INJURY_CHANCE before any risk. */
const alwaysHurt = tunables({ injuryChanceBands: [{ minStamina: 0, chance: 1 }] });

describe('attackSeed', () => {
  it('is stable and differs by attack, role and version', () => {
    expect(attackSeed('atk-1', 'target', 3)).toBe(attackSeed('atk-1', 'target', 3));
    const seeds = new Set([
      attackSeed('atk-1', 'target', 3),
      attackSeed('atk-2', 'target', 3),
      attackSeed('atk-1', 'attacker', 3),
      attackSeed('atk-1', 'backfire', 3),
      attackSeed('atk-1', 'unmask', 3),
      attackSeed('atk-1', 'target', 4),
    ]);
    expect(seeds.size).toBe(6);
    expect(Number.isInteger(attackSeed('atk-1', 'target', 3))).toBe(true);
  });

  it('never matches the match injury seed for the same ids', () => {
    expect(attackSeed('x', 'target', 0)).not.toBe(rollSeed('x', 'target', 0));
  });
});

describe('resolveAttack', () => {
  it('gives the same result for the same attack', () => {
    const input = attack({ item: item({ backfireChance: 0.5, unmaskOnBackfireChance: 0.5 }), masked: true, tunables: alwaysHurt });
    expect(resolveAttack(input)).toEqual(resolveAttack(structuredClone(input)));
  });

  it('changes the rolls when the tunables version changes', () => {
    const a = resolveAttack(attack({ tunables: tunables({ version: 1 }) }));
    const b = resolveAttack(attack({ tunables: tunables({ version: 2 }) }));
    expect(a.backfireRoll).not.toBe(b.backfireRoll);
    expect(a.target.injury?.roll).not.toBe(b.target.injury?.roll);
  });

  it('hits both sides when it does not backfire', () => {
    const result = resolveAttack(attack({ attacker: side({ stamina: 80 }), target: side({ stamina: 90 }) }));
    expect(result.backfired).toBe(false);
    expect(result.target).toMatchObject({ staminaBefore: 90, staminaAfter: 65, shieldMatchUsed: false });
    expect(result.attacker).toMatchObject({ staminaBefore: 80, staminaAfter: 70, shieldMatchUsed: false });
    // 65 → band 0.03 × target risk 1.5; 70 → band 0.01 × attacker risk 0.5
    expect(result.target.injury?.chance).toBeCloseTo(0.045);
    expect(result.attacker.injury?.chance).toBeCloseTo(0.005);
    expect(result.unmasked).toBe(false);
    expect(result.unmaskRoll).toBeUndefined();
  });

  it('swaps the damage on a backfire: the attacker takes the hit, the target takes nothing', () => {
    const result = resolveAttack(attack({ item: item({ backfireChance: 1 }), target: side({ stamina: 60 }) }));
    expect(result.backfired).toBe(true);
    expect(result.attacker.staminaAfter).toBe(75);
    // 75 → band 0.01 × target risk 1.5, not the attacker's 0.5
    expect(result.attacker.injury?.chance).toBeCloseTo(0.015);
    expect(result.target).toEqual({ staminaBefore: 60, staminaAfter: 60, injury: null, shieldMatchUsed: false });
  });

  it('backfires exactly when the backfire roll is under the chance', () => {
    const roll = resolveAttack(attack()).backfireRoll;
    expect(resolveAttack(attack({ item: item({ backfireChance: roll }) })).backfired).toBe(false);
    expect(resolveAttack(attack({ item: item({ backfireChance: roll + 1e-9 }) })).backfired).toBe(true);
  });

  it('never injures at risk 0', () => {
    const zero = item({ targetInjuryRisk: 0, attackerInjuryRisk: 0 });
    for (let index = 0; index < 50; index += 1) {
      const result = resolveAttack(attack({ attackId: `atk-${index}`, item: zero, tunables: alwaysHurt }));
      expect(result.target.injury).toMatchObject({ chance: 0, injured: false });
      expect(result.attacker.injury).toMatchObject({ chance: 0, injured: false });
    }
  });

  it('caps the chance at MAX_INJURY_CHANCE at risk 5, even near the cap', () => {
    const nearCap = tunables({ injuryChanceBands: [{ minStamina: 0, chance: 0.2 }] });
    const result = resolveAttack(attack({ item: item({ targetInjuryRisk: 5, attackerInjuryRisk: 5 }), tunables: nearCap }));
    // 0.2 × 5 = 1, capped
    expect(result.target.injury?.chance).toBe(MAX_INJURY_CHANCE);
    expect(result.attacker.injury?.chance).toBe(MAX_INJURY_CHANCE);
  });

  it('halves the chance for the side holding a half shield and reports the shield match', () => {
    const plain = resolveAttack(attack());
    const shielded = resolveAttack(attack({ target: side({ shieldReduction: 0.5 }) }));
    const plainChance = plain.target.injury?.chance ?? 0;
    expect(plainChance).toBeGreaterThan(0);
    expect(shielded.target.injury?.chance).toBeCloseTo(plainChance / 2);
    expect(shielded.target.shieldMatchUsed).toBe(true);
    // the shield changes the chance, never the roll; the other side is untouched
    expect(shielded.target.injury?.roll).toBe(plain.target.injury?.roll);
    expect(shielded.attacker).toEqual(plain.attacker);
  });

  it("uses the attacker's shield when the attack backfires on them", () => {
    const result = resolveAttack(attack({ item: item({ backfireChance: 1 }), attacker: side({ shieldReduction: 0.5 }) }));
    expect(result.attacker.injury?.chance).toBeCloseTo(injuryChance(75, 'standard', tunables()) * 1.5 * 0.5);
    expect(result.attacker.shieldMatchUsed).toBe(true);
  });

  it('does not use a shield match when there is no risk or no roll', () => {
    const noRisk = resolveAttack(attack({ item: item({ targetInjuryRisk: 0 }), target: side({ shieldReduction: 0.5 }) }));
    expect(noRisk.target.shieldMatchUsed).toBe(false);
    const missed = resolveAttack(attack({ item: item({ backfireChance: 1 }), target: side({ shieldReduction: 0.5 }) }));
    expect(missed.target.shieldMatchUsed).toBe(false);
  });

  it('never rolls for a side that is already injured, but still takes its stamina', () => {
    const result = resolveAttack(attack({ attacker: side({ injured: true, shieldReduction: 0.5 }), tunables: alwaysHurt }));
    expect(result.attacker).toEqual({ staminaBefore: 100, staminaAfter: 90, injury: null, shieldMatchUsed: false });
    expect(result.target.injury).not.toBeNull();
  });

  it('draws severity and weeks from the attack seed', () => {
    const risky = item({ targetInjuryRisk: 5 });
    let found = false;
    for (let index = 0; index < 50 && !found; index += 1) {
      const attackId = `atk-${index}`;
      const injury = resolveAttack(attack({ attackId, item: risky, tunables: alwaysHurt })).target.injury;
      if (!injury?.injured) continue;
      found = true;
      // At the cap, the same seed through rollInjury lands the same severity and weeks.
      const expected = rollInjury(75, 'standard', attackSeed(attackId, 'target', 0), alwaysHurt);
      expect(injury).toEqual(expected);
      expect(injury.severity).toBeDefined();
      expect(injury.weeks).toBeGreaterThanOrEqual(1);
    }
    expect(found).toBe(true);
  });

  it('only rolls to unmask on a masked backfire', () => {
    const sure = item({ backfireChance: 1, unmaskOnBackfireChance: 1 });
    const maskedBackfire = resolveAttack(attack({ item: sure, masked: true }));
    expect(maskedBackfire.unmasked).toBe(true);
    expect(maskedBackfire.unmaskRoll).toEqual(expect.any(Number));

    const unmaskedBackfire = resolveAttack(attack({ item: sure, masked: false }));
    expect(unmaskedBackfire).toMatchObject({ backfired: true, unmasked: false });
    expect(unmaskedBackfire.unmaskRoll).toBeUndefined();

    const maskedLanded = resolveAttack(attack({ item: item({ backfireChance: 0, unmaskOnBackfireChance: 1 }), masked: true }));
    expect(maskedLanded).toMatchObject({ backfired: false, unmasked: false });
    expect(maskedLanded.unmaskRoll).toBeUndefined();
  });

  it('unmasks exactly when the unmask roll is under the chance, and never without one', () => {
    const roll = resolveAttack(attack({ item: item({ backfireChance: 1 }), masked: true })).unmaskRoll ?? 0;
    const at = (chance?: number) =>
      resolveAttack(attack({ item: item({ backfireChance: 1, unmaskOnBackfireChance: chance }), masked: true })).unmasked;
    expect(at(roll)).toBe(false);
    expect(at(roll + 1e-9)).toBe(true);
    expect(at(0)).toBe(false);
    expect(at(undefined)).toBe(false);
  });

  it('never takes stamina below 0', () => {
    const big = item({ targetStaminaDamage: 80, attackerStaminaCost: 50 });
    const landed = resolveAttack(attack({ item: big, attacker: side({ stamina: 20 }), target: side({ stamina: 30 }) }));
    expect(landed.target.staminaAfter).toBe(0);
    expect(landed.attacker.staminaAfter).toBe(0);
    const backfired = resolveAttack(attack({ item: { ...big, backfireChance: 1 }, attacker: side({ stamina: 10 }) }));
    expect(backfired.attacker.staminaAfter).toBe(0);
  });
});
