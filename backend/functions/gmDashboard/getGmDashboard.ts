import type { APIGatewayProxyHandler } from 'aws-lambda';
import { getRepositories } from '../../lib/repositories';
import { serverError, success } from '../../lib/response';
import { createDashboardContext, type DashboardContext } from './context';
import { buildContractsSection } from './sections/contracts';
import { buildFreeAgentsSection } from './sections/freeAgents';
import { buildMatchDaySection } from './sections/matchDay';
import { buildQueuesSection } from './sections/queues';
import { buildUnavailableSection } from './sections/unavailable';
import type { GmDashboardResponse, GmDashboardSection } from './types';

/** One section failing to load becomes `{ error: true }` instead of failing the dashboard. */
async function settle<T>(label: string, work: () => Promise<T>): Promise<GmDashboardSection<T>> {
  try {
    return await work();
  } catch (err) {
    console.error(`GM dashboard: failed to load ${label}:`, err);
    return { error: true };
  }
}

export async function buildGmDashboard(ctx: DashboardContext): Promise<GmDashboardResponse> {
  const { economy } = ctx.features;
  const [contracts, unavailable, freeAgents, queues, matchDay] = await Promise.all([
    economy ? settle('contracts', () => buildContractsSection(ctx)) : undefined,
    settle('unavailable', () => buildUnavailableSection(ctx)),
    economy ? settle('free agents', () => buildFreeAgentsSection(ctx)) : undefined,
    settle('queues', () => buildQueuesSection(ctx)),
    settle('match day', () => buildMatchDaySection(ctx)),
  ]);
  return {
    generatedAt: ctx.now.toISOString(),
    ...(contracts && { contracts }),
    unavailable,
    ...(freeAgents && { freeAgents }),
    queues,
    matchDay,
  };
}

/**
 * GET /admin/gm-dashboard (GMD-02): what needs a GM's attention, in one call.
 * Staff only (enforced by the route's access). Sections load in parallel.
 */
export const handler: APIGatewayProxyHandler = async () => {
  try {
    const features = await getRepositories().user.siteConfig.getFeatures();
    return success(await buildGmDashboard(createDashboardContext(features, new Date())));
  } catch (err) {
    console.error('Error loading the GM dashboard:', err);
    return serverError('Failed to load the GM dashboard');
  }
};
