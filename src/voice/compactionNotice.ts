/**
 * What the call says while the brain compacts its thread (Tim, 18 Dec: "I don't have the screen on
 * ... make sure we get an audio feedback that we are currently compacting and I should wait. And when
 * compacting is done, I want in the message that compacting is done"). A cue and one short line at the
 * start, and at the end only on proof: a newer finished compaction on the thread. Imports nothing, so
 * scripts/compaction tests it as it is.
 */

export type CompactionNoticeKind = "start" | "done" | "stopped";

export const COMPACTION_LINES: Readonly<Record<CompactionNoticeKind, string>> = {
  start: "Compacting. Please wait.",
  done: "Compacting is done.",
  stopped: "Compacting stopped before it finished.",
};

/** Compacting may blink off between the sent `/compact` and its run showing: the end waits this long. */
export const COMPACTION_END_SETTLE_MS = 1_500;

export type CompactionNoticeState = {
  /** The start was said in this call, so its end is said too. */
  readonly announced: boolean;
  /** The thread's latest finished compaction when the start was said. */
  readonly compactedAtBefore: number | null;
};

export const NO_COMPACTION_NOTICE: CompactionNoticeState = { announced: false, compactedAtBefore: null };

/**
 * One step: whether the brain compacts now and its latest finished compaction. Says the start once
 * per compaction; once it ended (settled), "done" when a newer compaction finished, else "stopped".
 */
export function stepCompactionNotice(
  state: CompactionNoticeState,
  compacting: boolean,
  compactedAt: number | null,
): { readonly state: CompactionNoticeState; readonly say: CompactionNoticeKind | null } {
  if (compacting) {
    if (state.announced) return { state, say: null };
    return { state: { announced: true, compactedAtBefore: compactedAt }, say: "start" };
  }
  if (!state.announced) return { state, say: null };
  const finished = compactedAt !== null && compactedAt > (state.compactedAtBefore ?? Number.NEGATIVE_INFINITY);
  return { state: NO_COMPACTION_NOTICE, say: finished ? "done" : "stopped" };
}
