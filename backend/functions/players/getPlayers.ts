import { APIGatewayProxyHandler } from 'aws-lambda';
import { getRepositories } from '../../lib/repositories';
import { success, serverError } from '../../lib/response';
import { isPlayerVisible, realWrestlerName } from '../../lib/needsWrestler';
import { getVerifiedCaller, isStaff } from '../../lib/optionalCaller';
import { toPublicPlayer } from '../../lib/publicPlayer';
import { isDeactivated } from '../../lib/discipline';
import { lastMatchDates } from '../../lib/lastMatchDates';
import type { Player } from '../../lib/repositories/types';

/**
 * One row of `view=directory`. `currentWrestler` is null for a blank or
 * placeholder wrestler. The optional fields are left out when unset, and a
 * nickname (NICK-06) only comes with the real wrestler it belongs to.
 */
export interface PlayerDirectoryEntry {
  playerId: string;
  name: string;
  currentWrestler: string | null;
  alternateWrestler?: string;
  nickname?: string;
  alternateNickname?: string;
  deactivated?: true;
}

function toDirectoryEntry(player: Player): PlayerDirectoryEntry {
  const currentWrestler = realWrestlerName(player.currentWrestler) ?? null;
  const alternateWrestler = realWrestlerName(player.alternateWrestler);
  const nickname = currentWrestler ? player.nickname?.trim() : undefined;
  const alternateNickname = alternateWrestler ? player.alternateNickname?.trim() : undefined;
  return {
    playerId: player.playerId,
    name: player.name,
    currentWrestler,
    ...(alternateWrestler ? { alternateWrestler } : {}),
    ...(nickname ? { nickname } : {}),
    ...(alternateNickname ? { alternateNickname } : {}),
    ...(isDeactivated(player) ? { deactivated: true as const } : {}),
  };
}

/**
 * GET /players
 *
 * Public. Returns players who have a real wrestler name. Two query modes:
 *  - `view=directory`: public name lookup covering ALL players, deleted ones
 *    included, so historical matches can still resolve names. Fields are
 *    whitelisted; a blank or placeholder wrestler comes back as null. The
 *    alternate wrestler and both nicknames come along when set. A
 *    deactivated player keeps their name, for history, and is flagged.
 *  - `includeHidden=true`: every current player, for verified staff only. Anyone
 *    else gets the public list.
 * Account ids go only to staff and to the player themselves.
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  try {
    const { view, includeHidden, withActivity } = event.queryStringParameters || {};
    const { roster: { players: playersRepo }, competition: { matches: matchesRepo } } = getRepositories();

    if (view === 'directory') {
      const allPlayers = await playersRepo.listWithDeleted();
      return success(allPlayers.map(toDirectoryEntry));
    }

    const players = await playersRepo.list();
    const caller = await getVerifiedCaller(event);
    const listed = includeHidden === 'true' && isStaff(caller)
      ? players
      : players.filter(isPlayerVisible);

    const rows = listed.map((player) => toPublicPlayer(player, caller));
    // Staff pages hide players who haven't wrestled lately, so they ask for each
    // player's latest completed match. Costs a scan of completed matches.
    if (withActivity !== 'true' || !isStaff(caller)) return success(rows);

    const latest = lastMatchDates(await matchesRepo.listCompleted(), new Set(listed.map((player) => player.playerId)));
    return success(rows.map((row) => {
      const lastMatchDate = latest.get(row.playerId);
      return lastMatchDate ? { ...row, lastMatchDate } : row;
    }));
  } catch (err) {
    console.error('Error fetching players:', err);
    return serverError('Failed to fetch players');
  }
};
