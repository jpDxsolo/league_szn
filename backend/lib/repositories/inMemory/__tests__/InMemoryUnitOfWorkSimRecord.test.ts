import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryUnitOfWork } from '../InMemoryUnitOfWork';
import { ConcurrencyError } from '../../errors';

// SREC-01: the sim record counters.

type Stores = ConstructorParameters<typeof InMemoryUnitOfWork>[0];

function makeStores(): Stores {
  return {
    players: new Map(),
    tagTeams: new Map(),
    championships: new Map(),
    championshipHistory: [],
    challenges: new Map(),
    seasonStandings: [],
    matches: new Map(),
    wrestlers: new Map(),
    factionMessages: [],
    factionDirectMessages: [],
    rivalries: new Map(),
    rivalryMessages: [],
    rivalryNotes: [],
    matchRatings: new Map(),
    playerProgression: new Map(),
    progressionEvents: [],
  };
}

describe('InMemoryUnitOfWork sim record', () => {
  let stores: Stores;

  beforeEach(() => {
    stores = makeStores();
    stores.players.set('p1', { playerId: 'p1', wins: 3, losses: 1, draws: 0 });
  });

  it('adds to the sim counters and leaves the official record alone', async () => {
    const uow = new InMemoryUnitOfWork(stores);
    uow.incrementPlayerSimRecord('p1', { wins: 1 });
    uow.incrementPlayerSimRecord('p1', { draws: 1 });
    await uow.commit();

    expect(stores.players.get('p1')).toMatchObject({ wins: 3, losses: 1, draws: 0, simWins: 1, simDraws: 1 });
    expect(stores.players.get('p1')!.simLosses).toBeUndefined();
  });

  it('fails a sim increment for a missing player', async () => {
    const uow = new InMemoryUnitOfWork(stores);
    uow.incrementPlayerSimRecord('gone', { wins: 1 });
    await expect(uow.commit()).rejects.toBeInstanceOf(ConcurrencyError);
  });

  it('creates a season standing with an official 0-0-0 record and counts the sim result', async () => {
    const uow = new InMemoryUnitOfWork(stores);
    uow.incrementSimStanding('s1', 'p1', { losses: 1 });
    await uow.commit();

    expect(stores.seasonStandings).toHaveLength(1);
    expect(stores.seasonStandings[0]).toMatchObject({
      seasonId: 's1', playerId: 'p1', wins: 0, losses: 0, draws: 0, simLosses: 1,
    });
  });

  it('decrements an existing sim standing', async () => {
    stores.seasonStandings.push({ seasonId: 's1', playerId: 'p1', wins: 2, losses: 0, draws: 0, simWins: 2 });
    const uow = new InMemoryUnitOfWork(stores);
    uow.incrementSimStanding('s1', 'p1', { wins: -1 });
    await uow.commit();

    expect(stores.seasonStandings[0]).toMatchObject({ wins: 2, simWins: 1 });
  });
});
