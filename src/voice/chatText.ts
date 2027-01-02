import { OPEN_THREAD_TAG, withoutPartialOpen } from "./threadDirective.mjs";

/**
 * What the user's own message looks like in v3's chat: the words they typed or said, without what
 * the page adds for the brain (brief.ts's rules link, and the tags after the words: `[unheard: …]`,
 * `[unanswered: …]`, `[held: …]`, `[inbox: …]`, `[topics: …]`, `[every turn: …]`, `[canvas: …]`; brackets the user typed stay). Pure, so the
 * dev server's bridge (vite/t3bridge.mjs) and the page share it.
 */

/** The rules' link at the start (brief.ts's withBrief): `[lalala voice rules](t3-context://…)`. */
const RULES_LINK = /^\s*\[[^\]\n]*\]\(t3-context:\/\/[^)\s]*\)\s*/;
/** The rules inline when too long for a context record: everything up to "The user says: ". */
const RULES_INLINE = /^[\s\S]*?\n---\n\nThe user says: /;
/** One of the page's tags for the brain: a bracket with its name and a colon, up to the closing bracket. */
const PAGE_TAG_SRC = String.raw`\[(?:unheard|unanswered|held|inbox|topics|every turn|canvas):[^\]]*\]`;
/** A message's tail made only of the page's tags, closing with the canvas tag the page always ends with. */
const TAG_BLOCK = new RegExp(String.raw`^\s*(?:${PAGE_TAG_SRC}\s*)*\[canvas:[^\]]*\]\s*$`, "i");
/** Where the page's tags start when a blank line is inside them (an unheard line with one): leftmost match. */
const TRAILING_TAGS = new RegExp(String.raw`\n\n\s*(?:${PAGE_TAG_SRC}\s*)*\[canvas:[^\]]*\]\s*$`, "i");

export function chatUserText(text: string): string {
  let words = text.replace(RULES_LINK, "");
  if (RULES_INLINE.test(words) && words.includes("\n---\n\nThe user says: ")) {
    words = words.replace(RULES_INLINE, "");
  }
  // Only the block the page adds (after the words, ending in the canvas tag) goes. The user's own
  // brackets, even ones that look like a tag, stay: the block starts at the last blank line.
  const cut = words.lastIndexOf("\n\n");
  if (cut >= 0 && TAG_BLOCK.test(words.slice(cut))) return words.slice(0, cut).trim();
  if (cut < 0 && TAG_BLOCK.test(words)) return "";
  return words.replace(TRAILING_TAGS, "").trim();
}

/** The brain's own tags in its replies (never shown, never spoken), for the chat's plain text. */
const REPLY_TAG =
  /\[(?:new topic|topic\s[^\]]*|tidy|settle|streamer:[^\]]*|about:[^\]]*|focus:[^\]]*|show:[^\]]*|heard(?::[^\]]*)?|tidy:[^\]]*|card\b[^\]]*|audio(?:\b[^\]]*|:[^\]]*))\]/gi;
/** Markdown audio embeds (`![label](path.mp3)`): rendered as players, never raw text. */
const AUDIO_MD_EMBED = /!\[[^\]]*\]\([^)\s]+\.(?:mp3|wav|ogg|opus|m4a|aac|flac|webm|aiff?)(?:[?#][^)\s]*)?\)/gi;
/** While a reply streams, a tag still coming in at its end is held back, so half of one never flashes. */
const OPEN_TAG_MAX = 512;

/** Where a tag or an audio embed was taken out (a character replies never hold). */
const CUT = "\u0000";
const CUT_RUN = /[ \t]*\u0000[\u0000 \t]*/g;

export function chatReplyText(text: string, streaming = false): string {
  let shown = withoutPartialOpen(text);
  if (streaming) {
    const open = shown.lastIndexOf("[");
    if (open >= 0 && shown.indexOf("]", open) < 0 && shown.length - open < OPEN_TAG_MAX) {
      shown = shown.slice(0, open);
    }
  }
  return shown
    .replace(AUDIO_MD_EMBED, CUT)
    .replace(OPEN_THREAD_TAG, CUT)
    .replace(REPLY_TAG, CUT)
    // Where tags were: one space between words, nothing at a line's start. The reply's own spacing
    // stays (a nested list's indent, a code block's columns: the chat draws it as markdown).
    .replace(CUT_RUN, (_, at: number, all: string) => (at === 0 || all[at - 1] === "\n" ? "" : " "))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A piece of a chat message: plain words, or a link (its shown words and where it goes). */
export type ChatTextPart = { readonly text: string; readonly href?: string };

/**
 * Where links start: a markdown link `[words](http…)` (one level of parentheses inside the URL,
 * as in Wikipedia's), an autolink `<http…>`, or a bare http(s) URL.
 */
const LINK =
  /\[([^\]\n]+)\]\((https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)\)|<(https?:\/\/[^\s<>]+)>|(https?:\/\/[^\s<>"'`]+)/gi;
/** What usually closes the sentence around a bare URL, not the URL itself. */
const URL_TAIL = /[.,;:!?'"*_]+$/;

/** A bare URL without the punctuation after it, and without a closing bracket it never opened. */
function trimBareUrl(url: string): string {
  let out = url;
  for (;;) {
    const before = out;
    out = out.replace(URL_TAIL, "");
    for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"]] as const) {
      while (out.endsWith(close) && out.split(close).length > out.split(open).length) out = out.slice(0, -1);
    }
    if (out === before) return out;
  }
}

/**
 * The message cut into words and links, for the chat to draw http(s) links as links. Only for
 * what is shown: what is spoken never goes through here, so a link's words are never read out.
 */
export function chatLinks(text: string): ChatTextPart[] {
  const parts: ChatTextPart[] = [];
  let last = 0;
  const push = (part: ChatTextPart) => {
    if (part.text === "") return;
    const prev = parts.at(-1);
    if (part.href === undefined && prev !== undefined && prev.href === undefined) {
      parts[parts.length - 1] = { text: prev.text + part.text };
    } else parts.push(part);
  };
  for (const match of text.matchAll(LINK)) {
    const at = match.index;
    const [whole, label, mdUrl, angleUrl, bareUrl] = match;
    let end = at + whole.length;
    let link: ChatTextPart;
    if (mdUrl !== undefined) link = { text: label!.trim() || mdUrl, href: mdUrl };
    else if (angleUrl !== undefined) link = { text: angleUrl, href: angleUrl };
    else {
      const url = trimBareUrl(bareUrl!);
      end = at + url.length;
      if (!/^https?:\/\/[^/?#\s]/i.test(url)) continue;
      link = { text: url, href: url };
    }
    push({ text: text.slice(last, at) });
    push(link);
    last = end;
  }
  push({ text: text.slice(last) });
  return parts;
}
