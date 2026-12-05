// Backchannels ("okay", "yeah, got it"): words that follow a reply up with nothing new. Apart from the
// call (speech.ts) so a typed send can ask without loading the microphone's code.

// Backchannels never cut a reply off (ElevenLabs' interruption ignore terms, which Presence uses).
export const BACKCHANNEL = new Set([
  "ok",
  "okay",
  "right",
  "sure",
  "yes",
  "yeah",
  "yep",
  "mhm",
  "mm",
  "hmm",
  "uh",
  "huh",
  "alright",
  "cool",
  "nice",
  "got",
  "it",
]);

/** Words that are only a backchannel ("okay", "yeah, got it"): they follow a reply up with nothing new. */
export function isBackchannelOnly(text: string): boolean {
  const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
  return words.length > 0 && words.every((word) => BACKCHANNEL.has(word));
}
