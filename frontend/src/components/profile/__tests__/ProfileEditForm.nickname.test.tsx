import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Player } from '../../../types';

const { mockUpdateMyProfile } = vi.hoisted(() => ({
  mockUpdateMyProfile: vi.fn(),
}));

vi.mock('../../../services/api', () => ({
  profileApi: { updateMyProfile: mockUpdateMyProfile },
  imagesApi: { generateUploadUrl: vi.fn(), uploadToS3: vi.fn() },
  isApiError: () => false,
  overallsApi: { submitOverall: vi.fn() },
  wrestlersApi: { getAll: vi.fn().mockResolvedValue([]) },
}));

// Interpolates {{name}}-style options so the preview text can be read.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      if (key === 'me.profile.nicknamePreview') return `Shown as: ${String(options?.name)}`;
      if (key === 'me.profile.nicknameCounter') return `${String(options?.count)} / ${String(options?.max)}`;
      return key;
    },
  }),
}));

import ProfileEditForm from '../ProfileEditForm';

const basePlayer = {
  playerId: 'p1',
  name: 'Alice',
  currentWrestler: 'The Rock',
  alternateWrestler: 'Mankind',
  wins: 0,
  losses: 0,
  draws: 0,
} as unknown as Player;

function renderForm(player: Player = basePlayer) {
  const onSaved = vi.fn().mockResolvedValue(undefined);
  render(<ProfileEditForm player={player} overall={null} onCancel={vi.fn()} onSaved={onSaved} />);
  return { onSaved };
}

describe('ProfileEditForm — nicknames (NICK-03)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdateMyProfile.mockResolvedValue(basePlayer);
  });

  it('starts from the stored nicknames', () => {
    renderForm({ ...basePlayer, nickname: 'The Great One', alternateNickname: 'Mrs. Foley\'s Baby Boy' });

    expect(screen.getByLabelText('me.profile.nickname')).toHaveValue('The Great One');
    expect(screen.getByLabelText('me.profile.alternateNickname')).toHaveValue('Mrs. Foley\'s Baby Boy');
    expect(screen.getByText('Shown as: "The Great One" The Rock')).toBeInTheDocument();
  });

  it('updates the preview and counter as the nickname is typed', async () => {
    renderForm();

    expect(screen.getByText('Shown as: The Rock')).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('me.profile.nickname'), 'The Great One');

    expect(screen.getByText('Shown as: "The Great One" The Rock')).toBeInTheDocument();
    expect(screen.getByText('13 / 40')).toBeInTheDocument();
  });

  it('previews the alternate nickname against the alternate wrestler', async () => {
    renderForm();

    await userEvent.type(screen.getByLabelText('me.profile.alternateNickname'), 'Dude Love');

    expect(screen.getByText('Shown as: "Dude Love" Mankind')).toBeInTheDocument();
  });

  it('follows a renamed wrestler in the preview', async () => {
    renderForm({ ...basePlayer, nickname: 'The Great One' });

    const wrestler = screen.getByLabelText('me.profile.currentWrestler');
    await userEvent.clear(wrestler);
    await userEvent.type(wrestler, 'Rocky Maivia');

    expect(screen.getByText('Shown as: "The Great One" Rocky Maivia')).toBeInTheDocument();
  });

  it('stops at 40 characters', async () => {
    renderForm();

    const input = screen.getByLabelText('me.profile.nickname');
    expect(input).toHaveAttribute('maxLength', '40');

    await userEvent.type(input, 'n'.repeat(45));

    expect(input).toHaveValue('n'.repeat(40));
    expect(screen.getByText('40 / 40')).toBeInTheDocument();
  });

  it('sends changed nicknames, trimmed', async () => {
    renderForm();

    await userEvent.type(screen.getByLabelText('me.profile.nickname'), '  The Great One ');
    await userEvent.type(screen.getByLabelText('me.profile.alternateNickname'), 'Dude Love');
    await userEvent.click(screen.getByRole('button', { name: 'me.profile.save' }));

    await waitFor(() => expect(mockUpdateMyProfile).toHaveBeenCalled());
    const payload = mockUpdateMyProfile.mock.calls[0][0];
    expect(payload.nickname).toBe('The Great One');
    expect(payload.alternateNickname).toBe('Dude Love');
  });

  it('leaves untouched nicknames out of the payload', async () => {
    renderForm({ ...basePlayer, nickname: 'The Great One' });

    await userEvent.click(screen.getByRole('button', { name: 'me.profile.save' }));

    await waitFor(() => expect(mockUpdateMyProfile).toHaveBeenCalled());
    const payload = mockUpdateMyProfile.mock.calls[0][0];
    expect(payload).not.toHaveProperty('nickname');
    expect(payload).not.toHaveProperty('alternateNickname');
  });

  it('clears a nickname with an empty string', async () => {
    renderForm({ ...basePlayer, nickname: 'The Great One' });

    await userEvent.clear(screen.getByLabelText('me.profile.nickname'));
    await userEvent.click(screen.getByRole('button', { name: 'me.profile.save' }));

    await waitFor(() => expect(mockUpdateMyProfile).toHaveBeenCalled());
    expect(mockUpdateMyProfile.mock.calls[0][0].nickname).toBe('');
  });
});
