import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { SiteFeatures } from '../../../services/api';

/*
 * BDG-08: staff queue badges on Factions, Tag Teams and the Admin item. They
 * re-read after an approval and are never marked seen.
 */

const { auth, api, factionsApi } = vi.hoisted(() => ({
  auth: { current: {} as Record<string, unknown> },
  api: { get: vi.fn(), markSeen: vi.fn(), markPatchNotesSeen: vi.fn() },
  factionsApi: { getAll: vi.fn(), approve: vi.fn(), reject: vi.fn(), disband: vi.fn(), reactivate: vi.fn(), delete: vi.fn() },
}));

const FEATURES: SiteFeatures = {
  challenges: true,
  promos: true,
  contenders: true,
  statistics: true,
  stables: true,
  notifications: true,
  rivalries: true,
  transfers: true,
  ticker: true,
  economy: true,
  injuries: true,
};

vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('../../../contexts/SiteConfigContext', () => ({ useSiteConfig: () => ({ features: FEATURES }) }));
vi.mock('../../../services/api/navBadges.api', () => ({ navBadgesApi: api }));
vi.mock('../../../services/api/factions.api', () => ({ factionsApi }));
vi.mock('react-i18next', async () => (await import('./i18nMock')).i18nMock);

import AdminHub from '../AdminHub';
import AdminNav from '../AdminNav';
import ManageFactions from '../ManageFactions';
import ShellSidebar from '../../shell/ShellSidebar';
import { resetNavBadgesForTesting } from '../../../hooks/useNavBadges';
import { resetPatchNotesBadgeForTesting } from '../../../hooks/usePatchNotesBadge';

const SIGNED_IN = { isAuthenticated: true, isLoading: false, email: 'staff@example.com', profile: null, isSuperAdmin: false };
const MODERATOR = { ...SIGNED_IN, isWrestler: false, isAdminOrModerator: true };
const WRESTLER = { ...SIGNED_IN, isWrestler: true, isAdminOrModerator: false };

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function badgeIn(name: string): HTMLElement | null {
  const link = screen.getByRole('link', { name: new RegExp(`^${name}`) });
  return within(link).queryByTestId('nav-count-badge');
}

function renderMenus() {
  return render(
    <MemoryRouter initialEntries={['/admin/factions']}>
      <ShellSidebar />
      <AdminNav activeTab="factions" isSuperAdmin={false} features={FEATURES} />
      <ManageFactions />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  resetNavBadgesForTesting();
  resetPatchNotesBadgeForTesting();
  localStorage.clear();
  vi.clearAllMocks();
  auth.current = MODERATOR;
  api.get.mockResolvedValue({ staff: { factions: 2, tagTeams: 1 } });
  factionsApi.getAll.mockResolvedValue([
    { stableId: 's1', name: 'The Bloodline', status: 'pending', memberIds: ['p1', 'p2'], wins: 0, losses: 0, draws: 0, createdAt: '2024-01-01', updatedAt: '2024-01-01' },
  ]);
  factionsApi.approve.mockResolvedValue({});
  global.fetch = vi.fn(async () => new Response(JSON.stringify({ releases: [] }), { status: 200 })) as typeof fetch;
});

describe('staff menu badges', () => {
  it('shows pending factions, tag teams and their total on Admin', async () => {
    renderMenus();
    await flush();
    expect(badgeIn('admin.panel.tabs.factions')).toHaveTextContent('2');
    expect(badgeIn('admin.panel.tabs.tagTeams')).toHaveTextContent('1');
    expect(badgeIn('nav.admin')).toHaveTextContent('3');
  });

  it('shows the same pills in the mobile admin hub', async () => {
    render(<MemoryRouter><AdminHub isSuperAdmin={false} features={FEATURES} /></MemoryRouter>);
    await flush();
    expect(badgeIn('admin.panel.tabs.factions')).toHaveTextContent('2');
    expect(badgeIn('admin.panel.tabs.tagTeams')).toHaveTextContent('1');
  });

  it('re-reads after an approval so the badge drops straight away, without marking seen', async () => {
    const user = userEvent.setup();
    renderMenus();
    await flush();
    expect(api.get).toHaveBeenCalledTimes(1);

    api.get.mockResolvedValue({ staff: { factions: 1, tagTeams: 1 } });
    await user.click(await screen.findByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(badgeIn('admin.panel.tabs.factions')).toHaveTextContent('1'));
    expect(badgeIn('nav.admin')).toHaveTextContent('2');
    expect(api.markSeen).not.toHaveBeenCalled();
  });

  it('gives a Wrestler no staff badges', async () => {
    auth.current = WRESTLER;
    api.get.mockResolvedValue({});
    render(<MemoryRouter initialEntries={['/']}><ShellSidebar /></MemoryRouter>);
    await flush();
    expect(screen.queryByRole('link', { name: /^nav\.admin/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/nav\.badges\.staff/)).not.toBeInTheDocument();
  });
});
