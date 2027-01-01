/**
 * Holds what the brain brings in from outside (`[new topic]` parts) during a call. None of it ever plays by
 * itself, at no pause and however long it waits (Tim, 1 Jan: "We're talking about one topic, I cannot switch
 * to another one. … not automatically"): it waits in silence, in the chat and as a number on the bar, until
 * the user asks for it ("updates", a tap) or the brain's reply brings it on (`[play: name]`), one at a time.
 * Before that it came at the next pause (31 Dec), after a quiet minute (1 Dec), or not at all.
 */

// No answer to their words in this long (a failed turn, a brain that stayed silent): what they asked for plays.
export const ANSWER_WAIT_MS = 45_000;
// Quiet between the end of what was heard (its echo tail over) and a topic, so it never runs into the answer.
export const TOPIC_GAP_MS = 600;
// Cut before they could hear it, a topic waits again; later than this it stays unsaid.
export const FALSE_START_MS = 1_000;

export type TopicSentence = {
  readonly text: string;
  readonly topic: string | undefined;
  readonly switching: boolean;
  /** Which `[new topic]` part of which reply it belongs to; its sentences stay together. */
  readonly part: string;
};

export class TopicHold {
  private held: TopicSentence[] = [];
  private awaitingSince: number | null = null;
  private busyAt = Number.NEGATIVE_INFINITY;
  /** The part playing now: its later sentences follow it straight away. */
  private playing: string | null = null;
  /** The part that played before the user's words: what still comes of it goes before the others held. */
  private halfway: string | null = null;
  /** What was asked for: one part, or (`part` null) the first; `atOnce` doesn't wait for an answer. */
  private wanted: { readonly part: string | null; readonly atOnce: boolean } | null = null;

  /** The user asked for what waits (`part` null: the first), or the brain's reply brings one on. */
  want(part: string | null = null, atOnce = true): void {
    this.wanted = { part, atOnce };
  }

  /**
   * The user's words went to the brain. Topics wait on; the first follows the answer if the words `ask` for
   * them. With `drop` (they turn them away) the parts are handed back, never to play.
   */
  awaitAnswer(now: number, drop = false, ask = false): string[] {
    this.awaitingSince = now;
    this.wanted = ask ? { part: null, atOnce: false } : null;
    this.pause();
    if (!drop) return [];
    const dropped = this.parts;
    this.held = [];
    return dropped;
  }

  /** The brain's answer to their words is complete (it may still be playing). */
  answered(): void {
    this.awaitingSince = null;
  }

  /** The part playing now doesn't go straight on: what else of it comes waits. */
  pause(): void {
    this.halfway = this.playing ?? this.halfway;
    this.playing = null;
  }

  /** The parts held, in the order they play. */
  get parts(): string[] {
    return [...new Set(this.held.map(({ part }) => part))];
  }

  /** How many topics are held. */
  get count(): number {
    return this.parts.length;
  }

  private awaiting(now: number): boolean {
    return this.awaitingSince !== null && now - this.awaitingSince < ANSWER_WAIT_MS;
  }

  /** Takes a `[new topic]` sentence to wait (true); false for more of the part that plays now. */
  hold(sentence: TopicSentence): boolean {
    if (sentence.part === this.playing) return false;
    // With the rest of its part: another result may have come in since (a part still being written).
    const last = this.held.findLastIndex(({ part }) => part === sentence.part);
    const end = sentence.part === this.halfway ? 0 : this.held.length;
    this.held.splice(last < 0 ? end : last + 1, 0, sentence);
    return true;
  }

  /**
   * The user talked over a topic: cut before they could hear it, `rest` waits again, before the others.
   * False when they had begun to hear it; then it stays unsaid.
   */
  giveBack(rest: ReadonlyArray<TopicSentence>, heardMs: number): boolean {
    const part = rest[0]?.part;
    if (part === undefined || heardMs >= FALSE_START_MS) return false;
    if (this.playing === part) this.playing = null;
    this.held = [...rest, ...this.held];
    return true;
  }

  /** The sentences of the topic that was asked for, once nothing else is heard; none when none was. */
  next(busy: boolean, now: number): TopicSentence[] {
    if (busy) this.busyAt = now;
    const { wanted } = this;
    if (wanted === null || busy || now - this.busyAt < TOPIC_GAP_MS) return [];
    if (!wanted.atOnce && this.awaiting(now)) return [];
    // One for each time they ask.
    this.wanted = null;
    const chosen = wanted.part ?? this.held[0]?.part;
    const topic = this.held.filter(({ part }) => part === chosen);
    if (topic.length === 0) return [];
    this.held = this.held.filter(({ part }) => part !== chosen);
    this.playing = chosen!;
    this.busyAt = now;
    return topic;
  }

  /** This part never plays: the user read it, or stopped it. */
  drop(part: string): void {
    this.held = this.held.filter((sentence) => sentence.part !== part);
    if (this.playing === part) this.playing = null;
  }

  clear(): void {
    this.held = [];
    this.awaitingSince = null;
    this.playing = null;
    this.halfway = null;
    this.wanted = null;
  }
}

const UNHEARD_MAX = 4;
const UNHEARD_CHARS = 140;

/** One line, shortened, for a message's tags. */
export function opening(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > UNHEARD_CHARS ? `${line.slice(0, UNHEARD_CHARS).trimEnd()}…` : line;
}

/**
 * The answers the brain wrote and the user didn't hear (cut off, or they spoke before it played), one
 * shortened line per reply, newest last, for their next message's tag (brief.ts): the brain has the
 * full text and decides what still matters. Results from outside have lines of their own (results.ts).
 */
export function unheardLines(replies: ReadonlyArray<ReadonlyArray<string>>): string[] {
  const lines = [
    ...new Set(replies.map((sentences) => opening(sentences.join(" "))).filter((line) => line !== "")),
  ];
  const left = lines.length - UNHEARD_MAX;
  return left > 0 ? [`(${left} more before these)`, ...lines.slice(-UNHEARD_MAX)] : lines;
}

/**
 * A reply silenced because the user's voice came over it: quiet again within `releaseMs` it was a cough
 * and goes on; still talking `maxMs` after the hold, it is their turn and the reply stops.
 */
export function heldReply(
  now: number,
  heldAt: number,
  voiceAt: number,
  releaseMs: number,
  maxMs: number,
): "wait" | "release" | "stop" {
  if (now - Math.max(voiceAt, heldAt) >= releaseMs) return "release";
  return now - heldAt >= maxMs ? "stop" : "wait";
}
