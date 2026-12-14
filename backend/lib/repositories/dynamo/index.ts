import { registerDriver, type Repositories } from '../registry';
import { DynamoRosterRepository } from './DynamoRosterRepository';
import { DynamoCompetitionRepository } from './DynamoCompetitionRepository';
import { DynamoSeasonRepository } from './DynamoSeasonRepository';
import { DynamoLeagueOpsRepository } from './DynamoLeagueOpsRepository';
import { DynamoContentRepository } from './DynamoContentRepository';
import { DynamoUserRepository } from './DynamoUserRepository';
import {
  DynamoFactionDirectMessagesRepository,
  DynamoFactionMessagesRepository,
} from './DynamoFactionMessagesRepository';
import {
  DynamoRivalriesRepository,
  DynamoRivalryMessagesRepository,
  DynamoRivalryNotesRepository,
} from './DynamoRivalriesRepository';
import { DynamoMatchRatingsRepository } from './DynamoMatchRatingsRepository';
import { DynamoProgressionRepository } from './DynamoProgressionRepository';
import { DynamoLedgerRepository } from './DynamoLedgerRepository';
import { DynamoGmInterferenceRepository } from './DynamoGmInterferenceRepository'; // ECO-09
import { DynamoInjuriesRepository } from './DynamoInjuriesRepository'; // INJ-03
import { DynamoContractsRepository } from './DynamoContractsRepository';
import { DynamoInventoryRepository } from './DynamoInventoryRepository'; // SHOP-01
import { DynamoNavBadgesRepository } from './DynamoNavBadgesRepository'; // BDG-01
import { createDynamoUnitOfWorkFactory } from './DynamoUnitOfWork';
import { dynamoClearAllData, dynamoExportAllData, dynamoImportAllData } from './adminOps';

registerDriver('dynamo', (): Repositories => ({
  roster: new DynamoRosterRepository(),
  competition: new DynamoCompetitionRepository(),
  season: new DynamoSeasonRepository(),
  leagueOps: new DynamoLeagueOpsRepository(),
  content: new DynamoContentRepository(),
  user: new DynamoUserRepository(),
  factionMessages: new DynamoFactionMessagesRepository(),
  factionDirectMessages: new DynamoFactionDirectMessagesRepository(),
  rivalries: new DynamoRivalriesRepository(),
  rivalryMessages: new DynamoRivalryMessagesRepository(),
  rivalryNotes: new DynamoRivalryNotesRepository(),
  matchRatings: new DynamoMatchRatingsRepository(),
  progression: new DynamoProgressionRepository(),
  ledger: new DynamoLedgerRepository(),

  // ECO-09
  gmInterference: new DynamoGmInterferenceRepository(),

  // INJ-03
  injuries: new DynamoInjuriesRepository(),

  contracts: new DynamoContractsRepository(),

  // SHOP-01
  inventory: new DynamoInventoryRepository(),

  // BDG-01
  navBadges: new DynamoNavBadgesRepository(),

  runInTransaction: createDynamoUnitOfWorkFactory(),
  clearAllData: dynamoClearAllData,
  exportAllData: dynamoExportAllData,
  importAllData: dynamoImportAllData,
}));
