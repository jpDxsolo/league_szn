import { getRepositories } from '../../../lib/repositories';
import { computeDiscipline } from '../../../lib/discipline';
import { toDashboardPlayer, type DashboardContext } from '../context';
import type {
  GmDashboardInjured,
  GmDashboardSuspended,
  GmDashboardSuspensionStatus,
  GmDashboardUnavailable,
} from '../types';

const SUSPENSION_ORDER: readonly GmDashboardSuspensionStatus[] = ['deactivated', 'signup-blocked', 'cooldown'];

const isSuspension = (status: string): status is GmDashboardSuspensionStatus =>
  (SUSPENSION_ORDER as readonly string[]).includes(status);

async function injuredPlayers(ctx: DashboardContext): Promise<GmDashboardInjured[]> {
  const [open, playersById] = await Promise.all([getRepositories().injuries.listOpen(), ctx.playersById()]);
  const nowMs = ctx.now.getTime();
  const rows: GmDashboardInjured[] = [];
  for (const injury of open) {
    const player = playersById.get(injury.playerId);
    if (!player) continue;
    rows.push({
      player: toDashboardPlayer(player),
      injuryId: injury.injuryId,
      severity: injury.severity,
      source: injury.source,
      startedAt: injury.startedAt,
      returnsAt: injury.returnsAt,
      pastReturnDate: Date.parse(injury.returnsAt) <= nowMs,
    });
  }
  return rows.sort((a, b) => a.returnsAt.localeCompare(b.returnsAt));
}

async function suspendedPlayers(ctx: DashboardContext): Promise<GmDashboardSuspended[]> {
  const rows: GmDashboardSuspended[] = [];
  for (const player of await ctx.players()) {
    const discipline = computeDiscipline(player, ctx.now);
    if (!isSuspension(discipline.status)) continue;
    rows.push({
      player: toDashboardPlayer(player),
      status: discipline.status,
      activeStrikeCount: discipline.activeStrikeCount,
      cooldownEndsAt: discipline.cooldownEndsAt,
      signupBlockedUntil: discipline.signupBlockedUntil,
      deactivatedAt: discipline.deactivatedAt,
    });
  }
  return rows.sort((a, b) =>
    SUSPENSION_ORDER.indexOf(a.status) - SUSPENSION_ORDER.indexOf(b.status)
    || a.player.name.localeCompare(b.player.name));
}

/**
 * Players who cannot be booked: open injuries (injuries feature) and strike
 * suspensions. A player can be in both lists.
 */
export async function buildUnavailableSection(ctx: DashboardContext): Promise<GmDashboardUnavailable> {
  const [injured, suspended] = await Promise.all([
    ctx.features.injuries ? injuredPlayers(ctx) : undefined,
    suspendedPlayers(ctx),
  ]);
  return { ...(injured && { injured }), suspended };
}
