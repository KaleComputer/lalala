/**
 * What the bar may say when something fails. Our own messages pass through; the browser's raw errors
 * never do (Safari's "The string did not match the expected pattern." is its JSON parse error for an
 * empty 502 while lalala restarts, "Load failed" a fetch that never reached it).
 */

export const UNREACHABLE_TEXT = "Lost the connection to lalala. Reconnecting…";
/** The link is down (voiceLink): the user's words wait in the outbox until it is back. */
export const OFFLINE_TEXT = "Offline. Holding your words until the connection is back.";
/** Down because the front door's login ran out: a tap signs in on a new tab, the words wait here. */
export const SIGNED_OUT_TEXT =
  "Signed out of the phone link. Holding your words: tap to sign in again.";
/** The brain's provider is retrying its request (T3's provider retry item): no reply is coming yet. */
export const BRAIN_RETRY_TEXT = "Claude isn't answering. Trying again…";
/** The outbox's oldest words keep failing while lalala answers; it keeps trying, a tap tries now. */
export const NOT_SENT_TEXT = "Your words aren't sent yet. Still trying.";
/** Words wait in the outbox past a normal send (a recording waiting for speech, a slow send): kept, not lost. */
export const HELD_TEXT = "Holding your words until they're sent.";
/** How long a plain request to lalala may go unanswered: a phone between networks queues it forever. */
export const REQUEST_TIMEOUT_MS = 8_000;

/**
 * `work`, or "timeout" once `ms` passed. A send on a dead link never settles by itself; before this
 * the drain waited on it forever, so the retry timer and the retry button did nothing (9 Dec).
 */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
const UNKNOWN_TEXT = "Something went wrong in the call; the voice log has the details.";

/** Lalala didn't answer, or answered with something unreadable: a restart or a dropped network. */
export class VoiceUnreachable extends Error {
  constructor() {
    super(UNREACHABLE_TEXT);
    this.name = "VoiceUnreachable";
  }
}

/** A 502/503/504 is lalala (or its phone front door) without a server behind it. */
export const isGatewayStatus = (status: number) =>
  status === 502 || status === 503 || status === 504;

/** The response's JSON body; `{}` when it has none or it isn't JSON (never the browser's parse error). */
export async function readJson<T extends object>(response: Response): Promise<Partial<T>> {
  try {
    const value: unknown = JSON.parse(await response.text());
    return typeof value === "object" && value !== null ? (value as Partial<T>) : {};
  } catch {
    return {};
  }
}

/** Words for the bar: our own and the server's messages as they are; what the browser itself threw
    (a TypeError, SyntaxError or DOMException) never. */
export function voiceErrorText(cause: unknown): string {
  if (cause instanceof VoiceUnreachable) return cause.message;
  if (cause instanceof DOMException || cause instanceof TypeError || cause instanceof SyntaxError)
    return UNKNOWN_TEXT;
  if (cause instanceof Error && cause.message !== "") return cause.message;
  if (typeof cause === "string" && cause !== "") return cause;
  return UNKNOWN_TEXT;
}

/** The voice doesn't fit in the phone's memory: replies come without sound. */
export const VOICE_MEMORY_TEXT =
  "No voice: not enough memory on this phone. Close lalala completely and open it again. Replies are in the chat.";
/** The same for hearing him in this browser. */
export const HEARING_MEMORY_TEXT =
  "Not enough memory to hear you on this phone right now. Still trying. You can type.";
/** Long into a call and the voice still isn't there, whatever the cause. */
export const VOICE_SLOW_TEXT = "The voice is still loading. Replies are in the chat.";

/** What the bar shows for an error: a short tag, an optional hint, and the plain sentence a reader hears. */
export type ErrorTag = { readonly tag: string; readonly hint: string | null; readonly said: string };

/**
 * The bar's words for an error message: a few plain words on its tag beside the glitch, never the raw
 * message (it may name a script or a host; the voice log keeps it) and never a command to run. Out of a
 * call a tap starts it again; in a call the next words try again on their own.
 */
export function errorTag(message: string, live: boolean): ErrorTag {
  const retry = live ? "Retrying" : "Tap to retry";
  const again = live ? " It tries again on its own." : " Tap to try again.";
  if (message === SIGNED_OUT_TEXT)
    return {
      tag: "Signed out",
      hint: "Tap to sign in",
      said: "The phone link's login ran out. Your words are held. Tap to sign in on a new tab.",
    };
  if (message === NOT_SENT_TEXT)
    return {
      tag: "Not sent yet",
      hint: "Still trying · tap to retry",
      said: "Your words aren't sent yet. They're held and it keeps trying. Tap to try now.",
    };
  if (message.startsWith(VOICE_MEMORY_TEXT))
    return { tag: "No voice", hint: "Close lalala fully and reopen it", said: message };
  if (message === HEARING_MEMORY_TEXT)
    return { tag: "Can't hear you", hint: "Still trying · you can type", said: message };
  if (message === VOICE_SLOW_TEXT)
    return { tag: "No voice yet", hint: "Still loading · replies are in the chat", said: message };
  if (/timed out|socket closed|didn.t answer/i.test(message))
    return {
      tag: "Speech didn't answer",
      hint: retry,
      said: `The speech service didn't answer in time.${again}`,
    };
  if (/local speech|speech down|models?\b.*\b(load|fail)|speech\.sh|npm run speech/i.test(message))
    return {
      tag: "Voice models didn't load",
      hint: retry,
      said: `The voice models didn't load.${again}`,
    };
  if (/not enough memory/i.test(message))
    return { tag: "Not enough memory", hint: "Still trying", said: message };
  if (/microphone is in use/i.test(message))
    return { tag: "Mic in use", hint: "Starts once it's free", said: message };
  if (/no microphone/i.test(message))
    return { tag: "No mic found", hint: "Tap to retry", said: message };
  if (/not enough storage/i.test(message))
    return { tag: "Not enough storage", hint: "Use a normal window", said: message };
  if (/microphone|\bmic\b|notallowed|permission/i.test(message))
    return {
      tag: "Mic blocked",
      hint: "Allow it in the browser",
      said: "The browser blocked the microphone. Allow it in the browser's site settings.",
    };
  if (/default model/i.test(message))
    return { tag: "No model picked", hint: "Pick one in settings", said: message };
  if (/elevenlabs/i.test(message))
    return { tag: "ElevenLabs not set up", hint: null, said: "ElevenLabs isn't set up here." };
  if (/project/i.test(message))
    return { tag: "No voice project", hint: null, said: "There is no voice project here yet." };
  return { tag: "No signal", hint: retry, said: `Something went wrong in the call.${again}` };
}
