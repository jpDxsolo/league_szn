import { describe, it, expect } from 'vitest';
import { getInitials } from '../initials';

describe('getInitials', () => {
  it('takes the first and last initials', () => {
    expect(getInitials('Cody Rhodes')).toBe('CR');
    expect(getInitials('Edge')).toBe('E');
    expect(getInitials('  ')).toBe('?');
  });

  it('skips a leading quoted nickname', () => {
    expect(getInitials('"The Great One" The Rock')).toBe('TR');
    expect(getInitials('"Never Give Up" John Cena')).toBe('JC');
  });

  it('falls back to the nickname when there is nothing after it', () => {
    expect(getInitials('"The Deadman"')).toBe('TD');
  });
});
