/**
 * Inline audio clips in chat messages: parsed from `[audio src="…" label="…"]` tags (or
 * `[audio: <path or url>]`) and Markdown audio embeds `![label](path.mp3)`. Pure (no React,
 * no DOM), so chat text stripping, speech sanitization, inbox summaries and v3's chat model
 * all share one source of truth.
 */

export type AudioClip = {
  readonly id: string;
  readonly src: string;
  readonly url: string;
  readonly label: string;
  readonly duration?: string;
};

/** Audio file extensions accepted by Markdown audio embeds and audio attachment checks. */
export const AUDIO_EXT_RE = /\.(?:mp3|wav|ogg|opus|m4a|aac|flac|webm|aiff?)(?:[?#].*)?$/i;

const AUDIO_TAG_RE = /\[audio(?:\s+([^\]]*)|:\s*([^\]]+))\]/gi;
const AUDIO_ATTR_RE = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const AUDIO_MD_RE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
const OPEN_AUDIO_TAG_RE = /\[audio(?:\b[^\]]*|:[^\]]*)$/i;
const OPEN_AUDIO_MD_RE = /!\[[^\]]*\]\([^)\s]*$/i;

export const EMPTY_AUDIO: ReadonlyArray<AudioClip> = [];

/** True when `src` points to an audio file by extension. */
export function isAudioPath(src: string): boolean {
  return AUDIO_EXT_RE.test(src.trim());
}

/**
 * Turns a local path or URL into a playable browser URL; local paths go through `/__lalala/audio`
 * on the app's server. lalala.talk has no server for them: "" (the clip is left out).
 */
export function resolveAudioUrl(raw: string): string {
  const src = raw.trim();
  if (src === "") return "";
  if (
    /^https?:\/\//i.test(src) ||
    /^data:audio\//i.test(src) ||
    /^blob:/i.test(src)
  ) {
    return src;
  }
  if (import.meta.env?.LALALA_HOST === "site") return "";
  if (src.startsWith("/__lalala/")) return src;
  const local = src.startsWith("file://") ? decodeURIComponent(src.slice("file://".length)) : src;
  return `/__lalala/audio?path=${encodeURIComponent(local)}`;
}

/** Readable fallback label derived from a path or URL's filename when `label` is omitted. */
export function defaultAudioLabel(src: string): string {
  const clean = src.trim().split(/[?#]/)[0] ?? "";
  const base = clean.split("/").filter(Boolean).at(-1) ?? clean;
  const decoded = (() => {
    try {
      return decodeURIComponent(base);
    } catch {
      return base;
    }
  })();
  const stem = decoded.replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[_-]+/g, " ").trim();
  return stem || "Audio clip";
}

function parseAudioTagAttrs(body: string): { src: string; label: string; duration?: string } | null {
  let src = "";
  let label = "";
  let duration = "";
  for (const attr of body.matchAll(AUDIO_ATTR_RE)) {
    const key = attr[1]!.toLowerCase();
    const val = (attr[2] ?? attr[3] ?? "").trim();
    if (key === "src" || key === "url" || key === "path") src = val;
    else if (key === "label" || key === "title") label = val;
    else if (key === "duration") duration = val;
  }
  if (src === "") return null;
  return { src, label: label || defaultAudioLabel(src), ...(duration ? { duration } : {}) };
}

/** Extracts inline audio clips from a reply or agent message, in order of appearance. */
export function replyAudio(text: string): ReadonlyArray<AudioClip> {
  if (!text.includes("[")) return EMPTY_AUDIO;

  type Match = { readonly index: number; readonly src: string; readonly label: string; readonly duration?: string };
  const found: Match[] = [];

  for (const match of text.matchAll(AUDIO_TAG_RE)) {
    const attrBody = match[1];
    const bareBody = match[2];
    if (attrBody !== undefined) {
      const parsed = parseAudioTagAttrs(attrBody);
      if (parsed) found.push({ index: match.index ?? 0, ...parsed });
    } else if (bareBody !== undefined) {
      const src = bareBody.trim().replace(/^["']|["']$/g, "");
      if (src !== "") found.push({ index: match.index ?? 0, src, label: defaultAudioLabel(src) });
    }
  }

  for (const match of text.matchAll(AUDIO_MD_RE)) {
    const alt = (match[1] ?? "").trim();
    const src = (match[2] ?? "").trim();
    if (src !== "" && isAudioPath(src)) {
      found.push({ index: match.index ?? 0, src, label: alt || defaultAudioLabel(src) });
    }
  }

  if (found.length === 0) return EMPTY_AUDIO;
  found.sort((a, b) => a.index - b.index);

  const clips = found
    .map((item, idx) => ({
      id: `${idx}:${item.src}`,
      src: item.src,
      url: resolveAudioUrl(item.src),
      label: item.label,
      ...(item.duration ? { duration: item.duration } : {}),
    }))
    .filter((clip) => clip.url !== "");
  return clips.length === 0 ? EMPTY_AUDIO : clips;
}

/** Removes `[audio …]` tags and Markdown audio embeds so they are never shown as raw text or spoken aloud. */
export function stripAudioTags(text: string, streaming = false): string {
  if (!text.includes("[")) return text;
  let out = text
    .replace(AUDIO_TAG_RE, " ")
    .replace(AUDIO_MD_RE, (full, _alt: string, src: string) => (isAudioPath(src) ? " " : full));
  if (streaming) {
    out = out.replace(OPEN_AUDIO_TAG_RE, "").replace(OPEN_AUDIO_MD_RE, "");
  }
  return out;
}
