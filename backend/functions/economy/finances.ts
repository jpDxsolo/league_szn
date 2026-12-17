import { APIGatewayProxyHandler } from 'aws-lambda';
import { requireRole } from '../../lib/auth';
import { lastMatchDates } from '../../lib/lastMatchDates';
import { isNeedsWrestler } from '../../lib/needsWrestler';
import { wrestlerDisplayName } from '../../lib/playerDisplayName';
import { getRepositories } from '../../lib/repositories';
import {
  clampLedgerPageSize,
  LEDGER_ENTRY_KINDS,
  type LedgerEntry,
  type LedgerEntryKind,
} from '../../lib/repositories/ledger';
import { badRequest, serverError, success } from '../../lib/response';

/** One row of the staff balances table. */
export interface PlayerBalanceRow {
  playerId: string;
  name: string;
  currentWrestler: string;
  /** NICK-05d: left out when unset, and only sent with a real wrestler. */
  nickname?: string;
  imageUrl?: string;
  balance: number;
  /** Deactivated players keep their balance; staff can hide them. */
  deactivated: boolean;
  /** Date of the player's latest completed match; absent when they have none. */
  lastMatchDate?: string;
}

export interface BalancesResult {
  players: PlayerBalanceRow[];
  /** Sum of every listed balance. */
  total: number;
}

export interface LedgerFeedEntry extends LedgerEntry {
  /**
   * Display name at read time, with the nickname (NICK-04); a player without a
   * wrestler shows their own name. Deleted players keep theirs.
   */
  playerName: string;
}

export interface LedgerFeedResult {
  items: LedgerFeedEntry[];
  /** Pass back as `cursor` for older entries. Absent on the last page. */
  nextCursor?: string;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** True for a real UTC calendar date written YYYY-MM-DD. */
export const isCalendarDate = (value: string): boolean => {
  if (!DATE_PATTERN.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
};

/** The day after a YYYY-MM-DD date: turns an inclusive `to` into an exclusive bound. */
export const nextDay = (value: string): string => {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
};

/**
 * GET /admin/economy/balances (Admin + Moderator). Every player's balance,
 * highest first. Balances are private, so this is staff only.
 */
export const getBalancesHandler: APIGatewayProxyHandler = async (event) => {
  const denied = requireRole(event, 'Admin', 'Moderator');
  if (denied) return denied;

  try {
    const { roster: { players }, competition: { matches } } = getRepositories();
    const [allPlayers, completedMatches] = await Promise.all([players.list(), matches.listCompleted()]);
    const lastMatchByPlayer = lastMatchDates(completedMatches, new Set(allPlayers.map((player) => player.playerId)));
    const rows: PlayerBalanceRow[] = allPlayers
      .map((player) => {
        const lastMatchDate = lastMatchByPlayer.get(player.playerId);
        const nickname = isNeedsWrestler(player.currentWrestler) ? undefined : player.nickname?.trim();
        return {
          playerId: player.playerId,
          name: player.name,
          currentWrestler: player.currentWrestler,
          ...(nickname && { nickname }),
          ...(player.imageUrl && { imageUrl: player.imageUrl }),
          balance: player.balance ?? 0,
          deactivated: Boolean(player.deactivatedAt),
          ...(lastMatchDate && { lastMatchDate }),
        };
      })
      .sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name));
    const result: BalancesResult = { players: rows, total: rows.reduce((sum, row) => sum + row.balance, 0) };
    return success(result);
  } catch (err) {
    console.error('Error listing balances:', err);
    return serverError('Failed to load balances');
  }
};

/**
 * GET /admin/economy/ledger?kind=&playerId=&from=&to=&cursor=&limit=
 * (Admin + Moderator). Money movements across the league, newest first.
 * `kind` is a comma-separated list; `from` and `to` are inclusive UTC dates
 * (YYYY-MM-DD). A page can be short, even empty, while `nextCursor` is set.
 */
export const getLedgerFeedHandler: APIGatewayProxyHandler = async (event) => {
  const denied = requireRole(event, 'Admin', 'Moderator');
  if (denied) return denied;

  try {
    const query = event.queryStringParameters ?? {};

    let kinds: LedgerEntryKind[] | undefined;
    if (query.kind) {
      const requested = query.kind.split(',').map((value) => value.trim()).filter(Boolean);
      const unknown = requested.filter((value) => !(LEDGER_ENTRY_KINDS as readonly string[]).includes(value));
      if (unknown.length > 0) return badRequest(`Unknown ledger kind: ${unknown.join(', ')}`);
      kinds = requested as LedgerEntryKind[];
    }

    let limit: number | undefined;
    if (query.limit !== undefined) {
      limit = Number(query.limit);
      if (!Number.isSafeInteger(limit) || limit <= 0) return badRequest('limit must be a positive whole number');
    }

    const from = query.from || undefined;
    const to = query.to || undefined;
    if (from !== undefined && !isCalendarDate(from)) return badRequest('from must be a date (YYYY-MM-DD)');
    if (to !== undefined && !isCalendarDate(to)) return badRequest('to must be a date (YYYY-MM-DD)');
    if (from && to && from > to) return badRequest('from must not be after to');

    const playerId = query.playerId || undefined;
    const cursor = query.cursor || undefined;

    const { roster: { players }, ledger } = getRepositories();
    let page;
    try {
      page = await ledger.listFeed({
        ...(kinds && { kinds }),
        ...(playerId && { playerId }),
        ...(from && { from }),
        ...(to && { to: nextDay(to) }),
        ...(cursor && { cursor }),
        limit: clampLedgerPageSize(limit),
      });
    } catch (err) {
      if (cursor !== undefined && err instanceof Error && err.message === 'Invalid pagination cursor') {
        return badRequest('Invalid pagination cursor');
      }
      throw err;
    }

    const names = new Map<string, string>();
    if (page.items.length > 0) {
      for (const player of await players.listWithDeleted()) names.set(player.playerId, wrestlerDisplayName(player));
    }
    const result: LedgerFeedResult = {
      items: page.items.map((entry) => ({ ...entry, playerName: names.get(entry.playerId) ?? 'Unknown player' })),
      ...(page.nextCursor && { nextCursor: page.nextCursor }),
    };
    return success(result);
  } catch (err) {
    console.error('Error reading the ledger feed:', err);
    return serverError('Failed to load payouts');
  }
};
