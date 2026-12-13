import { APIGatewayProxyHandler } from 'aws-lambda';
import { getRepositories } from '../../lib/repositories';
import { NotFoundError } from '../../lib/repositories/errors';
import { success, badRequest, notFound, refused, serverError } from '../../lib/response';
import { parseBody } from '../../lib/parseBody';
import { NEEDS_WRESTLER, isNeedsWrestler } from '../../lib/needsWrestler';
import { applyMovesetFields } from './movesetFields';
import { NICKNAME_FIELDS, parseNickname } from './nicknameFields';
import { getAuthContext, requireRole } from '../../lib/auth';
import { isSignupRefused } from '../../lib/accountStatus';
import { isSignupBlocked } from '../../lib/discipline';
import { toOwnPlayer } from '../../lib/publicPlayer';
import type { PlayerPatch } from '../../lib/repositories';
import {
  filterExistingWrestlerIds,
  parseSlotChange,
  rejectDuplicateSlotAssignment,
  resolveWrestlerForAssignment,
} from './wrestlerAssignment';

const STRING_FIELDS = [
  'name',
  'currentWrestler',
  'alternateWrestler',
  'imageUrl',
  'psnId',
  'alignment',
  ...NICKNAME_FIELDS,
] as const;
const FK_FIELDS = ['currentWrestlerId', 'alternateWrestlerId'] as const;
const MAX_NAME_LENGTH = 100;
const MAX_URL_LENGTH = 2048;

const normalizePsnId = (psnId: string | undefined): string => (psnId ?? '').trim().toLowerCase();

export const handler: APIGatewayProxyHandler = async (event) => {
  const denied = requireRole(event, 'Wrestler');
  if (denied) return denied;

  try {
    const { sub } = getAuthContext(event);
    const { data: body, error: parseError } = parseBody(event);
    if (parseError) return parseError;

    const { roster, runInTransaction } = getRepositories();
    const player = await roster.players.findByUserId(sub);
    if (!player) return notFound('No player profile found for this user');
    const playerId = player.playerId;

    const patch: PlayerPatch = {};
    let hasChanges = false;

    // Parse FK changes.
    const currentChange = parseSlotChange(body.currentWrestlerId, player.currentWrestlerId);
    const alternateChange = parseSlotChange(body.alternateWrestlerId, player.alternateWrestlerId);

    // Validate and apply string fields.
    for (const field of STRING_FIELDS) {
      if (body[field] === undefined) continue;
      const value = body[field];
      if (typeof value !== 'string') {
        return badRequest(`Field ${field} must be a string`);
      }

      if (field === 'nickname' || field === 'alternateNickname') {
        const parsed = parseNickname(field, value);
        if ('error' in parsed) return badRequest(parsed.error);
        patch[field] = parsed.value;
        hasChanges = true;
        continue;
      }

      if (field === 'alternateWrestler' && value === '') {
        // Only let the legacy text clear when no FK is being set on the slot.
        if (!alternateChange.present) {
          patch.alternateWrestler = undefined;
          hasChanges = true;
        }
        continue;
      }

      if (field === 'alignment') {
        if (value === '') {
          patch.alignment = undefined;
          hasChanges = true;
          continue;
        }
        if (!['face', 'heel', 'neutral'].includes(value)) {
          return badRequest('Invalid alignment. Must be face, heel, or neutral');
        }
      }

      if (
        (field === 'name' ||
          field === 'currentWrestler' ||
          field === 'alternateWrestler') &&
        value.length > MAX_NAME_LENGTH
      ) {
        return badRequest(
          `Field ${field} must be ${MAX_NAME_LENGTH} characters or less`,
        );
      }

      if (field === 'name' && value.trim().length === 0) {
        return badRequest('Name cannot be empty');
      }

      if (field === 'psnId' && value.length > MAX_NAME_LENGTH) {
        return badRequest(`PSN ID must be ${MAX_NAME_LENGTH} characters or less`);
      }

      if (field === 'imageUrl' && value.length > MAX_URL_LENGTH) {
        return badRequest(`Image URL must be ${MAX_URL_LENGTH} characters or less`);
      }

      // Skip the legacy text when an FK changes the same slot — FK wins.
      if (field === 'currentWrestler' && currentChange.present) {
        continue;
      }
      if (field === 'alternateWrestler' && alternateChange.present) {
        continue;
      }

      // A blank wrestler name falls back to the placeholder, never '' or spaces.
      (patch as Record<string, unknown>)[field] =
        field === 'currentWrestler' && isNeedsWrestler(value) ? NEEDS_WRESTLER : value;
      hasChanges = true;
    }

    const newPsnId = normalizePsnId(patch.psnId);
    const oldPsnId = normalizePsnId(player.psnId);
    const psnIdChanges = patch.psnId !== undefined && newPsnId !== oldPsnId;

    // The signup guard reads the PSN ID off a blocked row, so moving it away
    // would free it for a new account. A row with none has nothing to move.
    // Case counts as a change here. Surrounding spaces do not, because the profile
    // form trims what it sends, but the stored value is still left as it is.
    if (patch.psnId !== undefined && oldPsnId && isSignupBlocked(player)) {
      if (patch.psnId.trim() !== (player.psnId ?? '').trim()) {
        return refused(403, 'PSN_ID_LOCKED', 'A PSN ID cannot be changed while sign-ups are blocked');
      }
      delete patch.psnId;
    }

    // Claiming the PSN ID of someone blocked or deactivated would get round the
    // signup guard, which checks the same IDs. The answer says nothing about why.
    if (psnIdChanges && newPsnId && await isSignupRefused({ psnId: patch.psnId, excludePlayerId: playerId })) {
      return refused(409, 'PSN_ID_UNAVAILABLE', 'That PSN ID cannot be used');
    }

    const movesetError = applyMovesetFields(body, patch, player);
    if (movesetError) return movesetError;
    if (body.bio !== undefined || body.signatures !== undefined || body.finishers !== undefined) {
      hasChanges = true;
    }

    if (currentChange.present || alternateChange.present) {
      const finalCurrent = currentChange.present
        ? currentChange.newId
        : (player.currentWrestlerId ?? null);
      const finalAlternate = alternateChange.present
        ? alternateChange.newId
        : (player.alternateWrestlerId ?? null);
      const dupError = rejectDuplicateSlotAssignment(finalCurrent, finalAlternate);
      if (dupError) return dupError;
    }

    const toRelease: string[] = [];
    const toAssign: Array<{ wrestlerId: string; slot: 'primary' | 'alternate' }> =
      [];

    if (currentChange.present) {
      const oldId = player.currentWrestlerId;
      const newId = currentChange.newId;
      if (oldId && oldId !== newId) toRelease.push(oldId);
      if (newId) {
        // The edit form submits the full payload, so an unchanged slot echoes
        // the player's stored FK back. If that FK is stale (its roster row
        // was deleted, e.g. by a roster re-seed), failing the whole save
        // with a 404 would block editing every other field — skip the slot.
        const unchangedStale =
          newId === oldId &&
          (await filterExistingWrestlerIds([newId])).length === 0;
        if (!unchangedStale) {
          const r = await resolveWrestlerForAssignment(newId, playerId, 'primary');
          if ('error' in r) return r.error;
          toAssign.push({ wrestlerId: newId, slot: 'primary' });
          patch.currentWrestlerId = newId;
          patch.currentWrestler = r.wrestler.name;
        }
      } else {
        patch.currentWrestlerId = null;
        // Clearing the slot must clear the denormalized name too, otherwise
        // the player keeps displaying a wrestler they no longer hold.
        patch.currentWrestler = NEEDS_WRESTLER;
      }
      hasChanges = true;
    }

    if (alternateChange.present) {
      const oldId = player.alternateWrestlerId;
      const newId = alternateChange.newId;
      if (oldId && oldId !== newId) toRelease.push(oldId);
      if (newId) {
        const unchangedStale =
          newId === oldId &&
          (await filterExistingWrestlerIds([newId])).length === 0;
        if (!unchangedStale) {
          const r = await resolveWrestlerForAssignment(newId, playerId, 'alternate');
          if ('error' in r) return r.error;
          toAssign.push({ wrestlerId: newId, slot: 'alternate' });
          patch.alternateWrestlerId = newId;
          patch.alternateWrestler = r.wrestler.name;
        }
      } else {
        patch.alternateWrestlerId = null;
        patch.alternateWrestler = undefined;
      }
      hasChanges = true;
    }

    // NICK-01: the alternate nickname goes with the alternate wrestler. The
    // primary nickname stays when the primary wrestler changes.
    if ('alternateWrestler' in patch && patch.alternateWrestler === undefined) {
      patch.alternateNickname = undefined;
    }

    if (!hasChanges) {
      const all = [...STRING_FIELDS, ...FK_FIELDS, 'bio', 'signatures', 'finishers'].join(', ');
      return badRequest(`No valid fields to update. Allowed fields: ${all}`);
    }

    // Only the staged write removes an attribute; the simple update skips
    // undefined values, so a clear (an empty nickname, say) goes this way too.
    const removesAttribute = Object.values(patch).some(
      (value) => value === undefined || value === null,
    );
    if (toRelease.length > 0 || toAssign.length > 0 || removesAttribute) {
      const releasable = await filterExistingWrestlerIds(toRelease);
      await runInTransaction(async (tx) => {
        for (const wrestlerId of releasable) {
          tx.releaseWrestlerFromPlayer({ wrestlerId });
        }
        for (const { wrestlerId, slot } of toAssign) {
          tx.assignWrestlerToPlayer({ wrestlerId, playerId, slot });
        }
        tx.updatePlayer(playerId, patch as Record<string, unknown>);
      });
      const refreshed = await roster.players.findById(playerId);
      return success(refreshed && toOwnPlayer(refreshed));
    }

    const updated = await roster.players.update(playerId, patch);
    return success(toOwnPlayer(updated));
  } catch (err) {
    if (err instanceof NotFoundError) return notFound(err.message);
    console.error('Error updating player profile:', err);
    return serverError('Failed to update player profile');
  }
};
