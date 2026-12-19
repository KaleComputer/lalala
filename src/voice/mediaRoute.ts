/**
 * Media follows the user. A picture the brain shows (a markdown image in its reply,
 * `![what it shows](/absolute/path.png)`) goes to where the user's latest message came from: this
 * app's chat shows it inline (markdownRender.tsx, through `/__lalala/image`), and when they last wrote
 * from another channel (a `[telegram]` message from their bridge), the app's server sends it there
 * with the user's own media command (vite/mediaSend.mjs, LALALA_MEDIA_COMMAND), never to both. Pure
 * (no React, no DOM), so the server, the page and the checks share it.
 */

/** Where a message of the user's came from: this app (its messages end in the canvas tag) or a bridge. */
export type Channel = "app" | "telegram";

/** The page ends every message it sends with `[canvas: …]` (brief.ts's withCanvas). */
const APP_TAIL = /\[canvas:[^\]]*\]\s*$/;
/** The Telegram bridge brings words in as `[telegram] words` (v3/chatModel.ts). */
const TELEGRAM_HEAD = /^\s*\[telegram\]/i;

/** The channel of one user message's raw text; null for a message that isn't the user's own (a wake). */
export function messageChannel(text: unknown): Channel | null {
  if (typeof text !== "string") return null;
  if (TELEGRAM_HEAD.test(text)) return "telegram";
  if (APP_TAIL.test(text)) return "app";
  return null;
}

/** Picture file extensions the chat draws and the image route serves. */
export const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif)(?:[?#].*)?$/i;

export function isImagePath(src: string): boolean {
  return IMAGE_EXT_RE.test(src.trim());
}

/** A local path (absolute, `~/…` or `file://…`), not a URL. */
export function isLocalPath(src: string): boolean {
  const value = src.trim();
  return value.startsWith("/") ? !value.startsWith("/__lalala/") : /^(?:~\/|file:\/\/)/i.test(value);
}

/**
 * A picture's browser URL: web and in-page URLs as they are, a local path through the app's
 * `/__lalala/image` route. lalala.talk has no server for local files: "" (the picture is left out).
 */
export function resolveImageUrl(raw: string): string {
  const src = raw.trim();
  if (src === "") return "";
  if (/^https?:\/\//i.test(src) || /^data:image\//i.test(src) || /^blob:/i.test(src)) return src;
  if (src.startsWith("/__lalala/")) return src;
  if (!isLocalPath(src) || !isImagePath(src)) return "";
  if (import.meta.env?.LALALA_HOST === "site") return "";
  let local = src;
  if (/^file:\/\//i.test(local)) {
    try {
      local = decodeURIComponent(local.slice("file://".length));
    } catch {
      local = local.slice("file://".length);
    }
  }
  return `/__lalala/image?path=${encodeURIComponent(local)}`;
}

/** How long a chat picture waits before each new try after a failed load (ChatPicture.tsx). */
export const IMAGE_RETRY_MS: readonly number[] = [1_000, 3_000, 10_000, 30_000];

/**
 * The URL for try `attempt` (0 = first) of a picture that failed to load: the app's own routes get
 * a `retry` parameter the server ignores, so the browser fetches it again instead of reusing the
 * failed load it keeps in memory (19 Dec: an iPhone tab reloaded while the 1 MB journal picture was
 * still coming in, and the new page showed a broken picture without asking the server again). Other
 * URLs stay as they are (a signed link must not change).
 */
export function retryImageUrl(src: string, attempt: number): string {
  if (attempt <= 0 || !src.startsWith("/__lalala/")) return src;
  return `${src}${src.includes("?") ? "&" : "?"}retry=${attempt}`;
}

export type ReplyImage = {
  /** What the picture shows (the markdown's alt text), the caption where it goes. */
  readonly alt: string;
  /** The local file, as written. */
  readonly path: string;
};

const IMAGE_MD = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?\s*\)/g;

/** A reply's local pictures, in order, each once. */
export function replyImages(text: string): ReplyImage[] {
  const found: ReplyImage[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(IMAGE_MD)) {
    const path = match[2]!;
    if (!isLocalPath(path) || !isImagePath(path) || seen.has(path)) continue;
    seen.add(path);
    found.push({ alt: match[1]!.trim(), path });
  }
  return found;
}

type ChannelRow = {
  readonly item: {
    readonly type: string;
    readonly channel?: Channel | null;
    readonly startedAt?: string | null;
    readonly updatedAt?: string | null;
  };
};

const timeOf = (item: ChannelRow["item"]) => Date.parse(item.startedAt ?? item.updatedAt ?? "") || 0;

/**
 * Where the user last wrote from, as of `at` (ms; the newest when left out): the channel of their
 * newest own message that started by then. Wakes (results, notifications) never move it.
 */
export function channelAt(rows: Iterable<ChannelRow>, at = Number.POSITIVE_INFINITY): Channel | null {
  let best: { at: number; channel: Channel } | null = null;
  for (const { item } of rows) {
    if (item.type !== "user_message" || !item.channel) continue;
    const when = timeOf(item);
    if (when > at) continue;
    if (best === null || when >= best.at) best = { at: when, channel: item.channel };
  }
  return best?.channel ?? null;
}
