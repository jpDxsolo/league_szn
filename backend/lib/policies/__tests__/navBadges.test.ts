import { describe, it, expect } from 'vitest';
import { awardsBadge, contendersBadge, shopBadge, standingsBadge } from '../navBadges';

const NOW = '2026-12-13T12:00:00.000Z';
const EARLIER = '2026-12-01T12:00:00.000Z';

describe('standingsBadge', () => {
  it('baselines silently when nothing was seen', () => {
    expect(standingsBadge({ seasonId: 's1', divisionId: null, rank: 4 }, undefined, NOW)).toEqual({
      movement: 0,
      snapshot: { seasonId: 's1', divisionId: null, rank: 4, seenAt: NOW },
      baseline: true,
    });
  });

  it('reports moving up 3 places as +3', () => {
    const result = standingsBadge({ seasonId: 's1', divisionId: null, rank: 2 }, { seasonId: 's1', divisionId: null, rank: 5, seenAt: EARLIER }, NOW);
    expect(result.movement).toBe(3);
    expect(result.baseline).toBe(false);
    expect(result.snapshot).toEqual({ seasonId: 's1', divisionId: null, rank: 2, seenAt: NOW });
  });

  it('reports moving down 2 places as -2', () => {
    const result = standingsBadge({ seasonId: 's1', divisionId: null, rank: 6 }, { seasonId: 's1', divisionId: null, rank: 4, seenAt: EARLIER }, NOW);
    expect(result.movement).toBe(-2);
    expect(result.baseline).toBe(false);
  });

  it('reports 0 when nothing changed', () => {
    const result = standingsBadge({ seasonId: 's1', divisionId: null, rank: 4 }, { seasonId: 's1', divisionId: null, rank: 4, seenAt: EARLIER }, NOW);
    expect(result).toMatchObject({ movement: 0, baseline: false });
  });

  it('re-baselines with no badge on a new season', () => {
    const result = standingsBadge({ seasonId: 's2', divisionId: null, rank: 1 }, { seasonId: 's1', divisionId: null, rank: 9, seenAt: EARLIER }, NOW);
    expect(result).toEqual({ movement: 0, snapshot: { seasonId: 's2', divisionId: null, rank: 1, seenAt: NOW }, baseline: true });
  });

  it('re-baselines when the player was unranked last time', () => {
    const result = standingsBadge({ seasonId: 's1', divisionId: null, rank: 3 }, { seasonId: 's1', divisionId: null, rank: null, seenAt: EARLIER }, NOW);
    expect(result).toMatchObject({ movement: 0, baseline: true, snapshot: { rank: 3 } });
  });

  it('gives no badge when the player is unranked now', () => {
    const result = standingsBadge({ seasonId: 's1', divisionId: null, rank: null }, { seasonId: 's1', divisionId: null, rank: 3, seenAt: EARLIER }, NOW);
    expect(result).toMatchObject({ movement: 0, baseline: false, snapshot: { rank: null } });
  });

  it('re-baselines with no badge after a division move', () => {
    const result = standingsBadge({ seasonId: 's1', divisionId: 'd2', rank: 1 }, { seasonId: 's1', divisionId: 'd1', rank: 6, seenAt: EARLIER }, NOW);
    expect(result).toEqual({ movement: 0, snapshot: { seasonId: 's1', divisionId: 'd2', rank: 1, seenAt: NOW }, baseline: true });
  });

  it('re-baselines when the player leaves or joins a division', () => {
    expect(standingsBadge({ seasonId: 's1', divisionId: null, rank: 2 }, { seasonId: 's1', divisionId: 'd1', rank: 4, seenAt: EARLIER }, NOW).baseline).toBe(true);
    expect(standingsBadge({ seasonId: 's1', divisionId: 'd1', rank: 2 }, { seasonId: 's1', divisionId: null, rank: 4, seenAt: EARLIER }, NOW).baseline).toBe(true);
  });

  it('compares ranks inside the same division', () => {
    const result = standingsBadge({ seasonId: 's1', divisionId: 'd1', rank: 2 }, { seasonId: 's1', divisionId: 'd1', rank: 4, seenAt: EARLIER }, NOW);
    expect(result).toMatchObject({ movement: 2, baseline: false });
  });

  it('re-baselines a snapshot stored without a division', () => {
    const result = standingsBadge({ seasonId: 's1', divisionId: null, rank: 2 }, { seasonId: 's1', rank: 4, seenAt: EARLIER }, NOW);
    expect(result).toMatchObject({ movement: 0, baseline: true, snapshot: { divisionId: null, rank: 2 } });
  });
});

describe('contendersBadge', () => {
  const seen = (ranks: Record<string, number | null>) => ({ ranks, seenAt: EARLIER });

  it('baselines silently when nothing was seen', () => {
    expect(contendersBadge({ world: 2 }, undefined, NOW)).toEqual({
      count: 0,
      snapshot: { ranks: { world: 2 }, seenAt: NOW },
      baseline: true,
    });
  });

  it('counts entering a contender list as 1', () => {
    const result = contendersBadge({ world: 3 }, seen({ world: null }), NOW);
    expect(result).toMatchObject({ count: 1, baseline: false });
  });

  it('counts leaving a contender list as 1', () => {
    expect(contendersBadge({ world: null }, seen({ world: 1 }), NOW).count).toBe(1);
  });

  it('counts two changed titles as 2', () => {
    const result = contendersBadge({ world: 1, tag: 4, us: 2 }, seen({ world: 2, tag: 3, us: 2 }), NOW);
    expect(result.count).toBe(2);
  });

  it('reports 0 when nothing changed', () => {
    expect(contendersBadge({ world: 1, tag: null }, seen({ world: 1, tag: null }), NOW).count).toBe(0);
  });

  it('counts a new title only when the player is on it', () => {
    expect(contendersBadge({ world: 1, newTitle: 5 }, seen({ world: 1 }), NOW).count).toBe(1);
    expect(contendersBadge({ world: 1, newTitle: null }, seen({ world: 1 }), NOW).count).toBe(0);
  });

  it('ignores titles that are gone and drops them from the snapshot', () => {
    const result = contendersBadge({ world: 1 }, seen({ world: 1, retired: 2 }), NOW);
    expect(result.count).toBe(0);
    expect(result.snapshot.ranks).toEqual({ world: 1 });
  });

  it('does not treat inherited object keys as seen titles', () => {
    expect(contendersBadge({ toString: 2 }, seen({}), NOW).count).toBe(1);
  });
});

describe('awardsBadge', () => {
  it('baselines silently when nothing was seen', () => {
    expect(awardsBadge({ seasonId: 's1', awardTypes: ['mvp'] }, undefined, NOW)).toEqual({
      count: 0,
      snapshot: { seasonId: 's1', awardTypes: ['mvp'], seenAt: NOW },
      baseline: true,
    });
  });

  it('counts a new award lead as 1', () => {
    const result = awardsBadge(
      { seasonId: 's1', awardTypes: ['mvp', 'mostWins'] },
      { seasonId: 's1', awardTypes: ['mvp'], seenAt: EARLIER },
      NOW,
    );
    expect(result).toMatchObject({ count: 1, baseline: false });
  });

  it('does not badge a lost lead', () => {
    const result = awardsBadge(
      { seasonId: 's1', awardTypes: [] },
      { seasonId: 's1', awardTypes: ['mvp'], seenAt: EARLIER },
      NOW,
    );
    expect(result).toMatchObject({ count: 0, baseline: false, snapshot: { awardTypes: [] } });
  });

  it('reports 0 when nothing changed', () => {
    const result = awardsBadge(
      { seasonId: 's1', awardTypes: ['mvp'] },
      { seasonId: 's1', awardTypes: ['mvp'], seenAt: EARLIER },
      NOW,
    );
    expect(result.count).toBe(0);
  });

  it('re-baselines with no badge on a new season', () => {
    const result = awardsBadge(
      { seasonId: 's2', awardTypes: ['mvp', 'mostWins'] },
      { seasonId: 's1', awardTypes: [], seenAt: EARLIER },
      NOW,
    );
    expect(result).toMatchObject({ count: 0, baseline: true, snapshot: { seasonId: 's2' } });
  });

  it('counts a repeated award type once', () => {
    const result = awardsBadge(
      { seasonId: 's1', awardTypes: ['mvp', 'mvp'] },
      { seasonId: 's1', awardTypes: [], seenAt: EARLIER },
      NOW,
    );
    expect(result.count).toBe(1);
    expect(result.snapshot.awardTypes).toEqual(['mvp']);
  });
});

describe('shopBadge', () => {
  it('baselines silently when nothing was seen', () => {
    expect(shopBadge(['hat'], undefined, NOW)).toEqual({
      count: 0,
      snapshot: { itemKeys: ['hat'], seenAt: NOW },
      baseline: true,
    });
  });

  it('counts a newly enabled item as 1', () => {
    const result = shopBadge(['hat', 'belt'], { itemKeys: ['hat'], seenAt: EARLIER }, NOW);
    expect(result).toMatchObject({ count: 1, baseline: false });
  });

  it('counts an item switched off at last seen and on again now as new', () => {
    expect(shopBadge(['hat', 'belt'], { itemKeys: ['belt'], seenAt: EARLIER }, NOW).count).toBe(1);
  });

  it('reports 0 when nothing changed or an item was switched off', () => {
    expect(shopBadge(['hat'], { itemKeys: ['hat'], seenAt: EARLIER }, NOW).count).toBe(0);
    expect(shopBadge([], { itemKeys: ['hat'], seenAt: EARLIER }, NOW).count).toBe(0);
  });

  it('counts a repeated key once', () => {
    const result = shopBadge(['hat', 'hat'], { itemKeys: [], seenAt: EARLIER }, NOW);
    expect(result.count).toBe(1);
    expect(result.snapshot.itemKeys).toEqual(['hat']);
  });
});
