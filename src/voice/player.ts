/**
 * Speaks reply sentences in order through the session's AudioContext, streamed as raw PCM through
 * one analyser (the echo detector's level). A reply ends on the audio clock, never a wall timer:
 * iOS can interrupt the context mid-reply, so it is resumed, cut pieces replay, and every end is
 * logged with its cause.
 */
import { startWarmVoice, warmSpeak } from "./browserSpeech/browser";
import { soundGain } from "./extras/soundVolume";
import { voiceLog } from "./voiceLog";
import { voiceErrorText } from "./voiceErrors";
import { registerMeter } from "./memoryTrail";
import { narrowbandCall } from "./callRoute";
import {
  BUILT_IN_TOPIC_SOUND,
  modelVoice,
  replyVoice,
  subscribeSettings,
  syncedSettings,
  topicSoundUrl,
} from "./settingsStore";
import { HEARD_EVENT, HEARD_SAID_EVENT, type Said } from "./heardEvent";
import { FALSE_START_MS } from "./topicHold";
import {
  activeCaptionAt,
  finishOnAir,
  measureSpeechBounds,
  setOnAirState,
  wordSpans,
  type WordSpan,
} from "./onAir";

const TTS_SAMPLE_RATE = 24_000;
const FIRST_CHUNK_S = 0.05; // start quickly
const CHUNK_S = 0.2; // then 200 ms pieces
const SCHEDULE_AHEAD_S = 0.03;
// A piece that ends this much before its scheduled end was cut short (not by us).
const EARLY_END_S = 0.06;
// Give up on a context that will not run again after this long (then the reply ends, logged).
// Counted only while the page is visible: a reply cut by the phone going to the background waits.
const STALLED_GIVE_UP_MS = 20_000;
// A stall longer than this replays the cut sentence from its start (Tim lost its beginning).
const RESTART_SENTENCE_AFTER_MS = 1_500;
const RESUME_RETRY_MS = 400;

/** The `[new topic]` sound when no file is picked: a soft two-note chime at the player's sample rate. */
export function topicChime(rate: number): Float32Array<ArrayBuffer> {
  const notes = [
    { f: 880, at: 0, gain: 0.16 },
    { f: 1318.5, at: 0.09, gain: 0.13 },
  ];
  const out = new Float32Array(Math.round(rate * 0.6));
  for (const note of notes) {
    const start = Math.round(note.at * rate);
    for (let i = start; i < out.length; i += 1) {
      const t = (i - start) / rate;
      const attack = Math.min(1, t / 0.006);
      out[i] = (out[i] ?? 0) + note.gain * attack * Math.exp(-t / 0.12) * Math.sin(2 * Math.PI * note.f * t);
    }
  }
  return out;
}

type PlaybackEndCause = "finished" | "barge" | "ctx-interrupted" | "error" | string;

type ScheduledPiece = {
  readonly source: AudioBufferSourceNode;
  readonly samples: Float32Array<ArrayBuffer>;
  /** The sentence and chunk this piece plays, to replay a cut sentence from its start. */
  readonly sentence: QueuedSentence;
  readonly index: number;
  readonly startAt: number;
  readonly endAt: number;
};

type QueuedSentence = {
  readonly text: string;
  readonly part?: string;
  /** Opens a new topic: the topic sound plays right before it. */
  readonly newTopic: boolean;
  readonly queuedAt: number;
  started: boolean;
  readonly chunks: Float32Array<ArrayBuffer>[];
  speechStartS: number;
  speechTrailS: number;
  done: boolean;
  failed: boolean;
  wake: (() => void) | null;
};

type AiringSpan = {
  readonly sentence: QueuedSentence;
  readonly text: string;
  startAt: number;
  endAt: number;
  readonly speechStartS: number;
  readonly speechTrailS: number;
  readonly words: ReadonlyArray<WordSpan>;
  playedS: number;
};

const CAPTION_SYNC_MS = 40;

/** The bar's UPDATE label listens for this (VoiceBar); `detail` is how long it shows, in ms. */
export const TOPIC_EVENT = "lalala:topic";
/** Sentences whose audio played to the end (`detail`: their texts), for the away inbox's heard marks. */
export { HEARD_EVENT };
// The `[new topic]` parts the user has begun to hear, in any call or player of this page: a sentence said
// again after a voice switch or a new audio route counts from its first time.
const begun = new Set<string>();
export const hasBegun = (part: string) => begun.has(part);
const reportHeard = (said: ReadonlyArray<Said>) => {
  if (said.length === 0) return;
  for (const { part } of said) if (part !== undefined) begun.add(part);
  document.dispatchEvent(new CustomEvent(HEARD_EVENT, { detail: said.map(({ text }) => text) }));
  document.dispatchEvent(new CustomEvent(HEARD_SAID_EVENT, { detail: said.map(saidOf) }));
};
const saidOf = ({ text, part }: Said): Said => (part === undefined ? { text } : { text, part });
/** The default sound's length (soft-ping, 0.63 s): UPDATE's length when no sound plays. */
export const TOPIC_SOUND_FALLBACK_MS = 627;

const rms = (analyser: AnalyserNode, frame: Float32Array<ArrayBuffer>) => {
  analyser.getFloatTimeDomainData(frame);
  let sum = 0;
  for (const sample of frame) sum += sample * sample;
  return Math.sqrt(sum / frame.length);
};

export class SpeechPlayer {
  private readonly output: AnalyserNode;
  /** The voice alone, for the bar's wave: the topic sound is heard but never moves the wave. */
  private readonly wave: AnalyserNode;
  private readonly frame: Float32Array<ArrayBuffer>;
  private queue: QueuedSentence[] = [];
  private pieces = new Set<ScheduledPiece>();
  /** The reply taken off the air by hold(), in order, until release() or stop(). */
  private held: Array<{
    readonly samples: Float32Array<ArrayBuffer>;
    readonly sentence: QueuedSentence;
    readonly index: number;
  }> | null = null;
  /** Where the next piece starts on the context's clock. */
  private playhead = 0;
  /** Wakes the run's wait for the last piece to end. */
  private settled: (() => void) | null = null;
  /** The context stopped running mid-reply (performance time), null while it runs. */
  private stalledSince: number | null = null;
  private resumeTimer: number | null = null;
  /** Sentences whose speech failed in this run (the end is logged as "error"). */
  private failedInRun = 0;
  private aborter = new AbortController();
  private running = false;
  /** Bumped by stop(), so an interrupted run ends at its next await. */
  private generation = 0;
  /** When the audio scheduled so far stops being heard (performance time). */
  private endsAt = 0;
  /** The sentence being played, for the log when something cuts it off. */
  private current: string | null = null;
  /** This run's sentences and when each stops being heard (performance time), until reported. */
  private airing: Array<{ readonly sentence: QueuedSentence; until: number }> = [];
  /** Scheduled sentence windows on AudioContext.currentTime for playback-synced caption tracking. */
  private timeline: AiringSpan[] = [];
  private captionTimer: number | null = null;
  /** Sentences spoken in the last few seconds, to recognise our own words coming back. */
  // Kept until 15 s after each sentence's audio ends: a long reply is scheduled well ahead of being
  // heard, so its echo comes back long after the sentence was queued (2 Nov: Tim's 120-point reply cut itself off).
  private recent: Array<{ readonly text: string; until: number }> = [];
  /** The topic sound at the speech's rate, through the same path, so hold, replay and echo cover it. */
  private topicSound: Float32Array<ArrayBuffer> | null = null;
  /** The label of the last reply ("Chat", a thread title); a new player is a new call. */
  private lastTopic: string | null = null;
  private topicSoundName: string | null = null;
  private readonly stopFollowingSettings: () => void;
  private preparedVoice: string | null = null;
  private readonly stopMetering: () => void;

  /** The reply audio this call holds: queued PCM, and scheduled pieces (their PCM and AudioBuffer). */
  private audioMemory() {
    let bytes = 0;
    for (const sentence of this.queue) for (const chunk of sentence.chunks) bytes += chunk.byteLength;
    for (const piece of this.pieces) bytes += piece.samples.byteLength * 2;
    for (const piece of this.held ?? []) bytes += piece.samples.byteLength;
    return {
      MB: Math.round(bytes / 1e5) / 10,
      sentences: this.queue.length,
      pieces: this.pieces.size,
      context: this.context.state,
      rate: this.context.sampleRate,
    };
  }

  constructor(
    private readonly context: AudioContext,
    private readonly onSpeakingChange: (speaking: boolean) => void,
    private readonly onError: (message: string) => void,
  ) {
    this.output = context.createAnalyser();
    // Presence's wave reads a 2048-point spectrum (1024 bins) at the analyser's usual smoothing.
    this.output.fftSize = 2048;
    this.output.smoothingTimeConstant = 0.8;
    this.output.connect(context.destination);
    this.wave = context.createAnalyser();
    this.wave.fftSize = 2048;
    this.wave.smoothingTimeConstant = 0.8;
    // Silent, but pulled by the graph so it keeps analysing.
    const mute = context.createGain();
    mute.gain.value = 0;
    this.wave.connect(mute).connect(context.destination);
    this.frame = new Float32Array(this.output.fftSize);
    context.addEventListener("statechange", this.onContextState);
    this.stopMetering = registerMeter("audio", () => this.audioMemory());
    this.loadTopicSound();
    this.prepareVoice();
    // The topic sound and reply voice picked in the settings apply in the call already running.
    this.stopFollowingSettings = subscribeSettings(() => {
      this.loadTopicSound();
      this.prepareVoice();
      this.switchVoice();
    });
  }

  private heardVoice = `${replyVoice()} ${modelVoice(replyVoice()) ?? ""}`;
  /**
   * Another model or voice picked while a reply plays: what is still to come is spoken again in the
   * new one, from the sentence playing now (Tim, 16 Nov: hear the switch at once, a short gap is fine).
   */
  private switchVoice(): void {
    const now = `${replyVoice()} ${modelVoice(replyVoice()) ?? ""}`;
    if (now === this.heardVoice) return;
    this.heardVoice = now;
    if (!this.running && this.queue.length === 0) return;
    const rest = this.stop("voice switch");
    voiceLog("voice", "playback.voice-switch", { voice: now, sentences: rest.length });
    for (const { text, part } of rest) this.speak(text, undefined, false, part);
  }

  /** The reply voice loads with the call, so the first reply does not wait for it. */
  private prepareVoice(): void {
    const voice = replyVoice();
    if (voice === this.preparedVoice) return;
    this.preparedVoice = voice;
    startWarmVoice();
  }

  private loadTopicSound(): void {
    const name = syncedSettings().topicSound;
    if (name === this.topicSoundName) return;
    this.topicSoundName = name;
    this.topicSound = null;
    if (name === "none") return;
    const url = topicSoundUrl(name);
    if (name === BUILT_IN_TOPIC_SOUND || url === null) {
      this.topicSound = topicChime(TTS_SAMPLE_RATE);
      return;
    }
    void fetch(url)
      .then((response) => response.arrayBuffer())
      .then((bytes) => new OfflineAudioContext(1, 1, TTS_SAMPLE_RATE).decodeAudioData(bytes))
      .then((decoded) => {
        if (this.topicSoundName === name) this.topicSound = decoded.getChannelData(0).slice();
      })
      .catch((error: unknown) =>
        voiceLog("system", "error", { where: "topic-sound", message: String(error) }),
      );
  }

  /** Stops watching the context (the call ended). */
  dispose(): void {
    this.stopCaptionSync();
    this.stopFollowingSettings();
    this.stopMetering();
    this.context.removeEventListener("statechange", this.onContextState);
    if (this.resumeTimer !== null) window.clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
  }

  private startCaptionSync(): void {
    this.syncCaption();
    if (this.captionTimer !== null) return;
    this.captionTimer = window.setInterval(() => this.syncCaption(), CAPTION_SYNC_MS);
  }

  private stopCaptionSync(): void {
    if (this.captionTimer === null) return;
    window.clearInterval(this.captionTimer);
    this.captionTimer = null;
  }

  private syncCaption(): void {
    if (!this.running || this.held !== null || (this.context.state as string) !== "running") return;
    const hit = activeCaptionAt(this.timeline, this.context.currentTime);
    if (hit === null) return;
    this.current = hit.state.current;
    setOnAirState(hit.state);
  }

  private readonly onContextState = (): void => {
    const state = this.context.state as string;
    voiceLog("voice", "audio.context", {
      state,
      speaking: this.running,
      clock: Math.round(this.context.currentTime * 1000) / 1000,
      visibility: document.visibilityState,
    });
    if (state === "running") {
      const stalledMs = this.stalledSince === null ? 0 : performance.now() - this.stalledSince;
      if (this.stalledSince !== null) {
        voiceLog("voice", "playback.resumed", {
          afterMs: Math.round(stalledMs),
          current: this.current,
        });
      }
      this.stalledSince = null;
      // Back after a while (the phone was in the background): the cut sentence again from its
      // start, then the rest of the reply. A short glitch goes on from where it stopped.
      if (stalledMs >= RESTART_SENTENCE_AFTER_MS) this.recover("back after a stall", true);
      else this.recover("resumed");
      return;
    }
    if (state === "closed" || !this.running) return;
    // "interrupted" (iOS: a call, Siri, an audio route change) or "suspended": keep the reply, get
    // the context going again.
    this.stalledSince ??= performance.now();
    this.resumeContext();
  };

  /** Asks the context to run again until it does (iOS resumes once its interruption ends). */
  resumeContext(): void {
    if (this.resumeTimer !== null) return;
    const attempt = () => {
      this.resumeTimer = null;
      const state = this.context.state as string;
      if (state === "running" || state === "closed" || !this.running) return;
      this.context.resume().catch(() => {});
      this.resumeTimer = window.setTimeout(attempt, RESUME_RETRY_MS);
    };
    attempt();
  }

  /** The voice being played, for the bar's wave (not the topic sound). */
  get analyser(): AnalyserNode {
    return this.wave;
  }

  get speaking(): boolean {
    return this.running;
  }

  /** When the last scheduled audio ends (performance time); its echo is heard a little longer. */
  get audibleUntil(): number {
    return this.endsAt;
  }

  /** RMS of what is being played right now (the echo guard's level: the topic sound counts). */
  level(): number {
    return rms(this.output, this.frame);
  }

  /** RMS of the voice alone, for the bar's wave. */
  voiceLevel(): number {
    return rms(this.wave, this.frame);
  }

  recentlySpoken(withinMs = 15_000): ReadonlyArray<string> {
    const since = performance.now() - withinMs;
    this.recent = this.recent.filter((entry) => entry.until >= since);
    return this.recent.map((entry) => entry.text);
  }

  /**
   * Queues a sentence; `topic` is the label a reply opens with, given on its first sentence. The
   * sound plays only when the brain marked the reply as its own switch and the label changed. `part` is
   * the `[new topic]` part it is from.
   */
  speak(text: string, topic?: string, switching = false, part?: string): void {
    const newTopic = switching && topic !== undefined && topic !== this.lastTopic;
    if (topic !== undefined) this.lastTopic = topic;
    const sentence: QueuedSentence = {
      text,
      ...(part === undefined ? {} : { part }),
      newTopic,
      queuedAt: performance.now(),
      started: false,
      chunks: [],
      speechStartS: 0,
      speechTrailS: 0,
      done: false,
      failed: false,
      wake: null,
    };
    this.queue.push(sentence);
    void this.stream(sentence, this.aborter.signal);
    if (!this.running) void this.run();
  }

  /** Removes a queued sentence that has not started playing; true when one was dropped. */
  drop(text: string): boolean {
    const sentence = this.queue.find((entry) => entry.text === text && !entry.started);
    if (sentence === undefined) return false;
    this.queue = this.queue.filter((entry) => entry !== sentence);
    voiceLog("voice", "say.dropped", { text });
    sentence.wake?.();
    return true;
  }

  get holding(): boolean {
    return this.held !== null;
  }

  /** Silences the reply at once but keeps its place: Tim may be taking over (then stop or release). */
  hold(): void {
    if (!this.running || this.held !== null) return;
    const now = this.context.currentTime;
    const pending = [...this.pieces].sort((a, b) => a.startAt - b.startAt);
    for (const piece of pending) {
      piece.source.onended = null;
      try {
        piece.source.stop();
      } catch {
        // Not started yet.
      }
    }
    this.pieces.clear();
    this.playhead = 0;
    this.held = [];
    const holdingSentences = new Set(pending.map((piece) => piece.sentence));
    for (const span of this.timeline) {
      if (!holdingSentences.has(span.sentence)) continue;
      if (span.startAt < Infinity) {
        span.playedS = Math.max(0, Math.min(span.endAt - span.startAt, now - span.startAt));
      }
      span.startAt = Infinity;
    }
    for (const piece of pending) {
      const from = Math.floor(Math.max(0, now - piece.startAt) * this.rateOf(piece.index));
      if (piece.samples.length - from < 240) continue;
      this.held.push({
        samples: from === 0 ? piece.samples : piece.samples.slice(from),
        sentence: piece.sentence,
        index: piece.index,
      });
    }
    this.endOf(holdingSentences, new Set(this.held.map(({ sentence }) => sentence)), now);
    this.endsAt = performance.now();
    voiceLog("voice", "playback.hold", { current: this.current });
  }

  /**
   * Sentences taken off the air with nothing worth playing left of them (their last few ms) are over: they
   * don't come on again, so left as they are they would count as cut for the rest of the reply.
   */
  private endOf(
    taken: ReadonlySet<QueuedSentence>,
    goingOn: ReadonlySet<QueuedSentence>,
    now: number,
  ): void {
    for (const span of this.timeline) {
      if (!taken.has(span.sentence) || goingOn.has(span.sentence)) continue;
      span.startAt = now - span.playedS;
      span.endAt = now;
    }
  }

  /** Not Tim after all (no words of his): the reply goes on from where hold() took it. */
  release(): void {
    const held = this.held;
    if (held === null) return;
    this.held = null;
    for (const piece of held) this.schedule(piece.samples, piece.sentence, piece.index);
    for (const part of [...this.dropOnRelease]) this.dropPart(part);
    this.dropOnRelease.clear();
    voiceLog("voice", "playback.release", { current: this.current });
    this.wakeSettled();
  }

  /**
   * The sentence not heard to its end: the first on hold, else the first whose sound isn't over. (Under a
   * hold the clock runs on, so by the clock it was the one before: heard in full, and reported as cut.)
   */
  private cutAt(): number {
    const now = this.context.currentTime;
    return this.timeline.findIndex(({ startAt, endAt }) => startAt === Infinity || endAt > now);
  }

  /** What hasn't been heard to its end: by sentence, never by its words (two replies can end on the same question). */
  private unsaid(): Set<QueuedSentence> {
    const at = this.cutAt();
    return new Set([
      ...(at < 0 ? [] : this.timeline.slice(at).map(({ sentence }) => sentence)),
      // Came in while the reply was on hold: never on the timeline.
      ...(this.held ?? []).map(({ sentence }) => sentence),
      ...this.queue,
    ]);
  }

  /** The `[new topic]` parts it still has something to say of. */
  get partsLeft(): ReadonlySet<string> {
    return new Set([...this.unsaid()].flatMap(({ part }) => (part === undefined ? [] : [part])));
  }

  /** Parts dropped while the reply was on hold: gone when it goes on (a cough). */
  private readonly dropOnRelease = new Set<string>();
  /** Nothing more of this part plays, also the sentence it is at; what comes after it does. */
  dropPart(part: string): void {
    if (!this.partsLeft.has(part)) return;
    if (this.held !== null) {
      this.dropOnRelease.add(part);
      return;
    }
    const rest = this.stop("outdated").filter((said) => said.part !== part);
    for (const said of rest) this.speak(said.text, undefined, false, said.part);
  }

  /** How long the sentence playing (or on hold) has been heard. */
  heardMs(): number {
    const span = this.timeline[this.cutAt()];
    if (span === undefined) return 0;
    const seconds = span.startAt === Infinity ? span.playedS : this.context.currentTime - span.startAt;
    return Math.max(0, seconds) * 1000;
  }

  /**
   * Stops the reply now; `reason` goes to the session log (tap, barge-in, end of call). Returns the
   * sentences that were cut or not yet heard.
   */
  stop(reason = "stop"): Said[] {
    if (this.running || this.queue.length > 0) {
      voiceLog("voice", "playback.stop", {
        reason,
        cut: this.current,
        dropped: this.queue.slice(1).map((sentence) => sentence.text),
      });
    }
    const wasRunning = this.running;
    const at = this.cutAt();
    // Nothing on the timeline yet: the sentence just begun. All of it over: nothing was cut there.
    const cut = this.timeline.length === 0 ? this.current : (this.timeline[at]?.text ?? null);
    const unsaid = this.unsaid();
    const cutPart = this.timeline[at]?.sentence.part;
    if (cutPart !== undefined && this.heardMs() >= FALSE_START_MS) begun.add(cutPart);
    this.dropOnRelease.clear();
    const unheard = [...unsaid].map(saidOf);
    this.stopCaptionSync();
    this.timeline = [];
    finishOnAir();
    // What had already played out before the stop was heard; the rest wasn't (the times in `airing` run on
    // while the reply is on hold, so they alone don't tell).
    const now = performance.now();
    reportHeard(
      this.airing
        .filter(({ sentence, until }) => until <= now && !unsaid.has(sentence))
        .map(({ sentence }) => sentence),
    );
    this.airing = [];
    this.current = null;
    this.endsAt = 0;
    this.generation += 1;
    this.aborter.abort();
    this.aborter = new AbortController();
    for (const sentence of this.queue) sentence.wake?.();
    this.queue = [];
    this.held = null;
    this.silence();
    if (wasRunning) {
      this.logEnd(reason.startsWith("barge") ? "barge" : reason, { reason, cut });
    }
    this.setRunning(false);
    return unheard;
  }

  /** Stops and forgets every scheduled piece (ours, so their `ended` is not an early end). */
  private silence(): void {
    for (const piece of this.pieces) {
      piece.source.onended = null;
      try {
        piece.source.stop();
      } catch {
        // Never started (context suspended): nothing to stop.
      }
    }
    this.pieces.clear();
    this.playhead = 0;
    this.wakeSettled();
  }

  private wakeSettled(): void {
    const settled = this.settled;
    this.settled = null;
    settled?.();
  }

  private logEnd(cause: PlaybackEndCause, data: Record<string, unknown> = {}): void {
    voiceLog("voice", "playback.end", {
      cause,
      context: this.context.state,
      failed: this.failedInRun,
      ...data,
    });
  }

  private async stream(sentence: QueuedSentence, signal: AbortSignal): Promise<void> {
    const notify = () => {
      const wake = sentence.wake;
      sentence.wake = null;
      wake?.();
    };
    try {
      const voice = replyVoice();
      const renderStart = performance.now();
      const rendered = await warmSpeak(sentence.text);
      if (signal.aborted) return;
      const { samples } = rendered;
      const output = await this.toOutputRate(samples);
      if (signal.aborted) return;
      const timing = {
        renderMs: performance.now() - renderStart,
        audioMs: (samples.length / TTS_SAMPLE_RATE) * 1000,
        ...rendered.timing,
      };
      voiceLog("voice", "reply-voice.sentence", {
        voice,
        ...Object.fromEntries(
          Object.entries(timing).map(([key, value]) => [
            key,
            typeof value === "number" ? Math.round(value) : value,
          ]),
        ),
      });
      const bounds = measureSpeechBounds(output, this.context.sampleRate);
      sentence.speechStartS = bounds.speechStartS;
      sentence.speechTrailS = bounds.speechTrailS;
      this.chunk(sentence, output);
      notify();
    } catch (error) {
      sentence.failed = true;
      if (!signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        voiceLog("system", "error", {
          where: "tts",
          voice: replyVoice(),
          message,
        });
        this.onError(voiceErrorText(error));
      }
    } finally {
      sentence.done = true;
      notify();
    }
  }

  private async run(): Promise<void> {
    const generation = this.generation;
    if (!this.running) this.failedInRun = 0;
    this.setRunning(true);
    if ((this.context.state as string) !== "running") {
      this.stalledSince ??= performance.now();
      this.resumeContext();
    }
    while (this.queue.length > 0) {
      const sentence = this.queue[0]!;
      let played = 0;
      let announced = false;
      let heard: { readonly text: string; until: number } | null = null;
      const aired = { sentence, until: 0 };
      for (;;) {
        if (played < sentence.chunks.length) {
          if (!announced) {
            sentence.started = true;
            heard = { text: sentence.text, until: performance.now() };
            this.recent.push(heard);
            aired.until = heard.until;
            this.airing.push(aired);
            announced = true;
            this.current ??= sentence.text;
            voiceLog("voice", "say", {
              text: sentence.text,
              voice: replyVoice(),
              // From the sentence being queued to its first audio being scheduled.
              waitMs: Math.round(performance.now() - sentence.queuedAt),
            });
            if (sentence.newTopic) {
              // The bar shows UPDATE as the sound starts, for as long as the sound plays.
              const inMs = Math.max(0, this.playhead - this.context.currentTime) * 1000;
              const forMs =
                this.topicSound === null
                  ? TOPIC_SOUND_FALLBACK_MS
                  : Math.round((this.topicSound.length / TTS_SAMPLE_RATE) * 1000);
              window.setTimeout(
                () => document.dispatchEvent(new CustomEvent(TOPIC_EVENT, { detail: forMs })),
                inMs,
              );
            }
            if (sentence.newTopic && this.topicSound !== null) {
              const gain = soundGain();
              const sound = this.topicSound;
              this.schedule(
                gain === 1 ? sound : sound.map((sample) => sample * gain),
                sentence,
                -1,
              );
            }
          }
          this.schedule(sentence.chunks[played]!, sentence, played);
          aired.until = this.endsAt;
          if (heard !== null) heard.until = this.endsAt;
          played += 1;
          continue;
        }
        if (sentence.done) {
          if (sentence.failed) this.failedInRun += 1;
          break;
        }
        await new Promise<void>((resolve) => {
          sentence.wake = resolve;
        });
        if (generation !== this.generation) return;
        // Dropped before it started (drop()): go on with the next one.
        if (!this.queue.includes(sentence)) break;
      }
      if (this.queue[0] === sentence) this.queue.shift();
    }
    // The reply ends when its audio has really played: on the context's clock, not a wall timer.
    const cause = await this.played(generation);
    if (generation !== this.generation) return;
    if (this.queue.length > 0) return void this.run();
    this.logEnd(cause === "finished" && this.failedInRun > 0 ? "error" : cause, {
      last: this.current,
    });
    if (cause === "finished") reportHeard(this.airing.map(({ sentence }) => sentence));
    this.airing = [];
    this.stopCaptionSync();
    this.timeline = [];
    finishOnAir();
    this.current = null;
    this.setRunning(false);
  }

  /** Waits until every scheduled piece has played; "ctx-interrupted" if the context never came back. */
  private async played(generation: number): Promise<PlaybackEndCause> {
    let giveUpAt: number | null = null;
    for (;;) {
      if (generation !== this.generation) return "stopped";
      const running = (this.context.state as string) === "running";
      if (this.held !== null) {
        // On hold while Tim may be taking over: not finished, not stalled.
        await new Promise<void>((resolve) => {
          this.settled = resolve;
          window.setTimeout(resolve, 100);
        });
        this.settled = null;
        continue;
      }
      if (running && this.context.currentTime >= this.playhead - 0.005) {
        // Some WebKit builds drop `ended` for pieces that finished: the clock is the truth.
        this.pieces.clear();
        return "finished";
      }
      if (!running && this.stalledSince !== null) {
        if (document.visibilityState === "hidden") giveUpAt = null;
        else {
          giveUpAt ??= performance.now() + STALLED_GIVE_UP_MS;
          if (performance.now() > giveUpAt) {
            this.silence();
            return "ctx-interrupted";
          }
        }
      } else giveUpAt = null;
      await new Promise<void>((resolve) => {
        this.settled = resolve;
        const left = running ? (this.playhead - this.context.currentTime) * 1000 : 250;
        window.setTimeout(resolve, Math.min(250, Math.max(20, left)));
      });
      this.settled = null;
    }
  }

  /**
   * Puts back whatever an interruption cut short: every piece not yet fully played is stopped and
   * scheduled again, in order, from now: from where it stopped, or with `fromSentenceStart` from
   * the start of the sentence it was in (after a long stall Tim has lost its beginning).
   */
  private recover(why: string, fromSentenceStart = false): void {
    if ((this.context.state as string) !== "running" || this.pieces.size === 0) return;
    const now = this.context.currentTime;
    const cut = [...this.pieces].filter((piece) => piece.source.onended === null);
    if (cut.length === 0 && !fromSentenceStart) return;
    const pending = [...this.pieces].sort((a, b) => a.startAt - b.startAt);
    for (const piece of pending) {
      piece.source.onended = null;
      try {
        piece.source.stop();
      } catch {
        // Not started yet.
      }
    }
    this.pieces.clear();
    this.playhead = 0;
    let replayedS = 0;
    const first = pending[0]!;
    const rescheduling = new Set(pending.map((piece) => piece.sentence));
    for (const span of this.timeline) {
      if (!rescheduling.has(span.sentence)) continue;
      span.playedS =
        fromSentenceStart && span.sentence === first.sentence
          ? 0
          : span.startAt < Infinity
            ? Math.max(0, Math.min(span.endAt - span.startAt, now - span.startAt))
            : span.playedS;
      span.startAt = Infinity;
    }
    if (fromSentenceStart) {
      for (let index = 0; index < first.index; index += 1) {
        const chunk = first.sentence.chunks[index]!;
        replayedS += chunk.length / this.rateOf(index);
        this.schedule(chunk, first.sentence, index);
      }
    }
    const goingOn = new Set(fromSentenceStart ? [first.sentence] : []);
    for (const piece of pending) {
      const full = piece.sentence.chunks[piece.index] ?? piece.samples;
      const playedS = fromSentenceStart ? 0 : Math.max(0, now - piece.startAt);
      const samples = fromSentenceStart ? full : piece.samples;
      const from = Math.min(samples.length, Math.floor(playedS * this.rateOf(piece.index)));
      if (samples.length - from < 240) continue;
      const rest = from === 0 ? samples : samples.slice(from);
      replayedS += rest.length / this.rateOf(piece.index);
      this.schedule(rest, piece.sentence, piece.index);
      goingOn.add(piece.sentence);
    }
    this.endOf(rescheduling, goingOn, now);
    if (fromSentenceStart) {
      this.current = first.sentence.text;
      this.recent.push({ text: first.sentence.text, until: this.endsAt });
    }
    voiceLog("voice", "playback.replayed", {
      why,
      from: fromSentenceStart ? "sentence start" : "where it stopped",
      pieces: pending.length,
      seconds: Math.round(replayedS * 100) / 100,
      current: this.current,
    });
  }

  /**
   * A sentence's audio at the output's own rate, resampled once as a whole. Pieces at 24 kHz were each
   * resampled on their own and clicked at every 200 ms edge, a tick Tim heard in headphones (16 Nov).
   */
  private async toOutputRate(audio: Float32Array): Promise<Float32Array<ArrayBuffer>> {
    const rate = this.context.sampleRate;
    const samples = Float32Array.from(audio);
    const narrow = narrowbandCall();
    if ((rate === TTS_SAMPLE_RATE && !narrow) || samples.length === 0) return samples;
    const offline = new OfflineAudioContext(1, Math.ceil((samples.length / TTS_SAMPLE_RATE) * rate), rate);
    const buffer = offline.createBuffer(1, samples.length, TTS_SAMPLE_RATE);
    buffer.copyToChannel(samples, 0);
    const source = offline.createBufferSource();
    source.buffer = buffer;
    let into: AudioNode = offline.destination;
    // A Bluetooth call route (16 kHz codec): a little less of the harsh 2-4 kHz band and nothing the
    // codec would only fold back as hiss above ~7 kHz.
    if (narrow) {
      const presence = offline.createBiquadFilter();
      presence.type = "peaking";
      presence.frequency.value = 3_000;
      presence.Q.value = 0.9;
      presence.gain.value = -4;
      const top = offline.createBiquadFilter();
      top.type = "lowpass";
      top.frequency.value = Math.min(7_000, rate * 0.44);
      top.Q.value = 0.6;
      presence.connect(top).connect(offline.destination);
      into = presence;
    }
    source.connect(into);
    source.start(0);
    return (await offline.startRendering()).getChannelData(0) as Float32Array<ArrayBuffer>;
  }

  /** Cuts a sentence (at the output rate) into its pieces: a short first one, then 200 ms. */
  private chunk(sentence: QueuedSentence, samples: Float32Array<ArrayBuffer>): void {
    const rate = this.context.sampleRate;
    for (let at = 0; at < samples.length;) {
      const size = Math.round((sentence.chunks.length === 0 ? FIRST_CHUNK_S : CHUNK_S) * rate);
      sentence.chunks.push(samples.slice(at, at + size));
      at += size;
    }
  }

  /** The rate of a piece's samples: sentences at the output's rate, the topic sound (-1) at 24 kHz. */
  private rateOf(index: number): number {
    return index === -1 ? TTS_SAMPLE_RATE : this.context.sampleRate;
  }

  private schedule(
    samples: Float32Array<ArrayBuffer>,
    sentence: QueuedSentence,
    index: number,
  ): void {
    if (this.held !== null) {
      // On hold: the reply's next audio waits with the rest.
      this.held.push({ samples, sentence, index });
      return;
    }
    const buffer = this.context.createBuffer(1, samples.length, this.rateOf(index));
    buffer.copyToChannel(samples, 0);
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.output);
    // The topic sound (index -1) is heard, not drawn.
    if (index !== -1) source.connect(this.wave);
    const startAt = Math.max(this.playhead, this.context.currentTime + SCHEDULE_AHEAD_S);
    const piece: ScheduledPiece = {
      source,
      samples,
      sentence,
      index,
      startAt,
      endAt: startAt + buffer.duration,
    };
    const generation = this.generation;
    source.onended = () => this.onPieceEnded(piece, generation);
    this.pieces.add(piece);
    source.start(startAt);
    this.playhead = piece.endAt;
    if (index >= 0) {
      let span = this.timeline.find((entry) => entry.sentence === sentence);
      if (span === undefined) {
        span = {
          sentence,
          text: sentence.text.trim(),
          startAt: piece.startAt,
          endAt: piece.endAt,
          speechStartS: sentence.speechStartS,
          speechTrailS: sentence.speechTrailS,
          words: wordSpans(sentence.text),
          playedS: 0,
        };
        this.timeline.push(span);
      } else if (span.startAt === Infinity) {
        span.startAt = piece.startAt - span.playedS;
        span.endAt = piece.endAt;
      } else {
        span.endAt = Math.max(span.endAt, piece.endAt);
      }
      this.startCaptionSync();
    }
    this.endsAt = Math.max(
      this.endsAt,
      performance.now() + (piece.endAt - this.context.currentTime) * 1000,
    );
  }

  private onPieceEnded(piece: ScheduledPiece, generation: number): void {
    if (generation !== this.generation || !this.pieces.has(piece)) return;
    const now = this.context.currentTime;
    if (now < piece.endAt - EARLY_END_S) {
      // Cut short by the platform, not by us: mark it and play the rest again once the context runs.
      piece.source.onended = null;
      voiceLog("voice", "playback.cut-short", {
        context: this.context.state,
        missingS: Math.round((piece.endAt - now) * 100) / 100,
        current: this.current,
        visibility: document.visibilityState,
      });
      if ((this.context.state as string) === "running") this.recover("cut short");
      else {
        this.stalledSince ??= performance.now();
        this.resumeContext();
      }
      return;
    }
    this.pieces.delete(piece);
    if (this.pieces.size === 0) this.wakeSettled();
  }

  private setRunning(running: boolean): void {
    if (this.running === running) return;
    this.running = running;
    this.onSpeakingChange(running);
  }
}
