import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// --- Hoisted mocks ---
const { mockUseAuth, mockUseSiteConfig } = vi.hoisted(() => ({
  mockUseAuth: vi.fn(),
  mockUseSiteConfig: vi.fn(),
}));

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: mockUseAuth,
}));

vi.mock('../../../contexts/SiteConfigContext', () => ({
  useSiteConfig: mockUseSiteConfig,
}));

// Mock Navigate to capture redirects
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    Navigate: (props: { to: string; replace?: boolean }) => (
      <div data-testid="navigate" data-to={props.to} />
    ),
  };
});

// Mock all child admin components to isolate AdminPanel logic
vi.mock('../gmDashboard/GmDashboard', () => ({ default: () => <div data-testid="gm-dashboard">GmDashboard</div> }));
vi.mock('../ManageTransfers', () => ({ default: () => <div data-testid="manage-transfers">ManageTransfers</div> }));
vi.mock('../ManagePlayers', () => ({
  default: () => <div data-testid="manage-players">ManagePlayers<input aria-label="Draft" /></div>,
}));
vi.mock('../ManageDivisions', () => ({ default: () => <div data-testid="manage-divisions">ManageDivisions</div> }));
vi.mock('../ScheduleMatch', () => ({ default: () => <div data-testid="schedule-match">ScheduleMatch</div> }));
vi.mock('../ManageChampionships', () => ({ default: () => <div data-testid="manage-championships">ManageChampionships</div> }));
vi.mock('../CreateTournament', () => ({ default: () => <div data-testid="create-tournament">CreateTournament</div> }));
vi.mock('../AdminPromos', () => ({ default: () => <div data-testid="admin-promos">AdminPromos</div> }));
vi.mock('../StandaloneMatches', () => ({ default: () => <div data-testid="standalone">StandaloneMatches</div> }));
// BLD-14
vi.mock('../MatchSimulator', () => ({ default: () => <div data-testid="match-simulator">MatchSimulator</div> }));
vi.mock('../ManageOveralls', () => ({ default: () => <div data-testid="overalls">ManageOveralls</div> }));
vi.mock('../ManageSeasons', () => ({ default: () => <div data-testid="manage-seasons">ManageSeasons</div> }));
vi.mock('../AdminChallenges', () => ({ default: () => <div data-testid="admin-challenges">AdminChallenges</div> }));
vi.mock('../ClearAllData', () => ({ default: () => <div data-testid="clear-all">ClearAllData</div> }));
vi.mock('../ManageUsers', () => ({ default: () => <div data-testid="manage-users">ManageUsers</div> }));
vi.mock('../ManageFeatures', () => ({ default: () => <div data-testid="manage-features">ManageFeatures</div> }));
vi.mock('../AdminContenderOverrides', () => ({ default: () => <div data-testid="contender-overrides">ContenderOverrides</div> }));

vi.mock('../AdminPanel.css', () => ({}));

import AdminPanel from '../AdminPanel';
import { ADMIN_TABS } from '../../../config/navConfig';

function renderAdminPanel(route: string) {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <Routes>
        <Route path="/admin" element={<AdminPanel />} />
        <Route path="/admin/:tab" element={<AdminPanel />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('AdminPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseSiteConfig.mockReturnValue({ features: { transfers: false, economy: true, injuries: true }, isLoading: false });
  });

  it('renders the correct tab component based on URL parameter', async () => {
    mockUseAuth.mockReturnValue({
      isAuthenticated: true,
      isAdminOrModerator: true,
      isSuperAdmin: false,
    });

    renderAdminPanel('/admin/divisions');
    expect(await screen.findByTestId('manage-divisions')).toBeInTheDocument();
    expect(screen.queryByTestId('manage-players')).not.toBeInTheDocument();
  });

  it('opens the GM Dashboard at its own URL when no tab parameter', () => {
    mockUseAuth.mockReturnValue({
      isAuthenticated: true,
      isAdminOrModerator: true,
      isSuperAdmin: false,
    });

    renderAdminPanel('/admin');
    expect(screen.getByTestId('navigate')).toHaveAttribute('data-to', '/admin/gm-dashboard');
  });

  describe('crossing the mobile breakpoint', () => {
    const originalMatchMedia = window.matchMedia;
    let listeners: Set<(event: MediaQueryListEvent) => void>;
    let mobile: boolean;

    const setMobile = (next: boolean) => {
      mobile = next;
      act(() => listeners.forEach((listener) => listener({ matches: next } as MediaQueryListEvent)));
    };

    beforeEach(() => {
      listeners = new Set();
      mobile = false;
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        get matches() { return mobile; },
        media: query,
        addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
        removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
      }));
      mockUseAuth.mockReturnValue({ isAuthenticated: true, isAdminOrModerator: true, isSuperAdmin: true });
    });

    afterEach(() => {
      window.matchMedia = originalMatchMedia;
    });

    it('keeps the page mounted, so what was typed survives both ways', async () => {
      const user = userEvent.setup();
      const { container } = renderAdminPanel('/admin/players');
      const draft = await screen.findByLabelText('Draft');
      await user.type(draft, 'Missed the show');

      setMobile(true);

      expect(screen.getByLabelText('Draft')).toBe(draft);
      expect(draft).toHaveValue('Missed the show');
      expect(container.querySelector('.admin-layout')).toBeNull();
      expect(container.querySelector('.admin-help')).toBeNull();

      setMobile(false);

      expect(screen.getByLabelText('Draft')).toBe(draft);
      expect(container.querySelector('.admin-layout')).not.toBeNull();
      expect(container.querySelector('.admin-help')).not.toBeNull();
    });

    it('still shows the hub on a phone at the admin root', () => {
      mobile = true;

      renderAdminPanel('/admin');

      expect(screen.queryByTestId('navigate')).not.toBeInTheDocument();
      expect(screen.queryByTestId('manage-players')).not.toBeInTheDocument();
    });
  });

  it('sends the old challenges tab to the call-outs view of promos', () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isAdminOrModerator: true, isSuperAdmin: false });

    renderAdminPanel('/admin/challenges');
    expect(screen.getByTestId('navigate')).toHaveAttribute('data-to', '/admin/promos?view=call-outs');
  });

  it('redirects to login when not authenticated', () => {
    mockUseAuth.mockReturnValue({
      isAuthenticated: false,
      isAdminOrModerator: false,
      isSuperAdmin: false,
    });

    renderAdminPanel('/admin/players');
    expect(screen.getByTestId('navigate')).toHaveAttribute('data-to', '/login');
  });

  it('shows access denied for non-admin authenticated users', () => {
    mockUseAuth.mockReturnValue({
      isAuthenticated: true,
      isAdminOrModerator: false,
      isSuperAdmin: false,
    });

    renderAdminPanel('/admin/players');
    expect(screen.getByText('Admin Access Required')).toBeInTheDocument();
    expect(screen.getByText('You need admin privileges to access this panel.')).toBeInTheDocument();
  });

  it('blocks non-SuperAdmin from danger zone tab', () => {
    mockUseAuth.mockReturnValue({
      isAuthenticated: true,
      isAdminOrModerator: true,
      isSuperAdmin: false,
    });

    renderAdminPanel('/admin/danger');
    expect(screen.getByText('Full Admin Access Required')).toBeInTheDocument();
    expect(screen.queryByTestId('clear-all')).not.toBeInTheDocument();
  });

  it.each(['users', 'heat-config', 'danger'])('blocks Moderators from the Admin-only %s tab', (tab) => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isAdminOrModerator: true, isSuperAdmin: false });

    renderAdminPanel(`/admin/${tab}`);
    expect(screen.getByText('Full Admin Access Required')).toBeInTheDocument();
  });

  it('keeps Admin-only entries out of a Moderator desktop nav', async () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isAdminOrModerator: true, isSuperAdmin: false });

    renderAdminPanel('/admin/players');
    const nav = await screen.findByRole('navigation');
    const hrefs = within(nav).getAllByRole('link').map((link) => link.getAttribute('href'));
    expect(hrefs).toContain('/admin/overalls');
    expect(hrefs).toContain('/admin/standalone-matches');
    expect(hrefs).not.toContain('/admin/users');
    expect(hrefs).not.toContain('/admin/heat-config');
    expect(hrefs).not.toContain('/admin/danger');
  });

  it('shows every registry entry to an Admin', async () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isAdminOrModerator: true, isSuperAdmin: true });

    mockUseSiteConfig.mockReturnValue({ features: { transfers: true, economy: true, injuries: true }, isLoading: false });

    renderAdminPanel('/admin/players');
    const nav = await screen.findByRole('navigation');
    expect(within(nav).getAllByRole('link')).toHaveLength(ADMIN_TABS.length);
  });

  it('leaves Transfers out of the nav while the feature is off', async () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isAdminOrModerator: true, isSuperAdmin: true });

    renderAdminPanel('/admin/players');
    const nav = await screen.findByRole('navigation');
    const hrefs = within(nav).getAllByRole('link').map((link) => link.getAttribute('href'));
    expect(hrefs).toHaveLength(ADMIN_TABS.length - 1);
    expect(hrefs).not.toContain('/admin/transfers');
  });

  it('explains a direct Transfers URL while the feature is off', () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isAdminOrModerator: true, isSuperAdmin: false });

    renderAdminPanel('/admin/transfers');
    expect(screen.getByText('This feature is turned off')).toBeInTheDocument();
    expect(screen.queryByTestId('manage-transfers')).not.toBeInTheDocument();
  });

  it('does not call a feature off before the site config has loaded', () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isAdminOrModerator: true, isSuperAdmin: false });
    mockUseSiteConfig.mockReturnValue({ features: { transfers: false }, isLoading: true });

    renderAdminPanel('/admin/transfers');
    expect(screen.queryByText('This feature is turned off')).not.toBeInTheDocument();
  });

  it('opens Transfers once the feature is on', async () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isAdminOrModerator: true, isSuperAdmin: false });
    mockUseSiteConfig.mockReturnValue({ features: { transfers: true }, isLoading: false });

    renderAdminPanel('/admin/transfers');
    expect(await screen.findByTestId('manage-transfers')).toBeInTheDocument();
  });

  it('serves standalone matches through the guarded tab registry', async () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isAdminOrModerator: false, isSuperAdmin: false });

    renderAdminPanel('/admin/standalone-matches');
    expect(screen.getByText('Admin Access Required')).toBeInTheDocument();
    expect(screen.queryByTestId('standalone')).not.toBeInTheDocument();
  });

  // BLD-14: sim previews are GM-only.
  it('serves the Match Simulator to GMs only', async () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isAdminOrModerator: false, isSuperAdmin: false });
    const { unmount } = renderAdminPanel('/admin/match-simulator');
    expect(screen.getByText('Admin Access Required')).toBeInTheDocument();
    expect(screen.queryByTestId('match-simulator')).not.toBeInTheDocument();
    unmount();

    mockUseAuth.mockReturnValue({ isAuthenticated: true, isAdminOrModerator: true, isSuperAdmin: false });
    renderAdminPanel('/admin/match-simulator');
    expect(await screen.findByTestId('match-simulator')).toBeInTheDocument();
  });

  it('sends the old Match Card Builder URL to the events page', () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isAdminOrModerator: true, isSuperAdmin: false });

    renderAdminPanel('/admin/events');
    expect(screen.getByTestId('navigate')).toHaveAttribute('data-to', '/events');
  });

  it('sends the old Contender Config URL to Contender Overrides', () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isAdminOrModerator: true, isSuperAdmin: false });

    renderAdminPanel('/admin/contender-config');
    expect(screen.getByTestId('navigate')).toHaveAttribute('data-to', '/admin/contender-overrides');
  });

  it('has no nav entry for the removed Contender Config screen', () => {
    expect(ADMIN_TABS).not.toContain('contender-config');
    expect(ADMIN_TABS).toContain('contender-overrides');
  });

  it('redirects an unknown tab to the admin root', () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isAdminOrModerator: true, isSuperAdmin: true });

    renderAdminPanel('/admin/not-a-tab');
    expect(screen.getByTestId('navigate')).toHaveAttribute('data-to', '/admin');
  });
});
