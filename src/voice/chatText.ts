/**
 * What the user's own message looks like in v3's chat: the words they typed or said, without what
 * the page adds for the brain (brief.ts's rules link, and the tags after the words: `[unheard: …]`,
 * `[unanswered: …]`, `[held: …]`, `[inbox: …]`, `[every turn: …]`, `[canvas: …]`). Pure, so the
 * dev server's bridge (vite/t3bridge.mjs) and the page share it.
 */

/** The rules' link at the start (brief.ts's withBrief): `[lalala voice rules](t3-context://…)`. */
const RULES_LINK = /^\s*\[[^\]\n]*\]\(t3-context:\/\/[^)\s]*\)\s*/;
/** The rules inline when too long for a context record: everything up to "The user says: ". */
const RULES_INLINE = /^[\s\S]*?\n---\n\nThe user says: /;
/** One of the page's tags for the brain (a line of its own, or the canvas tag closing the message). */
const PAGE_TAG = /\[(?:unheard|unanswered|held|inbox|every turn|canvas|heard):[^\]]*\]/gi;
/** Where the page's tags start: a blank line, then only tags to the end. */
const TRAILING_TAGS =
  /\n\n(?:\s*\[(?:unheard|unanswered|held|inbox|every turn|canvas):[^\]]*\]\s*)+$/i;

export function chatUserText(text: string): string {
  let words = text.replace(RULES_LINK, "");
  if (RULES_INLINE.test(words) && words.includes("\n---\n\nThe user says: ")) {
    words = words.replace(RULES_INLINE, "");
  }
  words = words.replace(TRAILING_TAGS, "");
  // A message whose words were only tags (or a stray one left inside): no tag ever shows.
  return words.replace(PAGE_TAG, "").trim();
}

/** The brain's own tags in its replies (never shown, never spoken), for the chat's plain text. */
const REPLY_TAG =
  /\[(?:new topic|tidy|settle|streamer:[^\]]*|about:[^\]]*|focus:[^\]]*|heard(?::[^\]]*)?|tidy:[^\]]*|card\b[^\]]*|audio(?:\b[^\]]*|:[^\]]*))\]/gi;
/** Markdown audio embeds (`![label](path.mp3)`): rendered as players, never raw text. */
const AUDIO_MD_EMBED = /!\[[^\]]*\]\([^)\s]+\.(?:mp3|wav|ogg|opus|m4a|aac|flac|webm|aiff?)(?:[?#][^)\s]*)?\)/gi;
/** While a reply streams, a tag still coming in at its end is held back, so half of one never flashes. */
const OPEN_TAG_MAX = 512;

export function chatReplyText(text: string, streaming = false): string {
  let shown = text;
  if (streaming) {
    const open = shown.lastIndexOf("[");
    if (open >= 0 && shown.indexOf("]", open) < 0 && shown.length - open < OPEN_TAG_MAX) {
      shown = shown.slice(0, open);
    }
  }
  return shown
    .replace(AUDIO_MD_EMBED, " ")
    .replace(REPLY_TAG, " ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
