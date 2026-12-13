import { APIGatewayProxyHandler } from 'aws-lambda';
import { getRepositories } from '../../lib/repositories';
import { NotFoundError } from '../../lib/repositories/errors';
import { success, badRequest, notFound, serverError } from '../../lib/response';
import { parseBody } from '../../lib/parseBody';
import { NEEDS_WRESTLER, isNeedsWrestler } from '../../lib/needsWrestler';
import { requireRole } from '../../lib/auth';
import { triggerProgressionRecompute } from '../../lib/progression/trigger';
import { triggerContenderRecalculation } from '../../lib/contenderTrigger';
import { divisionMovePatch } from '../../lib/divisions';
import { notifyBuildOverBudgetAfterMove } from '../../lib/builds/budgetNotice';
import { applyMovesetFields } from './movesetFields';
import { NICKNAME_FIELDS, parseNickname } from './nicknameFields';
import type { Player, PlayerPatch } from '../../lib/repositories';
import {
  filterExistingWrestlerIds,
  parseSlotChange,
  rejectDuplicateSlotAssignment,
  resolveWrestlerForAssignment,
} from './wrestlerAssignment';

export const handler: APIGatewayProxyHandler = async (event) => {
  // Any signed-in user could previously hit this route; with free-text bio
  // and move names now flowing through it, restrict it to league staff.
  const denied = requireRole(event, 'Admin', 'Moderator');
  if (denied) return denied;

  try {
    const playerId = event.pathParameters?.playerId;
    if (!playerId) return badRequest('Player ID is required');

    const { data: body, error: parseError } = parseBody(event);
    if (parseError) return parseError;

    const { roster, leagueOps, runInTransaction } = getRepositories();
    const player = await roster.players.findById(playerId);
    if (!player) return notFound('Player not found');

    const patch: PlayerPatch = {};
    let hasChanges = false;

    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || body.name.trim().length === 0) {
        return badRequest('Player name cannot be blank');
      }
      patch.name = body.name;
      hasChanges = true;
    }
    if (body.imageUrl !== undefined) {
      patch.imageUrl = body.imageUrl === '' || body.imageUrl === null
        ? undefined
        : (body.imageUrl as string);
      hasChanges = true;
    }
    if (body.psnId !== undefined) {
      patch.psnId = body.psnId === '' || body.psnId === null
        ? undefined
        : (body.psnId as string);
      hasChanges = true;
    }

    if (body.canUploadVideos !== undefined) {
      if (typeof body.canUploadVideos !== 'boolean') {
        return badRequest('canUploadVideos must be a boolean');
      }
      patch.canUploadVideos = body.canUploadVideos;
      hasChanges = true;
    }

    if (body.alignment !== undefined) {
      if (body.alignment === '' || body.alignment === null) {
        patch.alignment = undefined;
        hasChanges = true;
      } else if (['face', 'heel', 'neutral'].includes(body.alignment as string)) {
        patch.alignment = body.alignment as 'face' | 'heel' | 'neutral';
        hasChanges = true;
      } else {
        return badRequest('Invalid alignment. Must be face, heel, or neutral');
      }
    }

    for (const field of NICKNAME_FIELDS) {
      if (body[field] === undefined) continue;
      const parsed = parseNickname(field, body[field] === null ? '' : body[field]);
      if ('error' in parsed) return badRequest(parsed.error);
      patch[field] = parsed.value;
      hasChanges = true;
    }

    const movesetError = applyMovesetFields(body, patch, player);
    if (movesetError) return movesetError;
    if (body.bio !== undefined || body.signatures !== undefined || body.finishers !== undefined) {
      hasChanges = true;
    }

    if (body.divisionId !== undefined) {
      const clearing = body.divisionId === '' || body.divisionId === null;
      if (!clearing) {
        const division = await leagueOps.divisions.findById(
          body.divisionId as string,
        );
        if (!division) {
          return notFound(`Division ${body.divisionId} not found`);
        }
      }
      const nextDivisionId = clearing ? undefined : (body.divisionId as string);
      patch.divisionId = nextDivisionId;
      // Any real change, clearing included, restarts goals and streaks.
      if (nextDivisionId !== player.divisionId) {
        Object.assign(patch, divisionMovePatch(new Date().toISOString()));
      }
      hasChanges = true;
    }

    const clearCurrent = body.clearCurrentWrestler === true;
    const clearAlternate = body.clearAlternateWrestler === true;
    const currentChange = parseSlotChange(
      body.currentWrestlerId,
      player.currentWrestlerId,
      clearCurrent,
    );
    const alternateChange = parseSlotChange(
      body.alternateWrestlerId,
      player.alternateWrestlerId,
      clearAlternate,
    );

    // Legacy free-text field: still accepted but only when the FK field is
    // not being changed on the same slot. The FK path always wins.
    if (body.currentWrestler !== undefined && !currentChange.present) {
      // A blank wrestler name falls back to the placeholder, never '' or spaces.
      const legacyName = body.currentWrestler;
      patch.currentWrestler =
        typeof legacyName === 'string' && !isNeedsWrestler(legacyName)
          ? legacyName
          : NEEDS_WRESTLER;
      hasChanges = true;
    }
    if (body.alternateWrestler !== undefined && !alternateChange.present) {
      if (body.alternateWrestler === '' || body.alternateWrestler === null) {
        patch.alternateWrestler = undefined;
      } else {
        patch.alternateWrestler = body.alternateWrestler as string;
      }
      hasChanges = true;
    }

    if (currentChange.present || alternateChange.present) {
      // Guard against picking the same wrestler for both slots, accounting
      // for whichever slot is unchanged.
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
      return badRequest('No valid fields to update');
    }

    // A division change (including clearing it) moves the player onto other
    // progression tracks: score the new ones and drop the old division's rows.
    // Division-locked titles change eligibility and the contender window
    // restarts at divisionJoinedAt, so contender rankings are refreshed too.
    const divisionChanged = 'divisionId' in patch && patch.divisionId !== player.divisionId;
    const recomputeOnDivisionChange = async (moved: Player | null): Promise<void> => {
      if (!divisionChanged) return;
      await triggerProgressionRecompute([playerId], 'playerDivisionChanged');
      await triggerContenderRecalculation('divisionMove');
      // BLD-04: priced on the saved row, so a moveset edit in the same save counts.
      await notifyBuildOverBudgetAfterMove({
        player: moved ?? player,
        fromDivisionId: player.divisionId,
        toDivisionId: patch.divisionId,
      });
    };

    // If any FK transition happened, stage the player update + wrestler
    // release/assign atomically. Otherwise fall through to the simple update.
    // A clear also goes this way even with nothing to release: only the staged
    // write removes an attribute, and the simple update skips undefined values.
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
      await recomputeOnDivisionChange(refreshed);
      return success(refreshed);
    }

    const updated = await roster.players.update(playerId, patch);
    await recomputeOnDivisionChange(updated);
    return success(updated);
  } catch (err) {
    if (err instanceof NotFoundError) return notFound(err.message);
    console.error('Error updating player:', err);
    return serverError('Failed to update player');
  }
};
