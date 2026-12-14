import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';

const { auth, api } = vi.hoisted(() => ({
  auth: {
    current: { isAuthenticated: true, isLoading: false, email: 'p@example.com' as string | null, profile: null as unknown },
  },
  api: { get: vi.fn(), markSeen: vi.fn(), markPatchNotesSeen: vi.fn() },
}));

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('../../services/api/navBadges.api', () => ({ navBadgesApi: api }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: { count?: number }) => `${key}:${options?.count ?? ''}`, i18n: { language: 'en' } }),
}));

import NavCountBadge from '../../components/shell/NavCountBadge';
import { badgeValue } from '../../config/navConfig';
import { setInventoryCount } from '../useInventoryCount';
import { resetPatchNotesBadgeForTesting } from '../usePatchNotesBadge';
import {
  NAV_BADGES_STALE_MS,
  markNavBadgeSeen,
  refreshNavBadges,
  resetNavBadgesForTesting,
  useNavBadges,
} from '../useNavBadges';

function Probe() {
  const badges = useNavBadges();
  return <span data-testid="badges">{JSON.stringify(badges)}</span>;
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function shown(): unknown {
  return JSON.parse(screen.getByTestId('badges').textContent ?? '{}');
}

function focusAt(time: number): void {
  vi.spyOn(Date, 'now').mockReturnValue(time);
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
}

beforeEach(() => {
  resetNavBadgesForTesting();
  resetPatchNotesBadgeForTesting();
  localStorage.clear();
  auth.current = { isAuthenticated: true, isLoading: false, email: 'p@example.com', profile: null };
  api.get.mockReset();
  api.markSeen.mockReset();
  api.markPatchNotesSeen.mockReset();
  api.get.mockResolvedValue({ patchNotesSeen: '1.8.0', standings: { movement: 3 }, awards: { count: 2 } });
  global.fetch = vi.fn(async () => new Response(JSON.stringify({ releases: [{ version: '1.8.0' }] }), { status: 200 })) as typeof fetch;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('nav badge store', () => {
  it('loads once after sign-in, however many badges are mounted', async () => {
    render(
      <>
        <Probe />
        <NavCountBadge badgeKey="awards" />
        <NavCountBadge badgeKey="standings" />
        <NavCountBadge badgeKey="patchNotes" />
      </>,
    );
    await flush();
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual({ patchNotesSeen: '1.8.0', standings: { movement: 3 }, awards: { count: 2 } });
  });

  it('does not load while auth is loading or for guests', async () => {
    auth.current = { isAuthenticated: false, isLoading: true, email: null, profile: null };
    const view = render(<Probe />);
    await flush();
    auth.current = { isAuthenticated: false, isLoading: false, email: null, profile: null };
    view.rerender(<Probe />);
    await flush();
    expect(api.get).not.toHaveBeenCalled();
    expect(shown()).toEqual({});
  });

  it('reloads on focus only once the last load is over 5 minutes old', async () => {
    const start = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(start);
    render(<Probe />);
    await flush();
    expect(api.get).toHaveBeenCalledTimes(1);

    focusAt(start + NAV_BADGES_STALE_MS - 1);
    await flush();
    expect(api.get).toHaveBeenCalledTimes(1);

    api.get.mockResolvedValue({ awards: { count: 5 } });
    focusAt(start + NAV_BADGES_STALE_MS + 1);
    await flush();
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(shown()).toEqual({ awards: { count: 5 } });
  });

  it('refreshNavBadges re-reads straight away', async () => {
    render(<Probe />);
    await flush();
    api.get.mockResolvedValue({ staff: { factions: 1, tagTeams: 0 } });
    await act(async () => {
      await refreshNavBadges();
    });
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(shown()).toEqual({ staff: { factions: 1, tagTeams: 0 } });
  });

  it('markNavBadgeSeen hides the badge at once, then stores the reply', async () => {
    let resolveSeen: (value: unknown) => void = () => undefined;
    api.markSeen.mockImplementation(() => new Promise((resolve) => (resolveSeen = resolve)));
    render(<Probe />);
    await flush();

    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = markNavBadgeSeen('standings');
    });
    expect(shown()).toMatchObject({ standings: { movement: 0 }, awards: { count: 2 } });
    expect(api.markSeen).toHaveBeenCalledWith('standings');

    await act(async () => {
      resolveSeen({ standings: { movement: 0 }, awards: { count: 1 } });
      await pending;
    });
    expect(shown()).toEqual({ standings: { movement: 0 }, awards: { count: 1 } });
  });

  it('clears on sign-out', async () => {
    const view = render(<Probe />);
    await flush();
    expect(shown()).toMatchObject({ awards: { count: 2 } });
    auth.current = { isAuthenticated: false, isLoading: false, email: null, profile: null };
    view.rerender(<Probe />);
    expect(shown()).toEqual({});
  });

  it('keeps an unused-items count written after the GET started', async () => {
    let resolveGet: (value: unknown) => void = () => undefined;
    api.get.mockImplementation(() => new Promise((resolve) => (resolveGet = resolve)));
    render(<Probe />);
    await flush();
    act(() => setInventoryCount(4));
    await act(async () => {
      resolveGet({ unusedInventory: 1 });
    });
    expect(shown()).toEqual({ unusedInventory: 4 });
  });

  it('takes the unused-items count from the response when it is newer', async () => {
    act(() => setInventoryCount(4));
    api.get.mockResolvedValue({ unusedInventory: 2 });
    render(<Probe />);
    await flush();
    expect(shown()).toEqual({ unusedInventory: 2 });
  });
});

describe('badgeValue', () => {
  it('reads each key, sums staff, and treats missing as 0', () => {
    const badges = { standings: { movement: -2 }, contenders: { count: 1 }, shop: { count: 3 }, staff: { factions: 2, tagTeams: 1 } };
    expect(badgeValue('standings', badges)).toBe(-2);
    expect(badgeValue('contenders', badges)).toBe(1);
    expect(badgeValue('shop', badges)).toBe(3);
    expect(badgeValue('staffFactions', badges)).toBe(2);
    expect(badgeValue('staffTagTeams', badges)).toBe(1);
    expect(badgeValue('staffTotal', badges)).toBe(3);
    expect(badgeValue('awards', badges)).toBe(0);
    expect(badgeValue('unusedInventory', {})).toBe(0);
  });
});

describe('NavCountBadge variants', () => {
  it('shows upward movement with ▲ and screen-reader text', async () => {
    render(<NavCountBadge badgeKey="standings" />);
    await flush();
    const pill = screen.getByTestId('nav-count-badge');
    expect(pill).toHaveTextContent('▲3');
    expect(pill).toHaveClass('nav-count-badge--up');
    expect(screen.getByText('nav.badges.standingsUp:3')).toBeInTheDocument();
  });

  it('shows downward movement with ▼', async () => {
    api.get.mockResolvedValue({ standings: { movement: -2 } });
    render(<NavCountBadge badgeKey="standings" />);
    await flush();
    const pill = screen.getByTestId('nav-count-badge');
    expect(pill).toHaveTextContent('▼2');
    expect(pill).toHaveClass('nav-count-badge--down');
    expect(screen.getByText('nav.badges.standingsDown:2')).toBeInTheDocument();
  });

  it('hides at 0 and caps counts at 99+', async () => {
    api.get.mockResolvedValue({ standings: { movement: 0 }, contenders: { count: 0 }, staff: { factions: 120, tagTeams: 3 } });
    render(
      <>
        <NavCountBadge badgeKey="standings" />
        <NavCountBadge badgeKey="contenders" />
        <NavCountBadge badgeKey="staffTotal" />
      </>,
    );
    await flush();
    const pills = screen.getAllByTestId('nav-count-badge');
    expect(pills).toHaveLength(1);
    expect(pills[0]).toHaveTextContent('99+');
    expect(screen.getByText('nav.badges.staffTotal:123')).toBeInTheDocument();
  });

  it('counts patch notes from the shared GET', async () => {
    api.get.mockResolvedValue({ patchNotesSeen: '1.7.0' });
    global.fetch = vi.fn(
      async () => new Response(JSON.stringify({ releases: [{ version: '1.8.0' }, { version: '1.7.0' }] }), { status: 200 }),
    ) as typeof fetch;
    render(
      <>
        <NavCountBadge badgeKey="patchNotes" />
        <Probe />
      </>,
    );
    await flush();
    await flush();
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('nav-count-badge')).toHaveTextContent('1');
    expect(screen.getByText('nav.badges.patchNotes:1')).toBeInTheDocument();
  });
});
