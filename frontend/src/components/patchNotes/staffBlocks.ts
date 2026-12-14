/**
 * Patch notes can hold sections meant for the GMs only. Wrap them in
 *
 *   <!-- staff -->
 *   ## For the GMs
 *   ...
 *   <!-- /staff -->
 *
 * Readers who aren't Admins or Moderators get the post with those blocks
 * removed. The markdown files are public, so this hides admin detail from
 * the page; it is not a secret store.
 */
const STAFF_BLOCK = /<!--\s*staff\s*-->[\s\S]*?<!--\s*\/staff\s*-->[ \t]*\n?/g;

export function stripStaffBlocks(markdown: string): string {
  return markdown.replace(STAFF_BLOCK, '').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/** Staff keep the blocks; only the marker comments go, since the renderer would print them. */
export function unwrapStaffBlocks(markdown: string): string {
  return markdown.replace(/^[ \t]*<!--\s*\/?staff\s*-->[ \t]*\n?/gm, '');
}

export function markdownForReader(markdown: string, isStaff: boolean): string {
  return isStaff ? unwrapStaffBlocks(markdown) : stripStaffBlocks(markdown);
}

/** Opening and closing markers, in order, so a typo can't hide the rest of a post. */
export function staffBlocksBalanced(markdown: string): boolean {
  let open = false;
  for (const match of markdown.matchAll(/<!--\s*(\/?)staff\s*-->/g)) {
    const closing = match[1] === '/';
    if (closing !== open) return false;
    open = !closing;
  }
  return !open;
}
