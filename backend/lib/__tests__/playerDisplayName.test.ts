import { describe, it, expect } from 'vitest';
import { FORMER_MEMBER, NEEDS_WRESTLER } from '../needsWrestler';
import { formatWrestlerName, resultDisplayName, wrestlerDisplayName } from '../playerDisplayName';

const rock = {
  name: 'dwayne',
  currentWrestler: 'The Rock',
  alternateWrestler: 'Rocky Maivia',
  nickname: 'The Great One',
  alternateNickname: 'The Blue Chipper',
};

describe('formatWrestlerName', () => {
  it('puts the nickname in quotes before the name', () => {
    expect(formatWrestlerName('The Rock', 'The Great One')).toBe('"The Great One" The Rock');
  });

  it.each([[undefined], [null], [''], ['   ']])('gives the bare name for nickname %j', (nickname) => {
    expect(formatWrestlerName('The Rock', nickname)).toBe('The Rock');
  });

  it('trims both parts', () => {
    expect(formatWrestlerName('  The Rock ', ' The Great One  ')).toBe('"The Great One" The Rock');
  });

  it('shows just the nickname while the wrestler name is blank', () => {
    expect(formatWrestlerName('', 'The Great One')).toBe('"The Great One"');
  });
});

describe('wrestlerDisplayName', () => {
  it('shows the primary wrestler with its nickname by default', () => {
    expect(wrestlerDisplayName(rock)).toBe('"The Great One" The Rock');
  });

  it('shows the primary wrestler alone without a nickname', () => {
    expect(wrestlerDisplayName({ ...rock, nickname: undefined })).toBe('The Rock');
  });

  it('ignores an empty nickname', () => {
    expect(wrestlerDisplayName({ ...rock, nickname: '' })).toBe('The Rock');
  });

  it('shows the alternate wrestler with the alternate nickname', () => {
    expect(wrestlerDisplayName(rock, 'alternate')).toBe('"The Blue Chipper" Rocky Maivia');
  });

  it('shows the alternate wrestler alone without an alternate nickname', () => {
    expect(wrestlerDisplayName({ ...rock, alternateNickname: undefined }, 'alternate')).toBe('Rocky Maivia');
  });

  it('falls back to the primary when there is no alternate', () => {
    expect(wrestlerDisplayName({ ...rock, alternateWrestler: undefined }, 'alternate')).toBe('"The Great One" The Rock');
  });

  it.each([[NEEDS_WRESTLER], ['needs wrestler'], [''], ['  ']])(
    'shows the player name with no nickname for placeholder %j',
    (currentWrestler) => {
      expect(wrestlerDisplayName({ ...rock, currentWrestler })).toBe('dwayne');
    },
  );
});

describe('resultDisplayName', () => {
  it('reads as a former member when the player is gone', () => {
    expect(resultDisplayName(undefined)).toBe(FORMER_MEMBER);
  });

  it('uses the display name for a known player', () => {
    expect(resultDisplayName(rock)).toBe('"The Great One" The Rock');
    expect(resultDisplayName({ ...rock, currentWrestler: NEEDS_WRESTLER })).toBe('dwayne');
  });
});
