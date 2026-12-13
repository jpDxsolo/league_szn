/** First and last initials of a name, or "?" when there is nothing to use. */
export function getInitials(name: string): string {
  // A display name can lead with a quoted nickname (`"The Great One" The Rock`):
  // the initials come from the name after it, or from the nickname alone.
  const withoutNickname = name.replace(/^\s*"[^"]*"\s*/, '');
  const base = (withoutNickname || name).replace(/"/g, '');
  const words = base.trim().split(/\s+/).filter(Boolean);
  const first = words[0]?.[0] ?? '';
  const last = words.length > 1 ? words[words.length - 1]?.[0] ?? '' : '';
  return `${first}${last}`.toUpperCase() || '?';
}
