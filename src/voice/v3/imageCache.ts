// Small bounded blob-URL cache and decoder warm-up for v3 chat images.
// Keeps already-decoded local previews alive across Composer -> pending message -> confirmed server
// message so sent pictures never re-decode or flash black, and pre-warms nearby chat thumbnails.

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

/** Returns the fast resized thumbnail URL for a local bridge attachment, or the original URL. */
export function chatThumbUrl(url: string): string {
  if (url.startsWith("/__lalala/t3/attachment/") && !url.includes("?")) {
    return `${url}?w=640`;
  }
  return url;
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
