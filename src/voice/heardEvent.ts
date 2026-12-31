/** A reply's sentences played to the end in a call (player.ts sends it; the away inbox hears it). */
export const HEARD_EVENT = "lalala:heard";
/** The same, each with the `[new topic]` part it belongs to: two results can end on the same words (results.ts). */
export const HEARD_SAID_EVENT = "lalala:heard-said";
/** A sentence given to the voice, and the `[new topic]` part it is from, if any. */
export type Said = { readonly text: string; readonly part?: string };
