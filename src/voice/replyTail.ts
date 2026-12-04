/**
 * No deaf gap after a reply (Tim, 4 Dec: "when you stop talking and before I can answer, there's some
 * time in between where you don't record me … if I'm starting to talk, this immediately counts as my
 * response"). That day his "keep" and "remove" right after "Keep or remove?" vanished: the reply's echo
 * tail (ECHO_TAIL_MS after its last sample) ran a probe that needed the barge-in bar, and when the tail
 * ended without the gate open the probe's audio was thrown away, so a one-word answer said in it was
 * gone and the turn after it started without its first syllables. These are the pure decisions that
 * keep that audio as his turn, and that let his first word over a held reply stop it.
 */
// The reply's sound still reaches the mic this long after its last scheduled sample (a Bluetooth
// route's latency and the room): voice heard later in the echo tail is Tim, not the reply.
export const TAIL_SETTLE_MS = 250;
// This much of his voice in the settled tail makes the tail's audio his turn.
export const TAIL_VOICE_MS = 100;
// A hold's own echo (the route's buffered audio) stops this soon after it; voice over the held reply
// for longer is Tim.
export const HELD_ECHO_MS = 300;
// A turn the voice comb heard this much of is transcribed even when the voice detector missed it
// (4 Dec: "remove" over a hearing-aid mic came back as no words at all).
export const FORCE_VOICE_MS = 200;

/** One frame of the probe: Tim's voice in the tail, after the reply's own sound has settled. */
export function tailVoiceFrame(f: {
  readonly now: number;
  readonly speaking: boolean;
  readonly audibleUntil: number;
  readonly vadVoice: boolean;
  readonly close: boolean;
  readonly voiceLike: boolean;
}): boolean {
  if (f.speaking || f.now < f.audibleUntil + TAIL_SETTLE_MS) return false;
  return f.vadVoice || (f.close && f.voiceLike);
}

/**
 * The echo tail is over while a probe runs: its audio becomes Tim's turn when he is talking now or
 * talked in the settled tail. Never thrown away then.
 */
export function probeBecomesTurn(f: {
  readonly replyAudible: boolean;
  readonly close: boolean;
  readonly voiceLike: boolean;
  readonly tailVoiceMs: number;
}): boolean {
  if (f.replyAudible) return false;
  return (f.close && f.voiceLike) || f.tailVoiceMs >= TAIL_VOICE_MS;
}

/**
 * Tim talked over the held (silent) reply past its echo: his words (speechText's isHeldAnswer) stop
 * it, even a word the reply said ("Keep or remove?" → "remove").
 */
export function heldVoiceIsTim(heldVoiceMs: number): boolean {
  return heldVoiceMs >= HELD_ECHO_MS;
}

/** Whether a finished turn is transcribed even though the voice detector heard no speech in it. */
export function forceTranscript(voiceMs: number): boolean {
  return voiceMs >= FORCE_VOICE_MS;
}
