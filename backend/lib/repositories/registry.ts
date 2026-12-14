import type { RosterRepository } from './RosterRepository';
import type { CompetitionRepository } from './CompetitionRepository';
import type { SeasonRepository } from './SeasonRepository';
import type { LeagueOpsRepository } from './LeagueOpsRepository';
import type { ContentRepository } from './ContentRepository';
import type { UserRepository } from './UserRepository';
import type {
  FactionMessagesRepository,
  FactionDirectMessagesRepository,
} from './factionMessages';
import type {
  RivalriesRepository,
  RivalryMessagesRepository,
  RivalryNotesRepository,
} from './rivalries';
import type { MatchRatingsRepository } from './matchRatings';
import type { ProgressionRepository } from './progression';
import type { LedgerRepository } from './ledger';
import type { GmInterferenceRepository } from './gmInterference'; // ECO-09
import type { InjuriesRepository } from './injuries'; // INJ-03
import type { ContractsRepository } from './contracts';
import type { InventoryRepository } from './inventory'; // SHOP-01
import type { NavBadgesRepository } from './navBadges'; // BDG-01
import type { UnitOfWorkFactory } from './unitOfWork';

export interface Repositories {
  roster: RosterRepository;
  competition: CompetitionRepository;
  season: SeasonRepository;
  leagueOps: LeagueOpsRepository;
  content: ContentRepository;
  user: UserRepository;
  factionMessages: FactionMessagesRepository;
  factionDirectMessages: FactionDirectMessagesRepository;
  rivalries: RivalriesRepository;
  rivalryMessages: RivalryMessagesRepository;
  rivalryNotes: RivalryNotesRepository;
  matchRatings: MatchRatingsRepository;
  progression: ProgressionRepository;
  ledger: LedgerRepository;

  // ECO-09
  gmInterference: GmInterferenceRepository;

  // INJ-03
  injuries: InjuriesRepository;

  contracts: ContractsRepository;

  // SHOP-01
  inventory: InventoryRepository;

  // BDG-01
  navBadges: NavBadgesRepository;

  runInTransaction: UnitOfWorkFactory;

  // Admin bulk operations
  clearAllData(): Promise<Record<string, { deleted: number; errors: number }>>;
  exportAllData(): Promise<Record<string, Record<string, unknown>[]>>;
  importAllData(data: Record<string, Record<string, unknown>[]>): Promise<Record<string, number>>;
}

type RepositoriesFactory = () => Repositories;

const drivers: Record<string, RepositoriesFactory> = {};

export function registerDriver(name: string, factory: RepositoriesFactory): void {
  drivers[name] = factory;
}

let cached: Repositories | undefined;

export function getRepositories(): Repositories {
  if (cached) return cached;

  const driverName = process.env.DB_DRIVER || 'dynamo';
  const factory = drivers[driverName];
  if (!factory) {
    throw new Error(
      `No repository driver registered for DB_DRIVER="${driverName}". ` +
        `Registered drivers: [${Object.keys(drivers).join(', ') || 'none'}]`,
    );
  }

  cached = factory();
  return cached;
}

export function setRepositoriesForTesting(repos: Repositories): void {
  cached = repos;
}

export function resetRepositoriesForTesting(): void {
  cached = undefined;
}
