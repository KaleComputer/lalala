// The bridge and the two text formatters also run directly under Node. Keep their grammar together.
// A later [show: ...] must never supply the closing bracket for a broken thread id.
export const OPEN_THREAD_TAG = /\[open thread:\s*([^\[\]]*?)\s*\]/gi;

/**
 * A steer can leave an unfinished command even in a final or replayed message.
 * @param {string} text
 * @returns {string}
 */
export function withoutPartialOpen(text) {
  // A new tag or line following an unfinished id belongs to the rest of the answer.
  text = text.replace(/\[open thread:[^\[\]\n]*(?=\[|\n)/gi, "");
  const open = text.lastIndexOf("[");
  if (open < 0 || text.includes("]", open)) return text;
  const tail = text.slice(open).toLowerCase();
  return tail.startsWith("[open thread:") || "[open thread:".startsWith(tail)
    ? text.slice(0, open)
    : text;
}
