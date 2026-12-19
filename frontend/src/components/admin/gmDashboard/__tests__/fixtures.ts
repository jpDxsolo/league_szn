import type {
  GmDashboardOffer,
  GmDashboardPlayer,
  GmDashboardResponse,
} from '../../../../types/gmDashboard';

export function player(playerId: string, name: string, currentWrestler: string | null = null): GmDashboardPlayer {
  return { playerId, name, currentWrestler };
}

export function offer(overrides: Partial<GmDashboardOffer> = {}): GmDashboardOffer {
  return {
    contractId: 'c-1',
    negotiationId: 'n-1',
    type: 'season',
    perMatchPay: 100,
    weeklySalary: 50,
    winBonus: 25,
    player: player('p1', 'Rock', 'The Rock'),
    offeredAt: '2026-12-15T12:00:00.000Z',
    offerExpiresAt: '2026-12-20T12:00:00.000Z',
    expiresSoon: false,
    round: 0,
    ...overrides,
  };
}

/** A dashboard with every section loaded and empty. */
export function emptyDashboard(overrides: Partial<GmDashboardResponse> = {}): GmDashboardResponse {
  return {
    generatedAt: '2026-12-18T10:30:00.000Z',
    contracts: { waitingOnGm: [], waitingOnPlayer: [], expiringSoon: [], recentlyEnded: [] },
    unavailable: { injured: [], suspended: [] },
    freeAgents: { seasonId: 's1', players: [] },
    queues: [],
    matchDay: { overdue: [], nextEvent: null },
    ...overrides,
  };
}
