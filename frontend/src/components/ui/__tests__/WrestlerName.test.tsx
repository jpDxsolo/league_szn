import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import WrestlerName from '../WrestlerName';
import { wrestlerDisplayName } from '../../../utils/playerName';

const rock = {
  name: 'dwayne',
  currentWrestler: 'The Rock',
  alternateWrestler: 'Rocky Maivia',
  nickname: 'The Great One',
  alternateNickname: 'The Blue Chipper',
};

describe('WrestlerName', () => {
  it('shows the nickname in its own span before the name', () => {
    const { container } = render(<WrestlerName player={rock} />);
    expect(container.querySelector('.wrestler-nickname')).toHaveTextContent('"The Great One"');
    expect(container.textContent).toBe(wrestlerDisplayName(rock));
  });

  it('has no nickname span when there is no nickname', () => {
    const { container } = render(<WrestlerName player={{ ...rock, nickname: '' }} />);
    expect(container.querySelector('.wrestler-nickname')).toBeNull();
    expect(container.textContent).toBe('The Rock');
  });

  it('shows the alternate wrestler', () => {
    const { container } = render(<WrestlerName player={rock} variant="alternate" />);
    expect(container.textContent).toBe('"The Blue Chipper" Rocky Maivia');
  });

  it('adds the player name as a caption with showPlayer', () => {
    const { container } = render(<WrestlerName player={rock} showPlayer />);
    expect(container.querySelector('.wrestler-name__player')).toHaveTextContent('(dwayne)');
  });

  it('shows the player name once for a player on the placeholder', () => {
    const { container } = render(<WrestlerName player={{ ...rock, currentWrestler: 'Needs Wrestler' }} showPlayer />);
    expect(container.querySelector('.wrestler-nickname')).toBeNull();
    expect(container.querySelector('.wrestler-name__player')).toBeNull();
    expect(container.textContent).toBe('dwayne');
  });

  it('passes extra classes through', () => {
    const { container } = render(<WrestlerName player={rock} className="extra" />);
    expect(container.firstChild).toHaveClass('wrestler-name', 'extra');
  });
});
