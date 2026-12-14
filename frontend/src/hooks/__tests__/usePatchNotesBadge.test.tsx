import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { auth, api } = vi.hoisted(() => ({
  auth: { current: { isAuthenticated: false, isLoading: false, email: null as string | null } },
  api: { get: vi.fn(), markPatchNotesSeen: vi.fn() },
}));

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('../../services/api/navBadges.api', () => ({ navBadgesApi: api }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: { count?: number }) => `${key}:${options?.count ?? ''}`, i18n: { language: 'en' } }),
}));

import NavCountBadge from '../../components/shell/NavCountBadge';
import SectionNav from '../../components/shell/SectionNav';
import {
  PATCH_NOTES_SEEN_STORAGE_KEY,
  RELEASES_STALE_MS,
  markPatchNotesSeen,
  resetPatchNotesBadgeForTesting,
  usePatchNotesBadgeCount,
} from '../usePatchNotesBadge';
import { resetNavBadgesForTesting } from '../useNavBadges';

vi.mock('../../contexts/SiteConfigContext', () => ({ useSiteConfig: () => ({ features: {} }) }));

let versions: string[] = [];

function Count() {
  return <span data-testid="count">{usePatchNotesBadgeCount()}</span>;
}

async function count(): Promise<string> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return screen.getByTestId('count').textContent ?? '';
}

beforeEach(() => {
  resetPatchNotesBadgeForTesting();
  resetNavBadgesForTesting();
  localStorage.clear();
  versions = ['1.8.0', '1.7.0'];
  auth.current = { isAuthenticated: false, isLoading: false, email: null };
  api.get.mockReset();
  api.markPatchNotesSeen.mockReset();
  api.markPatchNotesSeen.mockImplementation(async (version: string) => ({ patchNotesSeen: version }));
  global.fetch = vi.fn(async () => new Response(JSON.stringify({ releases: versions.map((version) => ({ version })) }), { status: 200 })) as typeof fetch;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('patch notes badge for guests', () => {
  it('shows the latest release as unread on a first visit', async () => {
    render(<Count />);
    expect(await count()).toBe('1');
    expect(localStorage.getItem(PATCH_NOTES_SEEN_STORAGE_KEY)).toBe('1.7.0');
    expect(api.get).not.toHaveBeenCalled();
  });

  it('clears the first-visit badge once Patch Notes is opened', async () => {
    render(<Count />);
    expect(await count()).toBe('1');
    act(() => markPatchNotesSeen('1.8.0'));
    expect(await count()).toBe('0');
    expect(localStorage.getItem(PATCH_NOTES_SEEN_STORAGE_KEY)).toBe('1.8.0');
  });

  it('shows 1 on a first visit when there is only one release', async () => {
    versions = ['1.0.0'];
    render(<Count />);
    expect(await count()).toBe('1');
    expect(localStorage.getItem(PATCH_NOTES_SEEN_STORAGE_KEY)).toBe('0.0.0');
  });

  it('shows 1 on a first visit even when the list is not newest-first', async () => {
    versions = ['1.6.0', '1.8.0', '1.7.0'];
    render(<Count />);
    expect(await count()).toBe('1');
  });

  it('counts releases newer than the one last opened', async () => {
    localStorage.setItem(PATCH_NOTES_SEEN_STORAGE_KEY, '1.6.0');
    render(<Count />);
    expect(await count()).toBe('2');
  });

  it('clears when Patch Notes is opened', async () => {
    localStorage.setItem(PATCH_NOTES_SEEN_STORAGE_KEY, '1.7.0');
    render(<Count />);
    expect(await count()).toBe('1');
    act(() => markPatchNotesSeen('1.8.0'));
    expect(await count()).toBe('0');
    expect(localStorage.getItem(PATCH_NOTES_SEEN_STORAGE_KEY)).toBe('1.8.0');
  });
});

describe('patch notes badge for signed-in users', () => {
  beforeEach(() => {
    auth.current = { isAuthenticated: true, isLoading: false, email: 'p@example.com' };
  });

  it('counts from the server and ignores localStorage', async () => {
    localStorage.setItem(PATCH_NOTES_SEEN_STORAGE_KEY, '1.8.0');
    api.get.mockResolvedValue({ patchNotesSeen: '1.7.0' });
    render(<Count />);
    expect(await count()).toBe('1');
    expect(api.markPatchNotesSeen).not.toHaveBeenCalled();
  });

  it('shows the latest release as unread the first time and stores that on the server', async () => {
    api.get.mockResolvedValue({});
    render(<Count />);
    expect(await count()).toBe('1');
    expect(api.markPatchNotesSeen).toHaveBeenCalledWith('1.7.0');
  });

  it('saves once when Patch Notes is opened, and never moves back', async () => {
    api.get.mockResolvedValue({ patchNotesSeen: '1.7.0' });
    render(<Count />);
    expect(await count()).toBe('1');
    act(() => markPatchNotesSeen('1.8.0'));
    act(() => markPatchNotesSeen('1.8.0'));
    act(() => markPatchNotesSeen('1.7.0'));
    expect(await count()).toBe('0');
    expect(api.markPatchNotesSeen).toHaveBeenCalledTimes(1);
  });

  it('shows no badge when the server is unreachable, and writes nothing', async () => {
    api.get.mockRejectedValue(new Error('offline'));
    render(<Count />);
    expect(await count()).toBe('0');
    expect(api.markPatchNotesSeen).not.toHaveBeenCalled();
  });

  it('keeps a visit made while sign-in was still loading', async () => {
    auth.current = { isAuthenticated: false, isLoading: true, email: null };
    api.get.mockResolvedValue({ patchNotesSeen: '1.6.0' });
    const view = render(<Count />);
    act(() => markPatchNotesSeen('1.8.0'));
    auth.current = { isAuthenticated: true, isLoading: false, email: 'p@example.com' };
    view.rerender(<Count />);
    expect(await count()).toBe('0');
    expect(api.markPatchNotesSeen).toHaveBeenCalledWith('1.8.0');
  });

  it('picks up a release published while the tab was open', async () => {
    api.get.mockResolvedValue({ patchNotesSeen: '1.8.0' });
    render(<Count />);
    expect(await count()).toBe('0');
    versions = ['1.9.0', '1.8.0', '1.7.0'];
    const later = Date.now() + RELEASES_STALE_MS + 1;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(screen.getByTestId('count')).toHaveTextContent('1'));
    vi.restoreAllMocks();
  });
});

describe('patch notes badge in the menu', () => {
  it('shows the count with screen-reader text, and nothing at 0', async () => {
    localStorage.setItem(PATCH_NOTES_SEEN_STORAGE_KEY, '1.6.0');
    render(<><Count /><NavCountBadge badgeKey="patchNotes" /></>);
    expect(await count()).toBe('2');
    expect(screen.getByTestId('nav-count-badge')).toHaveTextContent('2');
    expect(screen.getByText('nav.badges.patchNotes:2')).toBeInTheDocument();
    act(() => markPatchNotesSeen('1.8.0'));
    expect(await count()).toBe('0');
    expect(screen.queryByTestId('nav-count-badge')).not.toBeInTheDocument();
  });

  it('shows on the Patch Notes tab in the section row', async () => {
    localStorage.setItem(PATCH_NOTES_SEEN_STORAGE_KEY, '1.7.0');
    render(
      <MemoryRouter initialEntries={['/news']}>
        <Count />
        <SectionNav />
      </MemoryRouter>,
    );
    expect(await count()).toBe('1');
    const tab = screen.getByRole('link', { name: /^nav\.patchNotes/ });
    expect(tab).toHaveTextContent('1');
  });
});
