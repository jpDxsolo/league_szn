import { describe, it, expect } from 'vitest';
import { isOfficialResult } from '../matchResultSource';

describe('isOfficialResult', () => {
  it('is false for a match settled by the official sim', () => {
    expect(isOfficialResult({ resultSource: 'simulation' })).toBe(false);
  });

  it('is true for a hand-entered result', () => {
    expect(isOfficialResult({ resultSource: 'manual' })).toBe(true);
  });

  it('is true for a legacy match with no resultSource', () => {
    expect(isOfficialResult({})).toBe(true);
  });
});
