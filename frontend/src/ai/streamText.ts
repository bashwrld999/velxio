/**
 * Close a fenced code block that a streaming answer has not finished yet.
 *
 * Without this, a half-written ```ts fence can be parsed as a paragraph and
 * the rest of the answer reflows when the closing fence arrives.
 */
export function closeOpenFence(text: string): string {
  let open: string | null = null;
  for (const line of text.split('\n')) {
    const match = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (!match) continue;
    const marker = match[1];
    if (open === null) {
      open = marker;
      continue;
    }
    // A closing fence uses the same character, at least as many of them, and
    // carries no info string.
    if (
      marker[0] === open[0] &&
      marker.length >= open.length &&
      !match[2].trim()
    ) {
      open = null;
    }
  }
  return open === null ? text : `${text}\n${open}`;
}
