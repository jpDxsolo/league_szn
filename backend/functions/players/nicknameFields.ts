/**
 * NICK-01: a nickname per character slot, shared by updateMyProfile
 * (self-service) and updatePlayer (staff).
 */
export const NICKNAME_FIELDS = ['nickname', 'alternateNickname'] as const;
export type NicknameField = (typeof NICKNAME_FIELDS)[number];

export const MAX_NICKNAME_LENGTH = 40;

// Straight and curly quotes. Players often type the nickname as "The Rock".
const SURROUNDING_QUOTES = /^["'“”‘’]+|["'“”‘’]+$/g;

/**
 * Trim the value and strip quotes around it. An empty result means "remove
 * the nickname" and comes back as `undefined`, which the staged player write
 * turns into a REMOVE. The length limit applies to the cleaned value.
 */
export function parseNickname(
  field: NicknameField,
  value: unknown,
): { value: string | undefined } | { error: string } {
  if (typeof value !== 'string') {
    return { error: `Field ${field} must be a string` };
  }
  const cleaned = value.trim().replace(SURROUNDING_QUOTES, '').trim();
  if (cleaned.length > MAX_NICKNAME_LENGTH) {
    return { error: `Field ${field} must be ${MAX_NICKNAME_LENGTH} characters or less` };
  }
  return { value: cleaned === '' ? undefined : cleaned };
}
