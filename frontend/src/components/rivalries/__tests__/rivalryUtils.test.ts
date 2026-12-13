import { describe, it, expect } from 'vitest';
import type { Player } from '../../../types';
import type { RivalryParticipant } from '../../../types/rivalry';
import { resolvePlayerFullLabel, resolveWrestlerName, withDirectoryPlayers } from '../rivalryUtils';

const rosterPlayer: Player = {
  playerId: 'p1',
  name: 'Adam',
  currentWrestler: 'Edge',
  imageUrl: 'edge.png',
  wins: 3,
  losses: 1,
  draws: 0,
  createdAt: '',
  updatedAt: '',
};

const directory = [
  { playerId: 'p1', name: 'Adam', currentWrestler: 'Edge' },
  { playerId: 'p2', name: 'Hidden Person', currentWrestler: null },
];

describe('withDirectoryPlayers', () => {
  it('keeps the full roster record over the directory entry', () => {
    const [first] = withDirectoryPlayers([rosterPlayer], directory);

    expect(first).toBe(rosterPlayer);
  });

  it('adds a hidden participant so they read as a name, not an id', () => {
    const players = withDirectoryPlayers([rosterPlayer], directory);
    const hidden = players.find((player) => player.playerId === 'p2');
    const participant = { playerId: 'p2' } as RivalryParticipant;

    expect(resolveWrestlerName(participant, hidden)).toBe('Hidden Person');
    expect(resolvePlayerFullLabel(hidden, 'p2')).toContain('Hidden Person');
  });

  it('leaves the roster alone when the directory is unavailable', () => {
    expect(withDirectoryPlayers([rosterPlayer], [])).toEqual([rosterPlayer]);
  });
});

describe('resolveWrestlerName (NICK-05)', () => {
  const nicknamed: Player = {
    ...rosterPlayer,
    nickname: 'Rated R',
    alternateWrestler: 'Christian',
    alternateNickname: 'Captain Charisma',
  };

  it('puts the primary nickname in front', () => {
    const participant = { playerId: 'p1', wrestlerVariant: 'primary' } as RivalryParticipant;

    expect(resolveWrestlerName(participant, nicknamed)).toBe('"Rated R" Edge');
    expect(resolvePlayerFullLabel(nicknamed, 'p1')).toBe('"Rated R" Edge (Adam)');
  });

  it('names the alternate with its own nickname when the participant chose it', () => {
    const participant = { playerId: 'p1', wrestlerVariant: 'alternate' } as RivalryParticipant;

    expect(resolveWrestlerName(participant, nicknamed)).toBe('"Captain Charisma" Christian');
  });

  it('falls back to the player name for a player with no wrestler, never the placeholder or a nickname', () => {
    const noWrestler: Player = { ...rosterPlayer, currentWrestler: 'Needs Wrestler', nickname: 'Unused' };
    const participant = { playerId: 'p1' } as RivalryParticipant;

    expect(resolveWrestlerName(participant, noWrestler)).toBe('Adam');
    const label = resolvePlayerFullLabel(noWrestler, 'p1');
    expect(label).toMatch(/^Adam/);
    expect(label).not.toContain('Needs Wrestler');
    expect(label).not.toContain('Unused');
  });
});
