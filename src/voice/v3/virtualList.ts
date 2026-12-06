// Pure variable-height virtualizer math for v3's chat list (no React, no DOM).
// Keeps DOM node count O(viewport) for histories of any length while preserving smooth scrolling.
import type { ChatEntry } from "./chatModel";

export const OVERSCAN_PX = 1200;
/** Only shift the mounted slice once the viewport nears within this many px of a rendered edge. */
export const RECOMPUTE_MARGIN_PX = 400;
const MIN_ROWS = 18;

/** Fast line-count estimate for pre-measurement height prediction (within ~10% of actual height). */
function estimateLines(text: string, charsPerLine: number): number {
  if (text === "") return 0;
  let lines = 0;
  let lineLen = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lines += Math.max(1, Math.ceil(lineLen / charsPerLine));
      lineLen = 0;
    } else {
      lineLen += 1;
    }
  }
  lines += Math.max(1, Math.ceil(lineLen / charsPerLine));
  return lines;
}

/** Predicts a row's outer height (including bottom row spacing `gap`) before it is measured. */
export function estimateEntryHeight(entry: ChatEntry, viewportWidth: number, gap: number): number {
  switch (entry.kind) {
    case "day":
    case "call":
    case "compaction":
    case "since":
      return 14 + gap;
    case "sent": {
      const desktop = viewportWidth >= 900;
      const colW = Math.min(760, Math.max(280, viewportWidth)) - (desktop ? 0 : 32);
      const charsPerLine = Math.max(18, Math.floor((colW * 0.92 - 24) / 8.5));
      return 20 + Math.max(1, estimateLines(entry.text, charsPerLine)) * 24 + gap;
    }
    case "user": {
      const desktop = viewportWidth >= 900;
      const colW = Math.min(760, Math.max(280, viewportWidth)) - (desktop ? 0 : 32);
      const plateW = colW * (desktop ? 0.7 : 0.82);
      const charsPerLine = Math.max(14, Math.floor((plateW - 28) / 8.5));
      const lines = estimateLines(entry.text, charsPerLine);
      let h = (lines > 0 ? lines * 24 + 20 : 16) + 20 + gap;
      let imgs = entry.localImages?.length ?? 0;
      let files = 0;
      for (let i = 0; i < entry.attachments.length; i += 1) {
        const att = entry.attachments[i]!;
        if (att.type === "image" || att.mimeType.startsWith("image/")) imgs += 1;
        else files += 1;
      }
      if (imgs > 0) {
        // Pictures fill the column, one under the other, 4:3 until one has loaded at its own shape.
        const picBoxW = colW - 10;
        h += imgs * (Math.round(picBoxW * 0.75) + 4);
      }
      if (files > 0) h += files * 38;
      return h;
    }
    case "assistant": {
      const desktop = viewportWidth >= 900;
      const colW = Math.min(760, Math.max(280, viewportWidth)) - (desktop ? 0 : 32);
      const charsPerLine = Math.max(18, Math.floor((colW * 0.92) / 8.5));
      const lines = estimateLines(entry.text, charsPerLine);
      return 20 + (lines > 0 ? lines * 24 : 0) + (entry.audio?.length ?? 0) * 60 + entry.cards.length * 40 + gap;
    }
  }
}

/** Builds cumulative top offsets (`length === entries.length + 1`, last element is total height). */
export function buildOffsets(
  entries: ReadonlyArray<ChatEntry>,
  measured: ReadonlyMap<string, number>,
  viewportWidth: number,
  gap: number,
  target?: Float64Array,
): Float64Array {
  const n = entries.length;
  const offsets = target && target.length === n + 1 ? target : new Float64Array(n + 1);
  offsets[0] = 0;
  let y = 0;
  for (let i = 0; i < n; i += 1) {
    const entry = entries[i]!;
    const h = measured.get(entry.id) ?? estimateEntryHeight(entry, viewportWidth, gap);
    y += h;
    offsets[i + 1] = y;
  }
  return offsets;
}

export type VirtualRange = {
  readonly start: number;
  readonly end: number;
  readonly topPad: number;
  readonly bottomPad: number;
  readonly totalHeight: number;
};

/** Binary-searches cumulative offsets for the visible slice plus `overscan` pixels above and below. */
export function computeRange(
  offsets: Float64Array,
  scrollTop: number,
  viewportHeight: number,
  overscan = OVERSCAN_PX,
): VirtualRange {
  const count = offsets.length - 1;
  if (count <= 0) return { start: 0, end: 0, topPad: 0, bottomPad: 0, totalHeight: 0 };
  const totalHeight = offsets[count]!;
  const minY = Math.max(0, scrollTop - overscan);
  const maxY = Math.min(totalHeight, scrollTop + Math.max(viewportHeight, 400) + overscan);

  // First index whose bottom (offsets[i + 1]) exceeds minY.
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid + 1]! <= minY) lo = mid + 1;
    else hi = mid;
  }
  let start = lo;

  // First index whose top (offsets[i]) is >= maxY (exclusive end).
  lo = start;
  hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid]! < maxY) lo = mid + 1;
    else hi = mid;
  }
  let end = Math.max(start + 1, lo);

  // Keep a small minimum floor of rows mounted so tall image/card turns still give fast-fling headroom.
  const minCount = Math.min(count, MIN_ROWS);
  if (end - start < minCount) {
    const deficit = minCount - (end - start);
    const takeBefore = Math.min(start, deficit);
    start -= takeBefore;
    end = Math.min(count, end + (deficit - takeBefore));
  }

  return {
    start,
    end,
    topPad: Math.round(offsets[start]!),
    bottomPad: Math.round(Math.max(0, totalHeight - offsets[end]!)),
    totalHeight: Math.round(totalHeight),
  };
}

/** True when `cur` still has at least `margin` px of rendered headroom above and below the viewport. */
export function rangeCoversViewport(
  offsets: Float64Array,
  cur: VirtualRange,
  scrollTop: number,
  viewportHeight: number,
  margin = RECOMPUTE_MARGIN_PX,
): boolean {
  const count = offsets.length - 1;
  if (count <= 0 || cur.end > count || cur.start >= cur.end) return false;
  const topOk = cur.start === 0 || offsets[cur.start]! <= scrollTop - margin;
  const bottomOk = cur.end === count || offsets[cur.end]! >= scrollTop + viewportHeight + margin;
  return topOk && bottomOk;
}

/** Updates cumulative offsets in-place from `fromIndex` after row heights changed. */
export function patchOffsetsFrom(
  offsets: Float64Array,
  entries: ReadonlyArray<ChatEntry>,
  measured: ReadonlyMap<string, number>,
  viewportWidth: number,
  gap: number,
  fromIndex: number,
): void {
  const n = entries.length;
  let y = offsets[fromIndex]!;
  for (let i = fromIndex; i < n; i += 1) {
    const entry = entries[i]!;
    y += measured.get(entry.id) ?? estimateEntryHeight(entry, viewportWidth, gap);
    offsets[i + 1] = y;
  }
}
