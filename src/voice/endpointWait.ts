// When Tim's turn ends by its quiet alone: the fixed wait, by the recogniser's punctuation. The local
// turn detector (turnDetector.ts) only ever shortens it; without the detector this is the whole rule.
// Pure: scripts/turn-detector/check.test.mjs checks the fallback is exactly these numbers.

/**
 * How long after the gate closes (its own HOLD_MS of quiet, ~0.7 s, already past) Tim's turn ends, by
 * the recogniser's own punctuation (a model signal, no word lists: Tim, 13 Nov): a sentence it ended
 * ends soon; words it left open, or trailing off ("…", ","), wait for his long pauses.
 */
// A turn ends only after real silence, however long Tim talks (2 Nov: "never end my turn while I'm
// still speaking"): the gate's ~0.7 s hold, then this long with the mic near the room's floor and no
// new words.
export const END_AFTER_SENTENCE_MS = 1_100;
export const END_OPEN_MS = 2_300;
// With the voice detector, quiet is its silence: it starts ~0.15 s after his last word, where the gate
// closes 0.7 s after it. Tim's pauses inside a turn (16 Nov, 201 of them, gate close to reopen, the
// gate's 0.7 s hold on top): 0.44 s median, 0.79 s at the 75th percentile, 1.58 s at the 90th, 2.22 s
// at the 95th. An open sentence waits past his 95th (~2.8 s of detector quiet); a finished one ends
// sooner (16 Nov: 1.8 s ended him mid-sentence, "…now that we have").
export const VAD_END = { sentence: 1_500, open: 2_600 } as const;

// Scribe sometimes writes full-width punctuation ("is，um..." / "is。").
export function asciiPunctuation(text: string): string {
  return text
    .replace(/[，、]/g, ", ")
    .replace(/。/g, ". ")
    .replace(/？/g, "? ")
    .replace(/！/g, "! ")
    .replace(/\s+/g, " ");
}

/** How long to wait after the gate closed before Tim's turn ends, from his words so far. */
export function endpointWait(
  partial: string,
  vad: boolean,
): { readonly ms: number; readonly rule: string } {
  const text = asciiPunctuation(partial).trim();
  const end = vad ? VAD_END : { sentence: END_AFTER_SENTENCE_MS, open: END_OPEN_MS };
  if (text === "") return { ms: end.open, rule: "no-words-yet" };
  // The recogniser's marks: "…" or "," is a voice trailing off; ".", "!" or "?" a sentence it ended.
  if (/(?:\.\.\.|…|,)["')\]]*$/.test(text)) return { ms: end.open, rule: "trailing" };
  if (/[.!?]["')\]]*$/.test(text)) return { ms: end.sentence, rule: "sentence" };
  return { ms: end.open, rule: "open" };
}
