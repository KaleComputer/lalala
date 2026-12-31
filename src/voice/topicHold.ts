/**
 * Holds what the brain brings in from outside (`[new topic]` parts) while the user's own turn is
 * open: they talk, their words are on their way, or the answer to them hasn't been heard yet ("I'm
 * talking with you, I'm expecting an answer"). Then the topics play one at a time, in order.
 *
 * A held topic always plays (Tim, 31 Dec: "you did not tell me … then you say you told me"): until
 * then a newer answer of the brain threw every older held topic away, so in a running talk hardly any
 * was heard. It leaves unplayed only when the user says so ("stop", "not now"), read it, or cut it off:
 * once they have begun to hear it, it never starts again by itself. The chat keeps it marked then, and the
 * brain is told (results.ts).
 */

// No answer to their words in this long (a failed turn, a brain that stayed silent): the topics go.
export const ANSWER_WAIT_MS = 45_000;
// Quiet between the end of what was heard (its echo tail over) and a held topic, so it never runs into
// the answer. Short: on 31 Dec the user talked on 0.5 to 3 s after nearly every answer, and a topic that
// waited longer never got its turn.
export const TOPIC_GAP_MS = 600;
// A topic that this many answers went before waits for no longer pause any more.
const OVERDUE_ANSWERS = 2;
// A topic they had begun to hear never plays again by itself, not once (31 Dec: three updates he had cut
// off started again in one call). Only one cut before they could hear it (FALSE_START_MS) gets one more go.
export const MAX_FALSE_STARTS = 1;
export const FALSE_START_MS = 1_000;

export type TopicSentence = {
  readonly text: string;
  readonly topic: string | undefined;
  readonly switching: boolean;
  /** Which `[new topic]` part of which reply it belongs to; its sentences stay together. */
  readonly part: string;
};

const asks = (text: string) => /\?["'”’)\]]*$/.test(text.trim());

export class TopicHold {
  private held: TopicSentence[] = [];
  private awaitingSince: number | null = null;
  private busyAt = Number.NEGATIVE_INFINITY;
  /** The part playing now: its later sentences follow it straight away. */
  private playing: string | null = null;
  /** The part that played before the user's words: what still comes of it goes before the others held. */
  private halfway: string | null = null;
  /** Quiet needed after a question and after another topic (labs "One thing at a time": oneThing.ts). */
  private pauses = { question: TOPIC_GAP_MS, result: TOPIC_GAP_MS };
  /** What was said last: after a question the user gets time to answer it. */
  private last: "answer" | "question" | "result" = "answer";
  /** How many answers went before each part held. */
  private readonly passed = new Map<string, number>();
  /** The user asked for what's waiting: held topics follow the answer after the short gap. */
  private wanted = false;
  /** How often each part came back after a cut before it was heard. */
  private readonly returns = new Map<string, number>();

  /** How long the talk must be quiet after a question, and after another topic, before a held one plays. */
  setPauses(question: number, result: number): void {
    this.pauses = { question: Math.max(TOPIC_GAP_MS, question), result: Math.max(TOPIC_GAP_MS, result) };
  }

  /**
   * The user's words went to the brain: topics wait for its answer and follow it, unless `drop` (their
   * words turn them away): then their parts are handed back, never to play by themselves.
   */
  awaitAnswer(now: number, drop = false, asksForWaiting = false): string[] {
    this.awaitingSince = now;
    this.wanted = asksForWaiting;
    this.last = "answer";
    // What still comes of the topic before their words waits too: the answer goes first.
    this.pause();
    if (!drop) return [];
    const dropped = this.parts;
    this.held = [];
    return dropped;
  }

  /** The brain's answer to their words is complete (it may still be playing). */
  answered(): void {
    if (this.awaitingSince !== null)
      for (const part of this.parts) this.passed.set(part, (this.passed.get(part) ?? 0) + 1);
    this.awaitingSince = null;
  }

  /** The part playing now doesn't go straight on: what else of it comes waits. */
  pause(): void {
    this.halfway = this.playing ?? this.halfway;
    this.playing = null;
  }

  /** This sentence is being said (`result`: of a topic): after a question, a held topic leaves time to answer. */
  said(text: string, result = false): void {
    this.last = asks(text) ? "question" : result ? "result" : "answer";
  }

  /** The parts held, in the order they play. */
  get parts(): string[] {
    return [...new Set(this.held.map(({ part }) => part))];
  }

  /** How many topics are held. */
  get count(): number {
    return this.parts.length;
  }

  awaiting(now: number): boolean {
    return this.awaitingSince !== null && now - this.awaitingSince < ANSWER_WAIT_MS;
  }

  /** Quiet for long enough for `part` to play. */
  private quiet(part: string, now: number): boolean {
    const soon =
      this.wanted || this.last === "answer" || (this.passed.get(part) ?? 0) >= OVERDUE_ANSWERS;
    return now - this.busyAt >= (soon ? TOPIC_GAP_MS : this.pauses[this.last as "question" | "result"]);
  }

  /**
   * Takes a `[new topic]` sentence if it has to wait (true); `busy` is the user having the floor or
   * something still being heard.
   */
  hold(sentence: TopicSentence, busy: boolean, now: number): boolean {
    if (busy) this.busyAt = now;
    if (sentence.part === this.playing) return false;
    if (this.held.length > 0 || busy || this.awaiting(now) || !this.quiet(sentence.part, now)) {
      // With the rest of its part: another result may have come in since (a part still being written).
      const last = this.held.findLastIndex(({ part }) => part === sentence.part);
      const end = sentence.part === this.halfway ? 0 : this.held.length;
      this.held.splice(last < 0 ? end : last + 1, 0, sentence);
      return true;
    }
    this.playing = sentence.part;
    return false;
  }

  /**
   * The user talked over a topic before they could hear it: `rest` plays first at the next pause. False
   * when they had begun to hear it, or it came back already; then it stays unsaid.
   */
  giveBack(rest: ReadonlyArray<TopicSentence>, heardMs: number): boolean {
    const part = rest[0]?.part;
    if (part === undefined) return false;
    const so = this.returns.get(part) ?? 0;
    if (heardMs >= FALSE_START_MS || so >= MAX_FALSE_STARTS) return false;
    this.returns.set(part, so + 1);
    if (this.playing === part) this.playing = null;
    this.held = [...rest, ...this.held];
    return true;
  }

  /** The next held topic's sentences once it may play (after the answer and a pause), else none. */
  next(busy: boolean, now: number): TopicSentence[] {
    if (busy) {
      this.busyAt = now;
      return [];
    }
    const first = this.held[0];
    if (first === undefined || this.awaiting(now) || !this.quiet(first.part, now)) return [];
    const topic = this.held.filter(({ part }) => part === first.part);
    this.held = this.held.filter(({ part }) => part !== first.part);
    // One asked-for result at a time: the next waits for a pause again, or for them to ask again.
    this.wanted = false;
    this.playing = first.part;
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
    this.last = "answer";
    this.wanted = false;
    this.returns.clear();
    this.passed.clear();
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
