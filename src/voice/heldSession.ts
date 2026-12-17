// Which held words this page may send on its own (17 Dec: a background-restored iPhone Chrome tab sent
// three messages from the day before into the brain as if Tim had just said them).
//
// Every page load is a session. Words held by this page carry its session and go on their own: a send
// still in flight (offline, a failing link, a recording waiting for speech) keeps retrying for as long as
// this page lives. Words a reload, a restored tab or another tab left behind carry another session (or
// none, from before this) and never go on their own, whatever their age: the chat shows them with when
// they were said, and only a tap on Send (adoptWords: they join this session) or Drop decides.
// No imports: chatOutbox (first load), voiceOutbox and the node tests share it.

declare global {
  /** This page load's session: shared by chatOutbox and voiceOutbox (separate chunks). */
  var __lalalaHeldSession: string | undefined;
}

const newSession = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** This page load's session id. */
export function pageSession(): string {
  return (globalThis.__lalalaHeldSession ??= newSession());
}

type Sessioned = { readonly session?: string | undefined };

/** Held by this page (or sent by a tap here): it goes on its own. */
export const ownHeld = (words: Sessioned): boolean => words.session === pageSession();

/** Left by an earlier page or another tab: it waits for Send or Drop. */
export const restoredHeld = (words: Sessioned): boolean => !ownHeld(words);

/** When the words joined this page's line: when said, or when a tap sent restored words. */
export const heldSince = (words: { readonly at: number; readonly adoptedAt?: number | undefined }): number =>
  words.adoptedAt ?? words.at;

/** The page's own held words, oldest first: what the sender may try. */
export function ownHeldWords<T extends Sessioned>(held: ReadonlyArray<T>): ReadonlyArray<T> {
  return held.every(ownHeld) ? held : held.filter(ownHeld);
}

/** The next typed words the chat's sender tries: this page's own, never a restored one. */
export function nextTypedToSend<T extends Sessioned & { readonly recording: unknown }>(
  held: ReadonlyArray<T>,
): T | undefined {
  return held.find((words) => words.recording === null && ownHeld(words));
}

/** What the chat shows for restored words: their text, else what was heard of the recording so far. */
export function restoredText(words: { readonly text: string; readonly recording: unknown }): string {
  if (words.text.trim() !== "") return words.text;
  const recording = words.recording as { readonly info?: { readonly partial?: unknown } } | null;
  const partial = typeof recording?.info?.partial === "string" ? recording.info.partial.trim() : "";
  return partial !== "" ? partial : words.recording !== null ? "A recording" : "";
}

/** "Said 07:34", or with the day when it wasn't today: "Said 16 Dec, 19:02". */
export function saidWhen(at: number, now: number): string {
  const said = new Date(at);
  const today = new Date(now);
  const pad = (n: number) => `${n < 10 ? "0" : ""}${n}`;
  const clock = `${pad(said.getHours())}:${pad(said.getMinutes())}`;
  if (said.toDateString() === today.toDateString()) return `Said ${clock}`;
  const day = said.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return `Said ${day}, ${clock}`;
}
