/**
 * The user's words that come close together go to the brain as one message, and a reply to words
 * they have since followed up never plays (Tim, 1 Dec: "if I'm sending multiple messages, then you
 * have to also look at all of them together and not answer each of them individually"). Pure, so
 * scripts/coalesce tests it; VoiceHost and the outbox use it.
 */

// After their last utterance, this much quiet before the words go: more words in it join them.
export const COALESCE_QUIET_MS = 600;
// The first words never wait longer than this for more (they talk on and on, or noise holds the floor).
export const COALESCE_MAX_MS = 6_000;
// Earlier messages still waiting for an answer: no more than this many, none older than this.
export const UNANSWERED_MAX = 4;
export const UNANSWERED_MAX_AGE_MS = 180_000;
const UNANSWERED_CHARS = 140;

type Coalescible = {
  readonly id: string;
  readonly text: string;
  readonly at: number;
  readonly recording: unknown;
  readonly images: ReadonlyArray<unknown>;
  readonly files: ReadonlyArray<unknown>;
};

/**
 * The words at the head of the outbox that may go as one message: spoken in this page, never tried
 * yet (a resend of words T3 may have taken keeps its ids), plain text. Empty when the head isn't.
 */
export function coalescibleRun<T extends Coalescible>(
  held: ReadonlyArray<T>,
  mergeable: ReadonlySet<string>,
): T[] {
  const run: T[] = [];
  for (const words of held) {
    const plain =
      words.recording === null && words.images.length === 0 && words.files.length === 0;
    if (!plain || !mergeable.has(words.id) || words.text.trim() === "") break;
    run.push(words);
  }
  return run;
}

/** Whether the head's words wait for more: the user still talks, or their last words are too fresh. */
export function waitForMore(
  run: ReadonlyArray<{ readonly at: number }>,
  now: number,
  userTalking: boolean,
): boolean {
  const first = run[0];
  const last = run.at(-1);
  if (first === undefined || last === undefined) return false;
  if (now - first.at >= COALESCE_MAX_MS) return false;
  return userTalking || now - last.at < COALESCE_QUIET_MS;
}

/** Utterances joined into one message, in the order they were said. */
export const joinedText = (texts: ReadonlyArray<string>) =>
  texts
    .map((text) => text.trim())
    .filter((text) => text !== "")
    .join(" ");

/**
 * A reply that started before the user's newest words is to something they have since followed
 * up: it never plays (their newer message brings it back to the brain). `asked` is when their
 * newest words reached the thread (server time), undefined while they're not there yet: then
 * every reply still coming is from before them. Replies opening on `[new topic]` bring something in
 * from outside and wait for the answer instead (topicHold).
 */
export function supersededReply(
  replyStartedAt: number,
  opensTopic: boolean,
  asked: number | undefined,
): boolean {
  if (opensTopic) return false;
  return asked === undefined || replyStartedAt < asked;
}

export type Unanswered = { readonly messageId: string; readonly text: string; readonly at: number };

/** The earlier messages still unanswered when new words go, minus those words (shortened, newest last). */
export function unansweredLines(
  pending: ReadonlyArray<Unanswered>,
  messageId: string,
  now: number,
): string[] {
  return pending
    .filter((entry) => entry.messageId !== messageId && now - entry.at < UNANSWERED_MAX_AGE_MS)
    .slice(-UNANSWERED_MAX)
    .map(({ text }) => {
      const line = text.replace(/\s+/g, " ").trim();
      return line.length > UNANSWERED_CHARS
        ? `${line.slice(0, UNANSWERED_CHARS).trimEnd()}…`
        : line;
    })
    .filter((line) => line !== "");
}

/** `[unanswered: "a…" · "b…"]\n` for the message's tags, "" when nothing waits. */
export const unansweredTag = (lines: ReadonlyArray<string>) =>
  lines.length === 0
    ? ""
    : `[unanswered: ${lines.map((line) => `"${line.replace(/[[\]"]/g, "")}"`).join(" · ")}]\n`;
