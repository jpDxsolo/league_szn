import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { APIGatewayProxyEvent, APIGatewayProxyResult, Context, Callback } from 'aws-lambda';

const mocks = vi.hoisted(() => ({
  playersList: vi.fn(),
  championshipsList: vi.fn(),
  listAllHistory: vi.fn(),
  eventsListByStatus: vi.fn(),
  matchesFindById: vi.fn(),
  rivalriesListByStatus: vi.fn(),
  announcementsListActive: vi.fn(),
  listTracks: vi.fn(),
  listByTrack: vi.fn(),
  tickerMessagesListActive: vi.fn(),
  getFeatures: vi.fn(),
  getTickerSettings: vi.fn(),
}));

vi.mock('../../../lib/repositories', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/repositories')>()),
  getRepositories: () => ({
    competition: {
      championships: { list: mocks.championshipsList, listAllHistory: mocks.listAllHistory },
      matches: { findById: mocks.matchesFindById },
    },
    roster: { players: { listWithDeleted: mocks.playersList } },
    leagueOps: { events: { listByStatus: mocks.eventsListByStatus } },
    content: {
      announcements: { listActive: mocks.announcementsListActive },
      tickerMessages: { listActive: mocks.tickerMessagesListActive },
    },
    user: { siteConfig: { getFeatures: mocks.getFeatures, getTickerSettings: mocks.getTickerSettings } },
    rivalries: { listByStatus: mocks.rivalriesListByStatus },
    progression: { listTracks: mocks.listTracks, listByTrack: mocks.listByTrack },
  }),
}));

import { DEFAULT_FEATURES, DEFAULT_TICKER_SETTINGS } from '../../../lib/repositories';
import { handler as getTicker, TICKER_CACHE_SECONDS } from '../getTicker';
import { handler as dashboardRouter } from '../handler';

const ctx = {} as Context;
const cb: Callback = () => {};

async function callTicker(): Promise<APIGatewayProxyResult> {
  return (await getTicker({} as APIGatewayProxyEvent, ctx, cb)) as APIGatewayProxyResult;
}

describe('getTicker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-16T18:00:00.000Z'));
    mocks.playersList.mockResolvedValue([]);
    mocks.championshipsList.mockResolvedValue([]);
    mocks.listAllHistory.mockResolvedValue([]);
    mocks.eventsListByStatus.mockResolvedValue([]);
    mocks.matchesFindById.mockResolvedValue(null);
    mocks.rivalriesListByStatus.mockResolvedValue({ items: [] });
    mocks.announcementsListActive.mockResolvedValue([]);
    mocks.listTracks.mockResolvedValue([]);
    mocks.listByTrack.mockResolvedValue([]);
    mocks.tickerMessagesListActive.mockResolvedValue([]);
    mocks.getFeatures.mockResolvedValue({ ...DEFAULT_FEATURES });
    mocks.getTickerSettings.mockResolvedValue({ ...DEFAULT_TICKER_SETTINGS });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns no segments for an empty league, with cache headers', async () => {
    const result = await callTicker();
    expect(result.statusCode).toBe(200);
    expect(result.headers?.['Cache-Control']).toBe(`public, max-age=${TICKER_CACHE_SECONDS}`);
    expect(JSON.parse(result.body)).toEqual({ segments: [], generatedAt: '2026-11-16T18:00:00.000Z' });
  });

  it('builds segments from league data, in priority order', async () => {
    mocks.playersList.mockResolvedValue([
      { playerId: 'p1', name: 'Pat', currentWrestler: 'Cena' },
      { playerId: 'p2', name: 'Sam', currentWrestler: 'Rock' },
      { playerId: 'hidden', name: 'Hid', currentWrestler: '' },
    ]);
    mocks.championshipsList.mockResolvedValue([
      { championshipId: 'c1', name: 'World', type: 'singles', currentChampion: 'p1' },
    ]);
    mocks.listAllHistory.mockResolvedValue([
      { championshipId: 'c1', wonDate: '2026-11-14T00:00:00.000Z', champion: 'p1' },
    ]);
    mocks.eventsListByStatus.mockImplementation(async (status: string) => {
      if (status === 'upcoming') return [{ eventId: 'e1', name: 'Raw', eventType: 'weekly', date: '2026-11-16', status: 'upcoming', matchCards: [] }];
      if (status === 'completed') {
        return [{
          eventId: 'e0', name: 'Mania', eventType: 'ppv', date: '2026-11-10', status: 'completed',
          matchCards: [{ position: 1, matchId: 'm1', designation: 'main-event' }],
        }];
      }
      return [];
    });
    mocks.matchesFindById.mockResolvedValue({
      matchId: 'm1', status: 'completed', participants: ['p1', 'p2'], winners: ['p1'], losers: ['p2'],
    });
    mocks.rivalriesListByStatus.mockResolvedValue({
      items: [
        { rivalryId: 'r1', title: 'Cena vs Rock', heat: 'hot', status: 'active', participants: [{ playerId: 'p1' }, { playerId: 'p2' }] },
        { rivalryId: 'r2', title: 'Secret feud', heat: 'scorching', status: 'active', participants: [{ playerId: 'hidden' }] },
      ],
    });
    mocks.announcementsListActive.mockResolvedValue([{ announcementId: 'a1', title: 'Big news' }]);
    mocks.listTracks.mockImplementation(async ({ kind }: { kind: string }) => (kind === 'callup' ? [{ trackId: 't1' }] : []));
    mocks.listByTrack.mockResolvedValue([
      { playerId: 'p2', trackId: 't1', consideration: { markedAt: '2026-11-15T00:00:00.000Z' } },
      { playerId: 'hidden', trackId: 't1', consideration: { markedAt: '2026-11-14T00:00:00.000Z' } },
    ]);

    const body = JSON.parse((await callTicker()).body);
    const byKey = Object.fromEntries(body.segments.map((segment: { key: string }) => [segment.key, segment]));

    expect(body.segments.map((segment: { key: string }) => segment.key)).toEqual([
      'tonight', 'newChampions', 'potentialCallups', 'hotRivalries', 'news', 'champions', 'latestResults',
    ]);
    expect(mocks.listTracks).toHaveBeenCalledWith({ kind: 'callup', isActive: true });
    expect(byKey.potentialCallups.items).toEqual([{ text: 'Rock', href: '/player/p2' }]);
    expect(byKey.hotRivalries.items).toEqual([{ text: 'Cena vs Rock', href: '/rivalries/r1' }]);
    expect(byKey.newChampions.items[0].text).toBe('Cena · World');
    expect(byKey.latestResults.items.map((item: { text: string }) => item.text)).toEqual(['Mania', 'Cena def. Rock']);
  });

  it('names champions and results with their nickname, and a Needs Wrestler player by their own name (NICK-04)', async () => {
    mocks.playersList.mockResolvedValue([
      { playerId: 'p1', name: 'Dwayne', currentWrestler: 'The Rock', nickname: 'The Great One' },
      { playerId: 'p2', name: 'Rookie Ron', currentWrestler: 'Needs Wrestler', nickname: 'The Kid' },
    ]);
    mocks.championshipsList.mockResolvedValue([
      { championshipId: 'c1', name: 'World', type: 'singles', currentChampion: 'p1' },
      { championshipId: 'c2', name: 'Rookie', type: 'singles', currentChampion: 'p2' },
    ]);
    mocks.eventsListByStatus.mockImplementation(async (status: string) => (status === 'completed'
      ? [{
          eventId: 'e0', name: 'Mania', eventType: 'ppv', date: '2026-11-10', status: 'completed',
          matchCards: [{ position: 1, matchId: 'm1', designation: 'main-event' }],
        }]
      : []));
    mocks.matchesFindById.mockResolvedValue({
      matchId: 'm1', status: 'completed', participants: ['p1', 'p2'], winners: ['p1'], losers: ['p2'],
    });

    const body = JSON.parse((await callTicker()).body);
    const byKey = Object.fromEntries(body.segments.map((segment: { key: string }) => [segment.key, segment]));

    expect(byKey.champions.items.map((item: { text: string }) => item.text)).toEqual([
      '"The Great One" The Rock · World',
      'Rookie Ron · Rookie',
    ]);
    expect(byKey.latestResults.items.map((item: { text: string }) => item.text)).toEqual([
      'Mania', '"The Great One" The Rock def. Rookie Ron',
    ]);
  });

  it('fills promotion watch from active promotion marks and never reads relegation marks', async () => {
    mocks.playersList.mockResolvedValue([
      { playerId: 'p1', name: 'Pat', currentWrestler: 'Cena' },
      { playerId: 'p2', name: 'Sam', currentWrestler: 'Rock' },
      { playerId: 'gone', name: 'Gone', currentWrestler: 'Ghost', deletedAt: '2026-11-01T00:00:00.000Z' },
    ]);
    mocks.listTracks.mockImplementation(async ({ kind }: { kind: string }) => [{ trackId: `t-${kind}`, kind }]);
    mocks.listByTrack.mockImplementation(async (trackId: string) => {
      if (trackId === 't-promotion') {
        return [
          { playerId: 'p1', trackId, consideration: { markedAt: '2026-11-15T00:00:00.000Z' } },
          { playerId: 'gone', trackId, consideration: { markedAt: '2026-11-14T00:00:00.000Z' } },
          { playerId: 'p2', trackId },
        ];
      }
      if (trackId === 't-relegation') {
        return [{ playerId: 'p2', trackId, consideration: { markedAt: '2026-11-15T00:00:00.000Z' } }];
      }
      return [];
    });
    mocks.getTickerSettings.mockResolvedValue({ ...DEFAULT_TICKER_SETTINGS, publicRelegationWatch: true });

    const body = JSON.parse((await callTicker()).body);

    expect(body.segments.map((segment: { key: string }) => segment.key)).toEqual(['promotionWatch']);
    expect(body.segments[0].items).toEqual([{ text: 'Cena', href: '/player/p1' }]);
    expect(mocks.listTracks).toHaveBeenCalledWith({ kind: 'promotion', isActive: true });
    expect(mocks.listTracks).not.toHaveBeenCalledWith({ kind: 'relegation', isActive: true });
  });

  it('leaves promotion watch out when the admin turned that segment off', async () => {
    mocks.playersList.mockResolvedValue([{ playerId: 'p1', name: 'Pat', currentWrestler: 'Cena' }]);
    mocks.listTracks.mockImplementation(async ({ kind }: { kind: string }) => (kind === 'promotion' ? [{ trackId: 't-p' }] : []));
    mocks.listByTrack.mockResolvedValue([{ playerId: 'p1', trackId: 't-p', consideration: { markedAt: '2026-11-15T00:00:00.000Z' } }]);
    mocks.getTickerSettings.mockResolvedValue({
      ...DEFAULT_TICKER_SETTINGS,
      enabledSegments: DEFAULT_TICKER_SETTINGS.enabledSegments.filter((key) => key !== 'promotionWatch'),
    });

    expect(JSON.parse((await callTicker()).body).segments).toEqual([]);
  });

  it('still answers when one source fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.rivalriesListByStatus.mockRejectedValue(new Error('boom'));
    mocks.announcementsListActive.mockResolvedValue([{ announcementId: 'a1', title: 'Big news' }]);

    const result = await callTicker();
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body).segments.map((segment: { key: string }) => segment.key)).toEqual(['news']);
  });

  it('turns live GM messages into pinned and custom segments', async () => {
    mocks.tickerMessagesListActive.mockResolvedValue([
      { messageId: 'm1', text: 'Draft night!', href: '/events', pinned: true },
      { messageId: 'm2', text: 'Welcome rookies', pinned: false },
    ]);

    const body = JSON.parse((await callTicker()).body);

    expect(mocks.tickerMessagesListActive).toHaveBeenCalledWith(new Date('2026-11-16T18:00:00.000Z'));
    expect(body.segments.map((segment: { key: string; items: unknown[] }) => [segment.key, segment.items])).toEqual([
      ['pinned', [{ text: 'Draft night!', href: '/events' }]],
      ['custom', [{ text: 'Welcome rookies' }]],
    ]);
  });

  it('leaves out segments the admin turned off', async () => {
    mocks.tickerMessagesListActive.mockResolvedValue([{ messageId: 'm1', text: 'Hi', pinned: true }]);
    mocks.announcementsListActive.mockResolvedValue([{ announcementId: 'a1', title: 'Big news' }]);
    mocks.getTickerSettings.mockResolvedValue({ ...DEFAULT_TICKER_SETTINGS, enabledSegments: ['news'] });

    const body = JSON.parse((await callTicker()).body);

    expect(body.segments.map((segment: { key: string }) => segment.key)).toEqual(['news']);
  });

  it('answers with no segments when the ticker feature is off', async () => {
    mocks.getFeatures.mockResolvedValue({ ...DEFAULT_FEATURES, ticker: false });
    mocks.announcementsListActive.mockResolvedValue([{ announcementId: 'a1', title: 'Big news' }]);

    const result = await callTicker();

    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body).segments).toEqual([]);
    expect(mocks.announcementsListActive).not.toHaveBeenCalled();
  });

  it('falls back to showing everything when the settings cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.getFeatures.mockRejectedValue(new Error('boom'));
    mocks.getTickerSettings.mockRejectedValue(new Error('boom'));
    mocks.announcementsListActive.mockResolvedValue([{ announcementId: 'a1', title: 'Big news' }]);

    const body = JSON.parse((await callTicker()).body);

    expect(body.segments.map((segment: { key: string }) => segment.key)).toEqual(['news']);
  });

  it('is routed at GET /ticker on the dashboard Lambda', async () => {
    const event = {
      httpMethod: 'GET', resource: '/ticker', path: '/ticker', headers: {}, requestContext: {},
    } as unknown as APIGatewayProxyEvent;
    const result = (await dashboardRouter(event, ctx, cb)) as APIGatewayProxyResult;
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).toHaveProperty('segments');
  });
});
