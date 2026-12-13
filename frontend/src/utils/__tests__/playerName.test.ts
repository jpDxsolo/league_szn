import { describe, it, expect } from 'vitest';
import { NEEDS_WRESTLER } from '../needsWrestler';
import {
  formatWrestlerName,
  matchWrestlerSlot,
  nameSourcesById,
  wrestlerDisplayName,
  wrestlerNameParts,
} from '../playerName';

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

describe('wrestlerNameParts', () => {
  it('splits the nickname from the name', () => {
    expect(wrestlerNameParts(rock)).toEqual({ nickname: 'The Great One', name: 'The Rock' });
  });

  it('leaves the nickname out when it is empty or the player is on the placeholder', () => {
    expect(wrestlerNameParts({ ...rock, nickname: ' ' })).toEqual({ name: 'The Rock' });
    expect(wrestlerNameParts({ ...rock, currentWrestler: NEEDS_WRESTLER })).toEqual({ name: 'dwayne' });
  });
});

describe('nameSourcesById', () => {
  it('prefers the full player, which has the nickname, over the directory entry', () => {
    const sources = nameSourcesById(
      [{ playerId: 'p1', name: 'dwayne', currentWrestler: 'The Rock' }, { playerId: 'p2', name: 'gone', currentWrestler: null }],
      [{ playerId: 'p1', ...rock }],
    );
    expect(wrestlerDisplayName(sources.get('p1')!)).toBe('"The Great One" The Rock');
    expect(wrestlerDisplayName(sources.get('p2')!)).toBe('gone');
  });

  it('uses the directory alone without a player list', () => {
    const sources = nameSourcesById([{ playerId: 'p1', name: 'dwayne', currentWrestler: 'The Rock' }]);
    expect(wrestlerDisplayName(sources.get('p1')!)).toBe('The Rock');
  });
});

describe('matchWrestlerSlot', () => {
  const match = {
    slots: [
      { playerId: 'p1', wrestlerChoice: 'alternate' as const },
      { playerId: 'p2', wrestlerChoice: 'main' as const },
      { playerId: 'p3' },
    ],
  };

  it('reads the alternate from the slot choice', () => {
    expect(matchWrestlerSlot(match, 'p1')).toBe('alternate');
  });

  it.each([['p2'], ['p3'], ['p4']])('is the primary otherwise (%s)', (playerId) => {
    expect(matchWrestlerSlot(match, playerId)).toBe('primary');
  });

  it('is the primary for a match without slots', () => {
    expect(matchWrestlerSlot({}, 'p1')).toBe('primary');
  });
});
