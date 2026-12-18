// Small bounded blob-URL cache, thumbnails and decoder warm-up for v3 chat images.
// Keeps already-decoded local previews alive across Composer -> pending message -> confirmed server
// message so sent pictures never re-decode or flash black, and pre-warms nearby chat thumbnails.

import { readImageDensity } from "./imageDensity";

const MAX_BLOBS = 32;
const MAX_WARMED = 64;

const fileToUrl = new WeakMap<File, string>();
const lruUrls: string[] = [];
/** Maps `name:sizeBytes` of recently sent pictures to their already-decoded local blob URL. */
const sentByMeta = new Map<string, string>();
const warmedUrls = new Set<string>();

function trackBlobUrl(url: string) {
  const existing = lruUrls.indexOf(url);
  if (existing !== -1) lruUrls.splice(existing, 1);
  lruUrls.push(url);
  while (lruUrls.length > MAX_BLOBS) {
    const evicted = lruUrls.shift();
    if (!evicted) break;
    for (const [key, val] of sentByMeta) {
      if (val === evicted) sentByMeta.delete(key);
    }
    URL.revokeObjectURL(evicted);
  }
}

/** Returns a stable blob URL for `file`, creating and caching it once. */
export function retainLocalImageUrl(file: File): string {
  const cached = fileToUrl.get(file);
  if (cached !== undefined) {
    trackBlobUrl(cached);
    return cached;
  }
  const url = URL.createObjectURL(file);
  fileToUrl.set(file, url);
  trackBlobUrl(url);
  // A picture shown from this device (a pending send) draws at its on-screen size too.
  void readImageDensity(file).then((density) => rememberImageDensity(url, density));
  return url;
}

/** Releases a blob URL that was removed before sending (never sent to the chat). */
export function releaseUnsentImageUrl(file: File, url: string) {
  fileToUrl.delete(file);
  const idx = lruUrls.indexOf(url);
  if (idx !== -1) lruUrls.splice(idx, 1);
  URL.revokeObjectURL(url);
}

/** Records sent picture files so confirmed server rows reuse their decoded blob URL while fetching. */
export function rememberSentImages(files: ReadonlyArray<File>) {
  for (const file of files) {
    const url = retainLocalImageUrl(file);
    sentByMeta.set(`${file.name || "image"}:${file.size}`, url);
  }
}

/** Returns the already-decoded local blob URL for a recently sent server attachment, if any. */
export function findLocalFallbackUrl(name: string, sizeBytes: number): string | null {
  return sentByMeta.get(`${name}:${sizeBytes}`) ?? null;
}

// The pictures seen this session at their own size (the original's, not a thumbnail's), so a known
// one draws at its size and shape at once.
const sizes = new Map<string, { readonly width: number; readonly height: number }>();
const MAX_SIZES = 512;

/** A picture's width / height once it has loaded here; undefined until then. */
export function imageRatio(key: string): number | undefined {
  const size = sizes.get(key);
  return size === undefined ? undefined : size.width / size.height;
}

// Pixels per CSS pixel of the pictures that say so (a retina screenshot: 2), so one draws at the
// size it had on screen, not doubled.
const densities = new Map<string, number>();

/** A picture's width in CSS pixels once it has loaded here (its pixels over its density); undefined until then. */
export function imageWidth(key: string): number | undefined {
  const width = sizes.get(key)?.width;
  return width === undefined ? undefined : width / (densities.get(key) ?? 1);
}

/** The original's own width in pixels once known; undefined until then. */
export function imagePixelWidth(key: string): number | undefined {
  return sizes.get(key)?.width;
}

/** The picture at `key` has `density` pixels per CSS pixel (imageDensity.ts reads it from the file). */
export function rememberImageDensity(key: string, density: number) {
  if (densities.size >= MAX_SIZES) densities.clear();
  if (density > 1) densities.set(key, density);
  else densities.delete(key);
}

/**
 * Whether the copy on screen is too small for its box, so it would be blown up and blurry: draw
 * the original instead, when that has more pixels.
 */
export function needsOriginal({
  shownPx,
  drawnCssPx,
  devicePixelRatio,
  originalPx,
}: {
  readonly shownPx: number;
  readonly drawnCssPx: number;
  readonly devicePixelRatio: number;
  readonly originalPx: number | undefined;
}): boolean {
  if (shownPx <= 0 || drawnCssPx <= 0) return false;
  if (originalPx !== undefined && originalPx <= shownPx) return false;
  return shownPx + 1 < drawnCssPx * Math.max(1, devicePixelRatio);
}

/** The original's size; a thumbnail (smaller, same shape) never replaces one already known. */
export function rememberImageRatio(key: string, width: number, height: number, { original = false } = {}) {
  if (width <= 0 || height <= 0 || (!original && sizes.has(key))) return;
  if (sizes.size >= MAX_SIZES) sizes.clear();
  sizes.set(key, { width, height });
}

// Small copies of the chat's pictures, made in this tab when it fetched them from T3 (the harness,
// src/voice/adapters/harness/browser.ts): the full picture's URL → its thumbnail's.
const thumbs = new Map<string, string>();

/** The harness made a thumbnail for the picture at `url`. */
export function rememberThumb(url: string, thumbUrl: string) {
  thumbs.set(url, thumbUrl);
}

/** The URL to draw a chat picture's thumbnail from: its small copy when there is one, else itself. */
export function chatThumbUrl(url: string): string {
  return thumbs.get(url) ?? url;
}

/** Pre-fetches and decodes a thumbnail URL off the critical path so scrolling reveals it instantly. */
export function warmImageUrl(url: string) {
  if (warmedUrls.has(url) || typeof Image === "undefined") return;
  if (warmedUrls.size >= MAX_WARMED) {
    const first = warmedUrls.values().next().value;
    if (first !== undefined) warmedUrls.delete(first);
  }
  warmedUrls.add(url);
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  void img.decode?.().catch(() => {});
}
