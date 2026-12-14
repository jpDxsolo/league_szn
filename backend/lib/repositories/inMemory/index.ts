import { registerDriver, type Repositories } from '../registry';
import { InMemoryRosterRepository } from './InMemoryRosterRepository';
import { InMemoryCompetitionRepository } from './InMemoryCompetitionRepository';
import { InMemorySeasonRepository } from './InMemorySeasonRepository';
import { InMemoryLeagueOpsRepository } from './InMemoryLeagueOpsRepository';
import { InMemoryContentRepository } from './InMemoryContentRepository';
import { InMemoryUserRepository } from './InMemoryUserRepository';
import {
  InMemoryFactionDirectMessagesRepository,
  InMemoryFactionMessagesRepository,
} from './InMemoryFactionMessagesRepository';
import {
  InMemoryRivalriesRepository,
  InMemoryRivalryMessagesRepository,
  InMemoryRivalryNotesRepository,
} from './InMemoryRivalriesRepository';
import { InMemoryMatchRatingsRepository } from './InMemoryMatchRatingsRepository';
import { InMemoryProgressionRepository } from './InMemoryProgressionRepository';
import { InMemoryLedgerRepository } from './InMemoryLedgerRepository';
import { InMemoryGmInterferenceRepository } from './InMemoryGmInterferenceRepository'; // ECO-09
import { InMemoryInjuriesRepository } from './InMemoryInjuriesRepository'; // INJ-03
import { InMemoryContractsRepository } from './InMemoryContractsRepository';
import { InMemoryInventoryRepository } from './InMemoryInventoryRepository'; // SHOP-01
import { InMemoryNavBadgesRepository } from './InMemoryNavBadgesRepository'; // BDG-01
import { InMemoryUnitOfWork } from './InMemoryUnitOfWork';

export function buildInMemoryRepositories(): Repositories {
  const roster = new InMemoryRosterRepository();
  const competition = new InMemoryCompetitionRepository();
  const season = new InMemorySeasonRepository();
  const leagueOps = new InMemoryLeagueOpsRepository();
  const content = new InMemoryContentRepository();
  const user = new InMemoryUserRepository();
  const factionMessages = new InMemoryFactionMessagesRepository();
  const factionDirectMessages = new InMemoryFactionDirectMessagesRepository();
  const rivalries = new InMemoryRivalriesRepository();
  const rivalryMessages = new InMemoryRivalryMessagesRepository();
  const rivalryNotes = new InMemoryRivalryNotesRepository();
  const matchRatings = new InMemoryMatchRatingsRepository();
  const progression = new InMemoryProgressionRepository();
  const ledger = new InMemoryLedgerRepository();

  // ECO-09
  const gmInterference = new InMemoryGmInterferenceRepository();

  // INJ-03
  const injuries = new InMemoryInjuriesRepository();

  const contracts = new InMemoryContractsRepository();

  // SHOP-01
  const inventory = new InMemoryInventoryRepository();

  // BDG-01
  const navBadges = new InMemoryNavBadgesRepository();

  const runInTransaction: Repositories['runInTransaction'] = async <T>(fn: (tx: import('../unitOfWork').UnitOfWork) => Promise<T>): Promise<T> => {
    const uow = new InMemoryUnitOfWork({
      players: roster.playersStore as unknown as Map<string, Record<string, unknown>>,
      tagTeams: roster.tagTeamsStore as unknown as Map<string, Record<string, unknown>>,
      championships: competition.championshipsStore as unknown as Map<string, Record<string, unknown>>,
      championshipHistory: competition.historyStore as unknown as Array<Record<string, unknown>>,
      challenges: user.challengesStore as unknown as Map<string, Record<string, unknown>>,
      seasonStandings: season.standingsStore as unknown as Array<Record<string, unknown>>,
      matches: competition.matchesStore as unknown as Map<string, Record<string, unknown>>,
      wrestlers: roster.wrestlersStore as unknown as Map<string, Record<string, unknown>>,
      factionMessages: factionMessages.store,
      factionDirectMessages: factionDirectMessages.store,
      rivalries: rivalries.store,
      rivalryMessages: rivalryMessages.store,
      rivalryNotes: rivalryNotes.store,
      matchRatings: matchRatings.store,
      playerProgression: progression.progressionStore,
      progressionEvents: progression.eventsStore,
      divisions: leagueOps.divisions.store as unknown as Map<string, Record<string, unknown>>,
      ledger: ledger.entriesStore,
      ledgerIdempotency: ledger.idempotencyStore,

      // ECO-09
      gmInterference: gmInterference.store,

      // INJ-03
      injuries: injuries.store,

      contracts: contracts.store,

      // SHOP-01
      inventory: inventory.store,
    });
    try {
      const result = await fn(uow);
      await uow.commit();
      return result;
    } catch (err) {
      await uow.rollback();
      throw err;
    }
  };

  return {
    roster,
    competition,
    season,
    leagueOps,
    content,
    user,
    factionMessages,
    factionDirectMessages,
    rivalries,
    rivalryMessages,
    rivalryNotes,
    matchRatings,
    progression,
    ledger,

    // ECO-09
    gmInterference,

    // INJ-03
    injuries,

    contracts,

    // SHOP-01
    inventory,

    // BDG-01
    navBadges,

    runInTransaction,
    clearAllData: async () => {
      const counts: Record<string, { deleted: number; errors: number }> = {};
      const stores: [string, Map<unknown, unknown>][] = [
        ['players', roster.playersStore],
        ['tagTeams', roster.tagTeamsStore],
        ['championships', competition.championshipsStore],
        ['matches', competition.matchesStore],
        ['challenges', user.challengesStore],
      ];
      for (const [key, store] of stores) {
        counts[key] = { deleted: store.size, errors: 0 };
        store.clear();
      }
      competition.historyStore.length = 0;
      season.standingsStore.length = 0;
      return counts;
    },
    exportAllData: async () => {
      const data: Record<string, Record<string, unknown>[]> = {};
      data.players = Array.from(roster.playersStore.values()) as unknown as Record<string, unknown>[];
      data.matches = Array.from(competition.matchesStore.values()) as unknown as Record<string, unknown>[];
      data.championships = Array.from(competition.championshipsStore.values()) as unknown as Record<string, unknown>[];
      data.championshipHistory = competition.historyStore as unknown as Record<string, unknown>[];
      data.challenges = Array.from(user.challengesStore.values()) as unknown as Record<string, unknown>[];
      data.tagTeams = Array.from(roster.tagTeamsStore.values()) as unknown as Record<string, unknown>[];
      return data;
    },
    importAllData: async (importData: Record<string, Record<string, unknown>[]>) => {
      const counts: Record<string, number> = {};
      roster.playersStore.clear();
      competition.matchesStore.clear();
      competition.championshipsStore.clear();
      competition.historyStore.length = 0;
      user.challengesStore.clear();
      roster.tagTeamsStore.clear();
      season.standingsStore.length = 0;

      for (const [key, records] of Object.entries(importData)) {
        counts[key] = records.length;
        if (key === 'players') records.forEach(r => roster.playersStore.set(r.playerId as string, r as any));
        if (key === 'matches') records.forEach(r => competition.matchesStore.set(r.matchId as string, r as any));
        if (key === 'championships') records.forEach(r => competition.championshipsStore.set(r.championshipId as string, r as any));
        if (key === 'championshipHistory') records.forEach(r => competition.historyStore.push(r as any));
        if (key === 'challenges') records.forEach(r => user.challengesStore.set(r.challengeId as string, r as any));
        if (key === 'tagTeams') records.forEach(r => roster.tagTeamsStore.set(r.tagTeamId as string, r as any));
      }
      return counts;
    },
  };
}

registerDriver('memory', buildInMemoryRepositories);

// Export aggregate repos for testing
export { InMemoryRosterRepository } from './InMemoryRosterRepository';
export { InMemoryCompetitionRepository } from './InMemoryCompetitionRepository';
export { InMemorySeasonRepository } from './InMemorySeasonRepository';
export { InMemoryLeagueOpsRepository } from './InMemoryLeagueOpsRepository';
export { InMemoryContentRepository } from './InMemoryContentRepository';
export { InMemoryUserRepository } from './InMemoryUserRepository';
export {
  InMemoryFactionMessagesRepository,
  InMemoryFactionDirectMessagesRepository,
} from './InMemoryFactionMessagesRepository';
export {
  InMemoryRivalriesRepository,
  InMemoryRivalryMessagesRepository,
  InMemoryRivalryNotesRepository,
} from './InMemoryRivalriesRepository';
export { InMemoryMatchRatingsRepository } from './InMemoryMatchRatingsRepository';
export { InMemoryProgressionRepository } from './InMemoryProgressionRepository';
export { InMemoryLedgerRepository } from './InMemoryLedgerRepository';
export { InMemoryGmInterferenceRepository } from './InMemoryGmInterferenceRepository'; // ECO-09
export { InMemoryInjuriesRepository } from './InMemoryInjuriesRepository'; // INJ-03
export { InMemoryUnitOfWork } from './InMemoryUnitOfWork';
export { InMemoryContractsRepository } from './InMemoryContractsRepository';
export { InMemoryInventoryRepository } from './InMemoryInventoryRepository'; // SHOP-01
export { InMemoryNavBadgesRepository } from './InMemoryNavBadgesRepository'; // BDG-01
