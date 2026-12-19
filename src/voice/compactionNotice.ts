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

/** What the call knows of Tim's turn this frame, for when its own line may play. */
export type FloorNow = {
  readonly muted: boolean;
  readonly inSpeech: boolean;
  readonly turnVoiced: boolean;
  /** Frames of voice (comb or VAD) in the open turn, in ms: 0 in a noise turn. */
  readonly turnVoiceMs: number;
  readonly pendingTranscriptions: number;
};

/**
 * The call's own line waits only for Tim's voice: a turn with voice in it, or his words still being
 * written down. A noise turn never holds it (19 Dec: "Compacting is done." waited 7 s behind room
 * noise, a turn every 2.6 s with no voice in it, and Tim heard only the cue).
 */
export function timVoiceHoldsFloor(floor: FloorNow): boolean {
  if (floor.muted) return false;
  return (floor.inSpeech && floor.turnVoiced && floor.turnVoiceMs > 0) || floor.pendingTranscriptions > 0;
}
