/**
 * Local turn detection on a capable Mac: pipecat's smart-turn v3.2 (audio, ONNX) listens to the end
 * of Tim's turn and says how likely it is finished. The policy is the winner of the 15 Dec bench
 * (kale voice docs/turn-detector-2026-12-15/RESULTS.md: 500 human clips, p50 450 ms after the last
 * word against 1,650 ms, cut-offs 12.8% against the timer's 13.6%):
 *   - first check after 200 ms of voice-detector quiet, then every 300 ms of quiet after, up to the
 *     open wait (VAD_END.open, endpointWait.ts); new speech starts the checks again;
 *   - a check at p >= 0.95 ends the turn there;
 *   - no check that sure: the open wait (2.6 s), whatever the punctuation ("gated").
 * One guard on top, which only ever ends a turn later than the bench's policy (so its cut-offs can
 * only go down): a sure check while the recogniser's words are still open (no full stop yet, a
 * comma, "…") waits the sentence wait (1.5 s), since the ear alone took "…the voice is that" in a
 * 1 s thinking pause for an ending (15 Dec e2e, p=0.98).
 * Not capable, the model not loaded or failing, or no verdict yet: the old fixed wait, exactly.
 *
 * No setting: the page runs it only where the computer can (Apple silicon with 16 GB or more, the
 * page on that Mac itself), and fails open to the fixed wait everywhere else.
 *
 * Pure and DOM-free: scripts/turn-detector/check.test.mjs checks the gate and the waits.
 */

/** Detector quiet before the first check (pipecat's VAD stop_secs with smart-turn). */
export const SMART_TURN_ASK_MS = 200;
/** Detector quiet between later checks. */
export const SMART_TURN_RECHECK_MS = 300;
/** Checks stop at the open wait (VAD_END.open; the test holds them equal). */
export const SMART_TURN_LAST_CHECK_BEFORE_MS = 2_600;
/** "Finished" at or above this probability (the bench's held-out pick). */
export const SMART_TURN_COMPLETE = 0.95;
/** No sure check in this quiet spell: the open wait, whatever the punctuation. */
export const SMART_TURN_GATED_MS = 2_600;
/** Sure by ear but the words still open: the sentence wait (VAD_END.sentence). */
export const SMART_TURN_OPEN_MS = 1_500;
export const SMART_TURN_MIN_RAM_GB = 16;

export type HostInfo = {
  /** `os.cpus()[0].model` on the computer running lalala, e.g. "Apple M5 Max". */
  readonly chip: string;
  readonly ramGb: number;
  /** The page asking runs on that computer (loopback, or one of its own addresses). */
  readonly sameMachine: boolean;
};

/** Apple silicon with at least 16 GB: the only computers the detector runs on. */
export function turnDetectorCapable(chip: unknown, ramGb: unknown): boolean {
  if (typeof chip !== "string" || typeof ramGb !== "number" || !Number.isFinite(ramGb)) return false;
  return /^Apple M\d+\b/.test(chip.trim()) && ramGb >= SMART_TURN_MIN_RAM_GB;
}

/** The page may run the detector: it is on that capable Mac itself. */
export function hostRunsTurnDetector(host: unknown): boolean {
  if (host === null || typeof host !== "object") return false;
  const h = host as Partial<HostInfo>;
  return h.sameMachine === true && turnDetectorCapable(h.chip, h.ramGb);
}

/** What the detector said in one quiet spell (one per spell; a new word starts the next). */
export type TurnVerdicts = {
  readonly spell: number;
  /** Checks answered in this spell. */
  readonly answered: number;
  /** The quiet (ms) of the first check at SMART_TURN_COMPLETE or above, or null. */
  readonly finishedAtMs: number | null;
  readonly lastProb: number;
};

/** Folds one answer into the spell's verdicts (an answer for an earlier spell is dropped). */
export function addVerdict(
  previous: TurnVerdicts | null,
  answer: { readonly spell: number; readonly prob: number; readonly checkMs: number },
  currentSpell: number,
): TurnVerdicts | null {
  if (answer.spell !== currentSpell || !Number.isFinite(answer.prob) || !Number.isFinite(answer.checkMs))
    return previous !== null && previous.spell === currentSpell ? previous : null;
  const same = previous !== null && previous.spell === currentSpell ? previous : null;
  const sure = answer.prob >= SMART_TURN_COMPLETE;
  return {
    spell: currentSpell,
    answered: (same?.answered ?? 0) + 1,
    finishedAtMs: same?.finishedAtMs ?? (sure ? answer.checkMs : null),
    lastProb: answer.prob,
  };
}

/**
 * The quiet (ms) of the check due now, or null: 200 ms, then every 300 ms, before the open wait.
 * `asked` is how many checks this spell has sent.
 */
export function checkDue(input: {
  readonly active: boolean;
  readonly quietMs: number;
  readonly asked: number;
}): number | null {
  if (!input.active) return null;
  const at = SMART_TURN_ASK_MS + input.asked * SMART_TURN_RECHECK_MS;
  return input.quietMs >= at && at < SMART_TURN_LAST_CHECK_BEFORE_MS ? at : null;
}

export type TurnWaitInput = {
  /** Capable, the worker up and not failed. False: the old wait, exactly. */
  readonly active: boolean;
  readonly verdicts: TurnVerdicts | null;
  readonly spell: number;
  /** endpointWait's answer: the old wait and its rule. */
  readonly baseWaitMs: number;
  readonly baseRule: string;
};

/** How long this turn's quiet must last before it ends. */
export function turnDetectorWait(input: TurnWaitInput): { readonly ms: number; readonly rule: string } {
  const base = { ms: input.baseWaitMs, rule: input.baseRule };
  if (!input.active) return base;
  const v = input.verdicts;
  // No answer yet in this spell (loading, or a stalled worker): the old wait.
  if (v === null || v.spell !== input.spell || v.answered === 0) return base;
  if (v.finishedAtMs === null) return { ms: SMART_TURN_GATED_MS, rule: "smart-turn-gated" };
  if (input.baseRule === "sentence") return { ms: v.finishedAtMs, rule: "smart-turn" };
  return { ms: Math.max(v.finishedAtMs, SMART_TURN_OPEN_MS), rule: `${input.baseRule}+smart-turn` };
}

/** Fail-open wrapper: any throw is the old wait. */
export function safeTurnDetectorWait(
  input: TurnWaitInput,
  onError?: (error: unknown) => void,
): { readonly ms: number; readonly rule: string } {
  try {
    return turnDetectorWait(input);
  } catch (error) {
    onError?.(error);
    return { ms: input.baseWaitMs, rule: input.baseRule };
  }
}
