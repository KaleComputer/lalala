/**
 * Holds what the brain brings in from outside (`[new topic]` parts) while the user's own turn is
 * open: they talk, their words are on their way, or the answer to them hasn't been heard yet ("I'm
 * talking with you, I'm expecting an answer"). Then the topics play one at a time, in order.
 */

// No answer to their words in this long (a failed turn, a brain that stayed silent): the topics go.
export const ANSWER_WAIT_MS = 45_000;
// Quiet between the end of what was heard and a held topic, so it never runs into the answer.
export const TOPIC_GAP_MS = 1_200;

export type TopicSentence = {
  readonly text: string;
  readonly topic: string | undefined;
  readonly switching: boolean;
  /** Which `[new topic]` part of which reply it belongs to; its sentences stay together. */
  readonly part: string;
  /** When the brain started the reply it is from (thread time), to tell older replies from newer. */
  readonly at?: number;
};

export class TopicHold {
  private held: TopicSentence[] = [];
  private awaitingSince: number | null = null;
  private busyAt = Number.NEGATIVE_INFINITY;
  /** The part playing now: its later sentences follow it straight away. */
  private playing: string | null = null;
  /** Quiet needed before a held topic plays (labs "One thing at a time" raises it: oneThing.ts). */
  private quietMs = TOPIC_GAP_MS;
  /** The user asked for what's waiting: held topics follow the answer after the short gap. */
  private asked = false;
  /** Start of the newest brain reply that was not held (an answer, or a topic that played). */
  private newestAt = Number.NEGATIVE_INFINITY;

  /** How long the talk must be quiet before a held topic plays. */
  setQuiet(ms: number): void {
    this.quietMs = Math.max(TOPIC_GAP_MS, ms);
  }

  /**
   * The user's words went to the brain: later topics wait for its answer. The topics still held stay
   * and follow the answer, unless `drop` (their words replace them): then they are handed back (each
   * one's sentences), never to play by themselves.
   */
  awaitAnswer(now: number, drop = true, asksForWaiting = false): string[][] {
    this.awaitingSince = now;
    this.asked = asksForWaiting;
    if (!drop) return [];
    const dropped = this.held.splice(0);
    this.playing = null;
    return [...new Set(dropped.map(({ part }) => part))].map((part) =>
      dropped.filter((sentence) => sentence.part === part).map(({ text }) => text),
    );
  }

  /** The brain's answer to their words is complete (it may still be playing). */
  answered(): void {
    this.awaitingSince = null;
  }

  /**
   * A newer brain reply exists (Tim, 14 Dec: "before you send me an update, check again if we already
   * talked about it"; a held "Astra lead: …" played 23 minutes and many replies later). A held part
   * from an older reply never plays once a reply started after it is heard, unless the user asked for
   * what's waiting; nor does one on the same topic ("Astra lead") from before a newer reply, held or
   * not. They are handed back (each one's sentences) for the next message's `[unheard: …]`: the
   * brain has the full text and decides what still matters. `held` is a newer reply that waits too.
   */
  supersede(at: number, topic: string | undefined, held = false): string[][] {
    if (!held) this.newestAt = Math.max(this.newestAt, at);
    const labels = new Map<string, string | undefined>();
    for (const sentence of this.held)
      if (!labels.has(sentence.part)) labels.set(sentence.part, sentence.topic);
    const stale = (sentence: TopicSentence): boolean => {
      if (sentence.at === undefined || sentence.at >= at) return false;
      if (topic !== undefined && labels.get(sentence.part) === topic) return true;
      return !held && !this.asked;
    };
    const dropped = this.held.filter(stale);
    if (dropped.length === 0) return [];
    this.held = this.held.filter((sentence) => !stale(sentence));
    return [...new Set(dropped.map(({ part }) => part))].map((part) =>
      dropped.filter((sentence) => sentence.part === part).map(({ text }) => text),
    );
  }

  /** A topic from a reply older than the newest heard one: it is never held or played. */
  outdated(sentence: TopicSentence): boolean {
    return (
      sentence.at !== undefined &&
      sentence.part !== this.playing &&
      !this.asked &&
      sentence.at < this.newestAt
    );
  }

  /** How many topics are held. */
  get count(): number {
    return new Set(this.held.map((sentence) => sentence.part)).size;
  }

  awaiting(now: number): boolean {
    return this.awaitingSince !== null && now - this.awaitingSince < ANSWER_WAIT_MS;
  }

  /**
   * Takes a `[new topic]` sentence if it has to wait (true); `busy` is the user having the floor or
   * something still being heard.
   */
  hold(sentence: TopicSentence, busy: boolean, now: number): boolean {
    if (busy) this.busyAt = now;
    if (sentence.part === this.playing) return false;
    if (this.held.length > 0 || busy || this.awaiting(now)) {
      this.held.push(sentence);
      return true;
    }
    this.playing = sentence.part;
    return false;
  }

  /** The next held topic's sentences once it may play (after the answer and a gap), else none. */
  next(busy: boolean, now: number): TopicSentence[] {
    if (busy) {
      this.busyAt = now;
      return [];
    }
    const first = this.held[0];
    const gap = this.asked ? TOPIC_GAP_MS : this.quietMs;
    if (first === undefined || this.awaiting(now) || now - this.busyAt < gap) return [];
    const end = this.held.findIndex((sentence) => sentence.part !== first.part);
    const topic = this.held.splice(0, end < 0 ? this.held.length : end);
    // One asked-for result at a time: the next waits for the quiet again, or for them to ask again.
    this.asked = false;
    this.playing = first.part;
    this.busyAt = now;
    return topic;
  }

  clear(): void {
    this.held = [];
    this.awaitingSince = null;
    this.playing = null;
    this.asked = false;
    this.newestAt = Number.NEGATIVE_INFINITY;
  }
}

const UNHEARD_MAX = 4;
const UNHEARD_CHARS = 140;

/**
 * What the brain wrote and the user didn't hear (cut off, or he spoke before it played), one shortened
 * line per reply or topic, newest last, for his next message's tag (brief.ts): the brain has the
 * full text and decides what still matters.
 */
export function unheardLines(replies: ReadonlyArray<ReadonlyArray<string>>): string[] {
  const lines = replies
    .map((sentences) => sentences.join(" ").replace(/\s+/g, " ").trim())
    .filter((line) => line !== "")
    .map((line) =>
      line.length > UNHEARD_CHARS ? `${line.slice(0, UNHEARD_CHARS).trimEnd()}…` : line,
    );
  return [...new Set(lines)].slice(-UNHEARD_MAX);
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
