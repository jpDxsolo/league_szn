import { getRepositories, type FeatureFlags } from '../../../lib/repositories';
import { listActiveConsiderations, PROGRESSION_KINDS } from '../../../lib/progression/considerations';
import type { DashboardContext } from '../context';
import type { GmDashboardQueue, GmDashboardQueueKey } from '../types';

interface QueueDefinition {
  key: GmDashboardQueueKey;
  /** The queue shows only while this feature is on. No feature: always shown. */
  feature?: keyof FeatureFlags;
  count(ctx: DashboardContext): Promise<number>;
}

/** Pending rivalries are paged; walk every page. */
async function countPendingRivalries(): Promise<number> {
  const { rivalries } = getRepositories();
  let total = 0;
  let cursor: string | undefined;
  do {
    const page = await rivalries.listByStatus('pending', { ...(cursor && { cursor }) });
    total += page.items.length;
    cursor = page.nextCursor;
  } while (cursor);
  return total;
}

/**
 * Wrestler video submissions awaiting review: unpublished videos uploaded by a
 * player (wrestler uploads store the playerId in `uploadedBy`; staff uploads
 * store a username or sub). Staff drafts are not a queue.
 */
async function countVideoSubmissions(ctx: DashboardContext): Promise<number> {
  const [videos, playersById] = await Promise.all([getRepositories().content.videos.list(), ctx.playersById()]);
  return videos.filter((video) => video.isPublished === 'false' && playersById.has(video.uploadedBy)).length;
}

/** Players marked "considering" on any active progression track, each counted once. */
async function countConsiderations(): Promise<number> {
  const perKind = await Promise.all(PROGRESSION_KINDS.map((kind) => listActiveConsiderations(kind)));
  return new Set(perKind.flat().map((row) => row.playerId)).size;
}

export const QUEUES: readonly QueueDefinition[] = [
  { key: 'factions', feature: 'stables', count: async () => (await getRepositories().roster.stables.listByStatus('pending')).length },
  { key: 'tagTeams', feature: 'stables', count: async () => (await getRepositories().roster.tagTeams.listByStatus('pending_admin')).length },
  { key: 'transfers', feature: 'transfers', count: async () => (await getRepositories().roster.transfers.listByStatus('pending')).length },
  { key: 'storylineRequests', count: async () => (await getRepositories().content.storylineRequests.listByStatus('pending')).length },
  { key: 'gmInterference', feature: 'economy', count: async () => (await getRepositories().gmInterference.list({ status: 'pending' })).length },
  { key: 'rivalries', feature: 'rivalries', count: countPendingRivalries },
  { key: 'videos', count: countVideoSubmissions },
  { key: 'considerations', count: countConsiderations },
];

/** Approval queue counts for the features that are on. One failing queue does not hide the others. */
export async function buildQueuesSection(ctx: DashboardContext): Promise<GmDashboardQueue[]> {
  const shown = QUEUES.filter((queue) => !queue.feature || ctx.features[queue.feature]);
  return Promise.all(shown.map(async (queue): Promise<GmDashboardQueue> => {
    try {
      return { key: queue.key, count: await queue.count(ctx) };
    } catch (err) {
      console.error(`GM dashboard: failed to count the ${queue.key} queue:`, err);
      return { key: queue.key, count: null, error: true };
    }
  }));
}
