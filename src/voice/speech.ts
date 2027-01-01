/**
 * Hands-free speech for t3 voice: open mic, Presence's close-talk gate, realtime speech-to-text and
 * replies spoken sentence by sentence. Only Tim talking close to the mic starts a turn or cuts a reply
 * (presence/closetalk.js); a reply stops only when the gate hears him and the transcript has his words.
 */
import { type BargeHold, createBargeHold, voiceOverHold } from "./bargeIn";
import {
  openDuplexTurn,
  openSmartTurn,
  type DuplexTurnHandle,
  type SmartTurnHandle,
} from "./browserSpeech/browser";
import { type DuplexInference, safeEvaluateDuplexPolicy } from "./duplexTurn";
import { asciiPunctuation, endpointWait } from "./endpointWait";
import {
  addVerdict,
  checkDue,
  hostRunsTurnDetector,
  safeTurnDetectorWait,
  type TurnVerdicts,
} from "./turnDetector";
import { hasBegun, SpeechPlayer } from "./player";
import { type CloseTalkMode, createCloseTalk } from "./presence/closetalk";
import { RealtimeStt, STT_SAMPLE_RATE, SttFailed } from "./realtimeStt";
import {
  forceTranscript,
  HELD_ECHO_MS,
  heldVoiceIsTim,
  probeBecomesTurn,
  tailVoiceFrame,
} from "./replyTail";
import {
  foreignWords,
  hasForeignRun,
  hasRealWords,
  isNoisePhrase,
  isEchoOfSpoken,
  isHeldAnswer,
  speakableText,
  stripEcho,
} from "./speechText";
import { asksForUpdates } from "./oneThing";
import type { Said } from "./heardEvent";
import { expireResults, keepTails, newsOf, noteWaiting, resultBegun } from "./results";
import { heldReply, TOPIC_GAP_MS, TopicHold, type TopicSentence, unheardLines } from "./topicHold";
import { VoiceComb } from "./voiceComb";
import { micDeviceId, subscribeSettings, syncedSettings } from "./settingsStore";
import {
  matchHardwareContext,
  routeRebuildCheck,
  setCallMicRate,
  trackRouteInfo,
  unmuteContext,
} from "./callRoute";
import { BACKCHANNEL, isBackchannelOnly } from "./backchannel";
import { COMPACTION_LINES, type CompactionNoticeKind, timVoiceHoldsFloor } from "./compactionNotice";
import { voiceErrorText } from "./voiceErrors";
import { voiceLog } from "./voiceLog";
import { VoiceSounds } from "./voiceSounds";
import { soundOutput } from "./extras/soundVolume";

export type VoicePhase = "off" | "listening" | "hearing" | "transcribing" | "speaking";

export type VoiceSessionEvents = {
  readonly onPhase: (phase: VoicePhase) => void;
  readonly onUtterance: (text: string) => void;
  /**
   * The final transcript failed: the utterance's audio, to keep until it can be transcribed (heardLater makes its
   * words). Without it, the live partials go on as before.
   */
  readonly onHeldAudio?: (audio: Int16Array, held: HeldAudioInfo) => void;
  readonly onError: (message: string) => void;
  /** A reply was cut off (barge-in): the bar shows Presence's stopped look. */
  readonly onStopped?: (reason: string) => void;
  /** The platform took the mic away (iOS: another app's audio) or gave it back. */
  readonly onMicPaused?: (paused: boolean) => void;
};

/** What a held utterance needs to become words later as it would have now. */
export type HeldAudioInfo = {
  readonly partial: string;
  readonly speechMs: number;
  readonly duringReply: boolean;
  /** What the reply had said when he spoke (an utterance started over a reply drops its echo). */
  readonly spoken: ReadonlyArray<string>;
};

/** A held utterance's transcript, cleaned as a live one is; null when it has no words of his. */
export function heardLater(transcript: string, held: HeldAudioInfo): string | null {
  const text = held.duringReply ? stripEcho(transcript, held.spoken) : transcript;
  const heard = asciiPunctuation(text)
    .replace(/^[\s.,;:!?…-]+/, "")
    .trim();
  return hasRealWords(heard) && !isNoisePhrase(heard) && !isEchoOfSpoken(heard, held.spoken)
    ? heard
    : null;
}

export { isBackchannelOnly };

const FRAME_MS = 20;
const FRAME_SAMPLES = (STT_SAMPLE_RATE * FRAME_MS) / 1000;
const DUPLEX_CHUNK_SAMPLES = (STT_SAMPLE_RATE * 160) / 1000; // 160 ms = 2 encoder frames @ 80 ms
const PRE_ROLL_FRAMES = 15;
// Wind, breath and handling rumble sit under this (Presence's WIND_CUT_HZ).
const WIND_CUT_HZ = 180;
// Our reply's echo is still in the room this long after its audio ends.
const ECHO_TAIL_MS = 600;
// While a reply plays the mic is transcribed in segments this long, to look for Tim's words.
const PROBE_SEGMENT_MS = 2_000;
// The gate heard Tim close while the reply played: his words must show within this.
const BARGE_WINDOW_MS = 2_500;
// Our own "heard you" tick is never Tim (Presence's gate.ignore during its call sounds).
const BLIP_IGNORE_MS = 180;
// A transcript taken over the reply counts as Tim when this share of its words are his (or it is short).
const MIN_THEIR_SHARE = 0.3;
const MAX_SHORT_INTERRUPTION = 6;
// Tim's close voice during a reply silences it at once (Tim, 2 Nov: "when I start talking, you stop
// talking immediately"). Quiet again this soon, it was a cough or noise and the reply goes on; still
// talking after HOLD_MAX_MS, it is his turn and the reply stops (9 Nov: it came back over him at 5 s).
const HOLD_RELEASE_MS = 700;
const HOLD_MAX_MS = 2_000;
// Words that replace a reply still waiting for Tim's turn to end, instead of letting it play after.
const REPLACES_WAITING =
  /^(?:(?:no|okay|ok|wait)[,.!]?\s+)?(?:stop|never ?mind|forget (?:it|that|about it)|cancel(?: that)?|skip(?: it| that)?|be quiet|quiet|shut up|enough|not now|later|hold on)\b/i;

// Speech the voice detector heard this recently is Tim's voice over a held reply.
const VAD_VOICE_MS = 100;
// A segment never runs longer than this, even while the gate stays open on loud echo.
const MAX_SEGMENT_MS = 6_000;
// Under this much speech a lone word is a noise the recogniser named ("you", "the"), unless his voice
// was heard in it (4 Dec: "Keep." said in a reply's echo tail was dropped as noise).
const MIN_LONE_WORD_MS = 500;
// The local turn detector hears the turn's last 8 s (smart-turn v3's window), in 20 ms frames.
const TURN_FRAMES_KEPT = 400;
// Quiet means within this many dB of the room's floor: his soft trailing words are not.
const QUIET_OVER_FLOOR_DB = 8;
// Loud is Tim only with a voice in it (Presence's harmonic comb, voiceComb.ts) this recently: steps,
// traffic and wind never hold a turn open, hold a reply back or pause it (2 Nov, walking: steps kept
// turns open 7-18 s and paused "One moment." for 5 s).
const VOICE_HOLD_MS = 700;
// The comb counts once it heard Tim in a turn with words this long; until then levels decide alone,
// as before (it fails open, like Presence's gate stages).
const VOICE_PROOF_MS = 300;
// A turn that starts this soon after Tim's voice or words is likely him going on after a split
// (outside the comb misses him): until it shows a voice or ends as noise, a ready reply waits for it
// (3 Nov, walking: replies started 0.1 s into his next turn). It never shows him talking.
const FOLLOW_ON_MS = 3_000;
// Outside the comb barely hears Tim and partials lag his words, so a turn ended in the middle of his
// sentence (3 Nov, 16:13:52-16:14:19: the gate open 27 s on him, six turns, six blips). In his turn,
// a gate open without a break since the comb or new words last showed him is still him, for at most
// this long past them. A gate that steps or a door open anew never counts.
const GATE_CARRY_MS = 3_000;
// Back in the foreground, a mic that still hears nothing after this is opened again.
const REOPEN_AFTER_MS = 1_500;
// Reopens per return to the foreground: another app still playing can take it again each time.
const MAX_REOPENS = 3;
// While the mic is paused and the page visible, the context is asked to run again this often.
const REVIVE_EVERY_MS = 1_000;
// A tap this soon after the mic came back was the tap that brought it back, not a hang-up.
const REVIVE_TAP_MS = 1_000;
// iOS after a phone call: the context says "running" but its clock stands still, so the mic, the
// wave and every sound are dead (20 Nov). A visible running context still for this long is stuck.
const CLOCK_STUCK_MS = 2_000;
// Suspend-and-resume kicks per stuck spell before only a tap (revive) tries again.
const MAX_CLOCK_KICKS = 3;
// Captures the microphone as 16 kHz mono PCM in 20 ms frames, with each frame's level.
const CAPTURE_WORKLET = `
class LalalaCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / ${STT_SAMPLE_RATE};
    this.position = 0;
    this.frame = new Int16Array(${FRAME_SAMPLES});
    this.filled = 0;
    this.energy = 0;
    this.silence = new Float32Array(128);
  }
  process(inputs) {
    // Muted, the mic is gone from the graph: silent frames keep the call's clock going.
    const input = (inputs[0] && inputs[0][0]) || this.silence;
    for (; this.position < input.length; this.position += this.step) {
      const sample = Math.max(-1, Math.min(1, input[Math.floor(this.position)]));
      this.energy += sample * sample;
      this.frame[this.filled++] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      if (this.filled === this.frame.length) {
        const level = Math.sqrt(this.energy / this.filled);
        this.port.postMessage({ pcm: this.frame, level }, [this.frame.buffer]);
        this.frame = new Int16Array(${FRAME_SAMPLES});
        this.filled = 0;
        this.energy = 0;
      }
    }
    this.position -= input.length;
    return true;
  }
}
registerProcessor("lalala-capture", LalalaCapture);
`;

/** The name of the microphone the call has open (Settings shows it), or null before the first call. */
let activeMicLabel: string | null = null;
export const micLabel = () => activeMicLabel;
export const subscribeMicLabel = (listener: () => void) => {
  document.addEventListener("lalala:mic-label", listener);
  return () => document.removeEventListener("lalala:mic-label", listener);
};
function setActiveMicLabel(label: string | null) {
  if (label === activeMicLabel) return;
  activeMicLabel = label;
  document.dispatchEvent(new Event("lalala:mic-label"));
}

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** Words in `heard` that are neither ours coming back nor a backchannel: Tim interrupting. */
function interruptingWords(heard: string, spoken: ReadonlyArray<string>): ReadonlyArray<string> {
  return foreignWords(heard, spoken).filter((word) => !BACKCHANNEL.has(word));
}

/**
 * While a reply is on hold and the gate opened on Tim: one word of his that is not our echo nor
 * "mm-hmm" stops it. A hold alone (voiced, not open) never stops anything: loud echo gets that far.
 */
function isTakeover(heard: string, spoken: ReadonlyArray<string>): boolean {
  return !isNoisePhrase(heard) && interruptingWords(heard, spoken).length >= 1;
}

/**
 * Whether a transcript taken while the reply played has Tim in it: a run of his words, and enough
 * of them. A long transcript of our own echo always has a few garbled words; Tim's are a real share.
 */
function isInterruption(heard: string, spoken: ReadonlyArray<string>): boolean {
  const all = heard.toLowerCase().match(/\p{L}[\p{L}'’]*|\d+/gu) ?? [];
  if (isNoisePhrase(heard)) return false;
  const theirs = interruptingWords(heard, spoken);
  // "Stop" alone is enough (Tim, 15 Nov: "or I say stop, then you stop"), unless we said it.
  const command = heard.trim().match(REPLACES_WAITING)?.[0].toLowerCase();
  if (command !== undefined && theirs.some((word) => command.includes(word))) return true;
  if (theirs.length < 2 || !hasForeignRun(heard, spoken)) return false;
  return all.length <= MAX_SHORT_INTERRUPTION || theirs.length / all.length >= MIN_THEIR_SHARE;
}

/** iOS's audio session: play-and-record while the mic is open, playback while it is muted. */
const hasAudioSession = () => (navigator as { audioSession?: unknown }).audioSession !== undefined;

function playAndRecord(on: boolean): void {
  const audioSession = (navigator as { audioSession?: { type: string } }).audioSession;
  if (audioSession !== undefined) audioSession.type = on ? "play-and-record" : "playback";
}

/**
 * Plain words for a microphone the browser wouldn't open. Chrome says NotReadableError when another
 * tab or app holds it (another lalala tab in a call, a meeting app).
 */
function micProblem(cause: unknown): string {
  const name = (cause as { name?: string } | null)?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return "The browser blocked the microphone. Allow it in the browser's site settings.";
  if (name === "NotFoundError" || name === "OverconstrainedError")
    return "No microphone found. Plug one in, then tap to retry.";
  return "The microphone is in use by another tab or app. The call starts on its own once it is free.";
}

export class VoiceSession {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private sessionBefore: string | null = null;
  private capture: AudioWorkletNode | null = null;
  private microphone: MediaStreamAudioSourceNode | null = null;
  private windCut: BiquadFilterNode | null = null;
  /** The platform took the mic away (track muted or ended, or the context not running). */
  private micPaused = false;
  private micBackAt = 0;
  private pausedVisibleAt = 0;
  private reviveTimer: number | null = null;
  private clockTimer: number | null = null;
  private clockSeen = { time: -1, at: 0 };
  private clockStuck = false;
  private clockKicks = 0;
  private clockRebuilt = false;
  private kicking = false;
  private reopening = false;
  private reopens = 0;
  private callGeneration = 0;
  private micTrackLabel: string | null = null;
  private micTrackRate: number | null = null;
  private player: SpeechPlayer | null = null;
  private sounds: VoiceSounds | null = null;
  /** Lines the call says itself (compactionNotice): never part of an unheard reply. */
  private readonly ownLines = new Set<string>();
  /**
   * The call's own lines waiting for Tim's voice to stop. Kept apart from `waiting`: room noise
   * never holds them and his words never drop them into `[unheard: …]` (19 Dec: "Compacting is
   * done." waited 7 s behind a noise turn, then his "Are you back again?" dropped it unheard).
   */
  private ownWaiting: string[] = [];
  private input: AnalyserNode | null = null;
  private micLevel = 0;
  // The bar's wave reads these every frame; allocated once.
  private readonly spectrum = {
    input: new Uint8Array(1024),
    output: new Uint8Array(1024),
    inputWave: new Float32Array(2048),
    outputWave: new Float32Array(2048),
    rate: 48_000,
  };
  private readonly stt = new RealtimeStt();
  private comb: VoiceComb | null = null;
  private combProven = false;
  private lastVoiceAt = Number.NEGATIVE_INFINITY;
  /** A voice is sounding, or did within VOICE_HOLD_MS (always, until the comb is proven). */
  private voiceLike = true;
  /** The turn in progress has a voice in it (the comb or real words): only then is it Tim's. */
  private turnVoiced = false;
  private turnVoiceMs = 0;
  private timVoiceAt = Number.NEGATIVE_INFINITY;
  /** When the comb or new words last showed Tim in his turn. */
  private timHeardAt = Number.NEGATIVE_INFINITY;
  /** The gate has stayed open since timHeardAt. */
  private gateHasTim = false;
  /** The turn began within FOLLOW_ON_MS of Tim's voice: it holds a ready reply, nothing more. */
  private turnFollowsTim = false;
  // A desktop mic sits further away than a phone held to the mouth: one sensitivity step more.
  private readonly gate = createCloseTalk({
    sensitivity: window.matchMedia("(pointer: coarse)").matches ? 0 : 1,
  });
  private ignoreGateUntil = 0;
  private thinking = false;
  private preRoll: Int16Array[] = [];
  private inSpeech = false;
  private speechMs = 0;
  private closedMs = 0;
  /** The room's level as the gate measures it (dB). */
  private floorDb = -60;
  private utteranceStartedAt = 0;
  private partial = "";
  private partials = 0;
  private startedDuringReply = false;
  private probing = false;
  private probeMs = 0;
  /** The probe began while the reply played (its audio can hold the reply's echo). */
  private probeOverReply = false;
  /** Tim's voice in the probe after the reply's sound settled (replyTail.ts). */
  private tailVoiceMs = 0;
  /** His words over the held reply were asked for before it goes on. */
  private holdRead = false;
  /** When the gate last opened on Tim's voice while a reply played (performance time), or 0. */
  private closeVoiceAt = 0;
  /** When the reply went on hold for Tim, and when the gate last heard him close since. */
  private holdAt = 0;
  private heldVoiceAt = 0;
  private readonly bargeHold = createBargeHold();
  /** When the gate last opened on Tim over a reply (not just voiced). */
  private strongVoiceAt = 0;
  private rejectedInSegment = false;
  private pendingTranscriptions = 0;
  /** Reply sentences held back while Tim has the floor. */
  private waiting: Array<{
    readonly text: string;
    readonly topic: string | undefined;
    readonly switching: boolean;
  }> = [];
  /** `[new topic]` parts that wait for Tim's turn and its answer to be over. */
  private readonly topics = new TopicHold();
  /** `[new topic]` sentences handed to the player, so a cut topic is reported whole. */
  private onAir: TopicSentence[] = [];
  /** What Tim cut off, one entry per reply or topic, until his next words carry it to the brain. */
  private unheard: string[][] = [];
  /** `[new topic]` parts Tim cut off: what still streams in for them stays unsaid. */
  private cutParts = new Set<string>();
  /** Tim muted his mic: the call goes on, and nothing waits for his turn. */
  private muted = false;
  private phase: VoicePhase = "off";
  /** Opt-in (`labs.duplexTurnPolicy`, default OFF) standalone ONNX duplex turn policy + UMAI hold. */
  private duplexHandle: DuplexTurnHandle | null = null;
  private duplexInference: DuplexInference | null = null;
  private duplexFailed = false;
  private duplexBuf: Float32Array<ArrayBuffer> = new Float32Array(DUPLEX_CHUNK_SAMPLES);
  private duplexFilled = 0;
  private duplexSettingsUnsub: (() => void) | null = null;
  private duplexSuppressLogAt = 0;
  /**
   * The local turn detector (turnDetector.ts): on a capable Mac, smart-turn says when Tim's turn
   * sounds finished; anywhere else, or failing, the fixed wait (endpointWait) decides as before.
   */
  private smartTurn: SmartTurnHandle | null = null;
  private smartTurnFailed = false;
  private turnFrames: Int16Array[] = [];
  private quietSpell = 0;
  /** Checks sent in this quiet spell, and whether one is still being answered. */
  private turnAsked = 0;
  private turnAsking = false;
  private turnVerdicts: TurnVerdicts | null = null;

  /**
   * `options.turnDetector`: true or false forces the local turn detector on or off for this session
   * (the before/after check, scripts/turn-detector); left out, the computer decides (turnDetector.ts).
   */
  constructor(
    private readonly events: VoiceSessionEvents,
    private readonly options: { readonly turnDetector?: boolean } = {},
  ) {
    this.stt.onPartial = (text) => this.onPartial(text);
  }

  get active(): boolean {
    return this.stream !== null;
  }

  /**
   * When the comb or new words last showed Tim in his turn (performance time). An open gate alone
   * never counts: doors, plates and steps open it too (3 Nov).
   */
  get lastUserVoiceAt(): number {
    return this.timVoiceAt;
  }

  /** Tim has the floor now (talking, or his words still being written down): more words may follow. */
  get userTalking(): boolean {
    return this.stream !== null && this.timHasTheFloor();
  }

  /**
   * Mutes or unmutes Tim's mic for the rest of the call. Muting ends his turn (sent if it had his
   * voice), drops a half-heard interruption and lets held replies play.
   */
  setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    voiceLog("voice", muted ? "mic.mute" : "mic.unmute");
    if (!muted) {
      playAndRecord(true);
      // iOS: the mute stopped the tracks and flipped the session to playback. A mic reopened into
      // the old context then hears pure silence (18 Dec: -117 dB on the hearing-aid route, Tim was
      // never heard again), so the unmute rebuilds it, on a context made here inside the tap.
      const fresh = hasAudioSession() && this.context !== null ? new AudioContext() : null;
      if (fresh !== null) void fresh.resume().catch(() => {});
      void this.reopenMic(fresh !== null, fresh);
      return;
    }
    this.endHeardTurn();
    this.releaseMic();
  }

  /**
   * Muted is no microphone at all: a disabled track still runs the platform's voice processing, and
   * iOS ducks everything else playing under Tim's voice (15 Nov: a playing card dimmed while he
   * talked muted). The tracks stop, the session plays only, and unmuting opens the mic anew.
   */
  private releaseMic(): void {
    this.microphone?.disconnect();
    this.microphone = null;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    if (this.reviveTimer !== null) window.clearTimeout(this.reviveTimer);
    this.reviveTimer = null;
    if (this.micPaused) {
      this.micPaused = false;
      this.events.onMicPaused?.(false);
    }
    if (this.stream !== null) playAndRecord(false);
  }

  /** The mic stops hearing Tim: his turn ends (sent if it had his voice), held replies play. */
  private endHeardTurn(): void {
    this.micLevel = 0;
    if (this.probing) {
      this.probing = false;
      this.stt.discard();
    }
    if (this.inSpeech) {
      this.inSpeech = false;
      if (this.turnVoiced) this.finishUtterance();
      else this.stt.discard();
    }
    if (this.player?.holding) this.player.release();
    this.updatePhase();
  }

  /** The mic is paused by the platform now, or was until a moment ago (the tap that revived it). */
  get micPausedForTap(): boolean {
    return this.micPaused || performance.now() - this.micBackAt < REVIVE_TAP_MS;
  }

  /**
   * iOS hands the audio session to another app that plays sound (a Telegram video): our track goes
   * muted and the context "interrupted", in the background too. Nothing can hear Tim until it ends.
   */
  private readonly checkMic = (): void => {
    const context = this.context;
    const stream = this.stream;
    if (context === null || stream === null || this.muted) return;
    const tracks = stream.getAudioTracks();
    const ended = tracks.some((track) => track.readyState === "ended");
    const silenced = tracks.some((track) => track.muted);
    const contextState = context.state as string;
    const paused = ended || silenced || contextState !== "running" || this.clockStuck;
    const visible = document.visibilityState === "visible";
    if (paused !== this.micPaused) {
      this.micPaused = paused;
      voiceLog("system", paused ? "mic.paused" : "mic.back", {
        ended,
        muted: silenced,
        context: contextState,
        stuck: this.clockStuck,
        visibility: document.visibilityState,
      });
      if (paused) this.endHeardTurn();
      else this.micBackAt = performance.now();
      this.events.onMicPaused?.(paused);
    }
    if (!paused || !visible) {
      this.pausedVisibleAt = 0;
      this.reopens = 0;
      if (this.reviveTimer !== null) window.clearTimeout(this.reviveTimer);
      this.reviveTimer = null;
      return;
    }
    // In the foreground again: get the context running, and open the mic anew if it stays deaf.
    this.pausedVisibleAt ||= performance.now();
    if (contextState !== "running" && contextState !== "closed") {
      void context.resume().catch(() => {});
    }
    const deaf = ended || (silenced && performance.now() - this.pausedVisibleAt >= REOPEN_AFTER_MS);
    if (deaf && !this.reopening && this.reopens < MAX_REOPENS) {
      this.reopens += 1;
      void this.reopenMic(ended);
    }
    this.reviveTimer ??= window.setTimeout(() => {
      this.reviveTimer = null;
      this.checkMic();
    }, REVIVE_EVERY_MS);
  };

  /** Tim tapped the paused bar: run the context and open the mic anew if it is still deaf. */
  revive(): void {
    const context = this.context;
    if (context === null || this.muted) return;
    voiceLog("voice", "mic.revive", { context: context.state, stuck: this.clockStuck });
    if (this.clockStuck) this.kickContext();
    else void context.resume().catch(() => {});
    const tracks = this.stream?.getAudioTracks() ?? [];
    const ended = tracks.some((track) => track.readyState === "ended");
    const deaf = ended || tracks.some((track) => track.muted);
    if (deaf && !this.reopening) void this.reopenMic(ended);
    else this.checkMic();
  }

  /**
   * The user picked another microphone mid-call (v3's audio route button): opens it now instead of
   * from the next call. A new device rebuilds the audio graph (routeRebuildCheck); muted, it waits for
   * the unmute, which opens the picked one.
   */
  switchMic(): void {
    if (this.context === null || this.stream === null || this.muted || this.reopening) return;
    voiceLog("voice", "mic.switch", { from: this.micTrackLabel });
    void this.reopenMic();
  }

  /** Once a second in a call: a visible "running" context whose clock stands still is stuck, and kicked. */
  private readonly watchClock = (): void => {
    const context = this.context;
    if (context === null) return;
    const now = performance.now();
    const time = context.currentTime;
    const running = (context.state as string) === "running";
    if (running && document.visibilityState === "visible" && time === this.clockSeen.time) {
      if (now - this.clockSeen.at < CLOCK_STUCK_MS) return;
      this.clockSeen.at = now;
      if (!this.clockStuck) {
        this.clockStuck = true;
        voiceLog("voice", "audio.context.stuck", { clock: Math.round(time * 1000) / 1000 });
        this.checkMic();
      }
      if (this.clockKicks < MAX_CLOCK_KICKS) {
        this.clockKicks += 1;
        this.kickContext();
      } else if (!this.clockRebuilt && !this.reopening) {
        // Kicks couldn't unstick iOS's post-phone-call frozen context: rebuild it once cleanly.
        this.clockRebuilt = true;
        void this.reopenMic(true);
      }
      return;
    }
    if (running && time !== this.clockSeen.time && this.clockStuck) {
      this.clockStuck = false;
      this.clockKicks = 0;
      this.clockRebuilt = false;
      voiceLog("voice", "audio.context.unstuck", { clock: Math.round(time * 1000) / 1000 });
      this.checkMic();
    }
    this.clockSeen = { time, at: now };
  };

  /** A stuck context's render thread only starts again from a full suspend and resume. */
  private kickContext(): void {
    const context = this.context;
    if (context === null || this.kicking) return;
    this.kicking = true;
    void context
      .suspend()
      .then(() => (this.context === context ? context.resume() : undefined))
      .catch(() => {})
      .finally(() => {
        this.kicking = false;
      });
  }

  /** Builds the capture worklet, mic filters, analysers, player and call sounds on `context`. */
  private async createAudioGraph(context: AudioContext, stream: MediaStream) {
    const moduleUrl = URL.createObjectURL(
      new Blob([CAPTURE_WORKLET], { type: "application/javascript" }),
    );
    try {
      await context.audioWorklet.addModule(moduleUrl);
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }
    const capture = new AudioWorkletNode(context, "lalala-capture");
    capture.port.onmessage = (event: MessageEvent<{ pcm: Int16Array; level: number }>) =>
      this.onFrame(event.data.pcm, event.data.level);
    const microphone = context.createMediaStreamSource(stream);
    const windCut = context.createBiquadFilter();
    windCut.type = "highpass";
    windCut.frequency.value = WIND_CUT_HZ;
    microphone.connect(windCut);
    windCut.connect(capture);
    const input = context.createAnalyser();
    input.fftSize = 2048;
    input.smoothingTimeConstant = 0.8;
    windCut.connect(input);
    const comb = new VoiceComb(context);
    windCut.connect(comb.analyser);
    // A silent sink keeps the capture node pulled by the audio graph.
    const sink = context.createGain();
    sink.gain.value = 0;
    capture.connect(sink).connect(context.destination);
    const player = new SpeechPlayer(context, () => this.updatePhase(), this.events.onError);
    const sounds = new VoiceSounds(context);
    return { capture, microphone, windCut, input, comb, player, sounds };
  }

  /**
   * Asks for the microphone again and puts it into the graph. When the previous track ended
   * (Bluetooth disconnect/reconnect) or the hardware route/rate changed, rebuilds the AudioContext
   * and SpeechPlayer cleanly so iOS WebKit never stays stuck on a stale/clock-drifted context.
   */
  private async reopenMic(rebuildContext = false, premade: AudioContext | null = null): Promise<void> {
    const context = this.context;
    const windCut = this.windCut;
    const generation = this.callGeneration;
    if (context === null || windCut === null) {
      if (premade !== null) void premade.close().catch(() => {});
      return;
    }
    this.reopening = true;
    try {
      const stream = await this.openMic();
      if (this.callGeneration !== generation || this.context !== context || this.stream === null || this.muted) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      const initialInfo = trackRouteInfo(stream, context);
      const { shouldCheck, forceRebuild } = routeRebuildCheck({
        rebuildContext,
        prevLabel: this.micTrackLabel,
        prevRate: this.micTrackRate,
        nextLabel: initialInfo.label,
        nextRate: initialInfo.trackRate,
        contextRate: context.sampleRate,
      });
      let nextContext = context;
      if (shouldCheck) {
        nextContext = await matchHardwareContext(
          context,
          initialInfo.trackRate,
          forceRebuild,
          premade === null
            ? undefined
            : () => unmuteContext(premade, initialInfo.trackRate, () => new AudioContext()),
        );
        if (this.callGeneration !== generation || this.context !== context || this.stream === null || this.muted) {
          if (nextContext !== context) void nextContext.close().catch(() => {});
          for (const track of stream.getTracks()) track.stop();
          return;
        }
      }
      if (nextContext !== context) {
        try {
          const graph = await this.createAudioGraph(nextContext, stream);
          if (
            this.callGeneration !== generation ||
            this.context !== context ||
            this.stream === null ||
            this.muted
          ) {
            graph.capture.port.onmessage = null;
            graph.player.dispose();
            graph.sounds.silence();
            void nextContext.close().catch(() => {});
            for (const track of stream.getTracks()) track.stop();
            return;
          }
          const pending = (this.player?.stop("audio route changed") ?? []).filter(
            ({ text, part }, index, all) =>
              index === 0 || text !== all[index - 1]?.text || part !== all[index - 1]?.part,
          );
          this.player?.dispose();
          this.sounds?.silence();
          if (this.capture !== null) this.capture.port.onmessage = null;
          this.microphone?.disconnect();
          context.removeEventListener("statechange", this.checkMic);
          void context.close().catch(() => {});
          const old = this.stream;
          this.context = nextContext;
          this.capture = graph.capture;
          this.microphone = graph.microphone;
          this.windCut = graph.windCut;
          this.input = graph.input;
          this.comb = graph.comb;
          this.player = graph.player;
          this.sounds = graph.sounds;
          this.clockSeen = { time: -1, at: 0 };
          this.clockStuck = false;
          this.clockKicks = 0;
          this.clockRebuilt = false;
          this.kicking = false;
          nextContext.addEventListener("statechange", this.checkMic);
          this.stream = stream;
          for (const track of old.getTracks()) track.stop();
          this.watchTracks(stream);
          const info = trackRouteInfo(stream, nextContext);
          this.micTrackLabel = info.label;
          this.micTrackRate = info.trackRate;
          setActiveMicLabel(info.label);
          setCallMicRate(info.routeRate);
          voiceLog("system", "mic.reopen", {
            context: nextContext.state,
            rate: nextContext.sampleRate,
            rateBefore: context.sampleRate,
            rebuilt: true,
            label: info.label,
            settings: info.settings,
          });
          for (const { text, part } of pending) graph.player.speak(text, undefined, false, part);
          return;
        } catch (cause) {
          void nextContext.close().catch(() => {});
          voiceLog("system", "error", { where: "mic.reopen.rebuild", message: String(cause) });
          if (
            this.callGeneration !== generation ||
            this.context !== context ||
            this.stream === null ||
            this.muted
          ) {
            for (const track of stream.getTracks()) track.stop();
            return;
          }
        }
      }
      const old = this.stream;
      this.microphone?.disconnect();
      this.microphone = context.createMediaStreamSource(stream);
      this.microphone.connect(windCut);
      this.stream = stream;
      for (const track of old.getTracks()) track.stop();
      this.watchTracks(stream);
      const info = trackRouteInfo(stream, context);
      this.micTrackLabel = info.label;
      this.micTrackRate = info.trackRate;
      setActiveMicLabel(info.label);
      setCallMicRate(info.routeRate);
      voiceLog("system", "mic.reopen", {
        context: context.state,
        rate: context.sampleRate,
        rebuilt: false,
        label: info.label,
        settings: info.settings,
      });
    } catch (cause) {
      voiceLog("system", "error", { where: "mic.reopen", message: String(cause) });
    } finally {
      if (premade !== null && premade !== this.context) void premade.close().catch(() => {});
      this.reopening = false;
      this.pausedVisibleAt = 0;
      this.checkMic();
    }
  }

  private openMic(): Promise<MediaStream> {
    // Presence's microphone: echo cancellation and noise suppression on, auto gain off (it lifts far
    // voices in the pauses and flattens Tim's, the difference the gate reads), voice isolation where
    // the platform has it.
    const constraints: MediaTrackConstraints & { voiceIsolation?: boolean } = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: false,
      voiceIsolation: true,
    };
    // The mic picked in the settings (per device); gone or refused, the system's default.
    const deviceId = micDeviceId();
    return navigator.mediaDevices
      .getUserMedia({
        audio: deviceId === null ? constraints : { ...constraints, deviceId: { exact: deviceId } },
      })
      .catch((cause: unknown) => {
        if (deviceId === null || (cause as { name?: string }).name === "NotAllowedError") {
          throw cause;
        }
        voiceLog("system", "error", { where: "mic.device", message: String(cause) });
        return navigator.mediaDevices.getUserMedia({ audio: constraints });
      })
      .catch((cause: unknown) => {
        voiceLog("system", "error", { where: "mic.open", message: String(cause) });
        throw new Error(micProblem(cause));
      });
  }

  private watchTracks(stream: MediaStream): void {
    for (const track of stream.getAudioTracks()) {
      track.addEventListener("ended", () => {
        voiceLog("system", "mic.ended", { label: track.label });
        this.checkMic();
      });
      track.addEventListener("mute", () => {
        voiceLog("system", "mic.muted");
        this.checkMic();
      });
      track.addEventListener("unmute", () => {
        voiceLog("system", "mic.unmuted");
        this.checkMic();
      });
    }
  }

  /** The brain is working on a reply: Tim needs a little more to cut in (Presence's "think" bar). */
  setThinking(thinking: boolean): void {
    this.thinking = thinking;
  }

  async start(): Promise<void> {
    if (this.stream !== null || this.context !== null) return;
    const generation = ++this.callGeneration;
    // Set play-and-record BEFORE creating the AudioContext so iOS picks the call session's real
    // hardware sample rate right away (still synchronously inside the user tap, before any await).
    const audioSession = (navigator as { audioSession?: { type: string } }).audioSession;
    if (audioSession !== undefined) {
      this.sessionBefore = audioSession.type;
      audioSession.type = "play-and-record";
    }
    let context = new AudioContext();
    this.context = context;
    void context.resume();
    this.stt.warm();
    let stream: MediaStream;
    try {
      stream = await this.openMic();
    } catch (cause) {
      if (this.callGeneration === generation) {
        void context.close().catch(() => {});
        if (audioSession !== undefined && this.sessionBefore !== null) {
          audioSession.type = this.sessionBefore;
        }
        this.sessionBefore = null;
        this.context = null;
      }
      throw cause;
    }
    if (this.callGeneration !== generation) {
      for (const track of stream.getTracks()) track.stop();
      void context.close().catch(() => {});
      return;
    }
    const rateBefore = context.sampleRate;
    const initialInfo = trackRouteInfo(stream, context);
    if (initialInfo.trackRate !== null && initialInfo.trackRate !== context.sampleRate) {
      const matched = await matchHardwareContext(context, initialInfo.trackRate, false);
      if (this.callGeneration !== generation) {
        if (matched !== context) void matched.close().catch(() => {});
        void context.close().catch(() => {});
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      if (matched !== context) {
        void context.close().catch(() => {});
        context = matched;
        this.context = context;
      }
    }
    const graph = await this.createAudioGraph(context, stream);
    if (this.callGeneration !== generation) {
      graph.capture.port.onmessage = null;
      graph.player.dispose();
      graph.sounds.silence();
      void context.close().catch(() => {});
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    this.stream = stream;
    this.microphone = graph.microphone;
    this.windCut = graph.windCut;
    this.capture = graph.capture;
    this.input = graph.input;
    this.comb = graph.comb;
    this.player = graph.player;
    this.sounds = graph.sounds;
    const info = trackRouteInfo(stream, context);
    this.micTrackLabel = info.label;
    this.micTrackRate = info.trackRate;
    setActiveMicLabel(info.label);
    setCallMicRate(info.routeRate);
    voiceLog("system", "mic.open", {
      context: context.state,
      rate: context.sampleRate,
      ...(context.sampleRate !== rateBefore ? { rateBefore } : {}),
      label: info.label,
      settings: info.settings,
    });
    // iOS: opening the microphone switches the audio session and can leave the context suspended.
    if ((context.state as string) !== "running") void context.resume().catch(() => {});
    // The platform can take the mic away mid-call (iOS: another app's audio); say so and take it back.
    this.watchTracks(this.stream);
    context.addEventListener("statechange", this.checkMic);
    document.addEventListener("visibilitychange", this.checkMic);
    window.addEventListener("pageshow", this.checkMic);
    // A touch anywhere is the surest way to get a stalled iOS context running again.
    document.addEventListener("touchend", this.onTouch, { passive: true });
    this.clockTimer = window.setInterval(this.watchClock, 1_000);
    let pickedMicId = micDeviceId();
    this.duplexSettingsUnsub = subscribeSettings(() => {
      this.syncDuplexPolicy();
      const nextMicId = micDeviceId();
      if (nextMicId !== pickedMicId) {
        pickedMicId = nextMicId;
        this.switchMic();
      }
    });
    this.syncDuplexPolicy();
    void this.syncTurnDetector(this.callGeneration);
    this.updatePhase();
    this.sounds.connected();
    this.checkMic();
  }

  /** Fails open to plain Silero VAD if the duplex head fails to load or throws at runtime. */
  private failOpenDuplex(reason: string): void {
    if (this.duplexFailed && this.duplexHandle === null) return;
    this.duplexFailed = true;
    voiceLog("voice", "duplex.fallback", { reason });
    try {
      this.duplexHandle?.close(true);
    } catch {
      // Ignore cleanup errors during fail-open teardown.
    }
    this.duplexHandle = null;
    this.duplexInference = null;
    this.duplexFilled = 0;
  }

  /** Lazily attaches or detaches the opt-in duplex turn-policy worker following Settings → Labs. */
  private syncDuplexPolicy(): void {
    const enabled = this.stream !== null && syncedSettings().labs.duplexTurnPolicy;
    if (enabled && this.duplexHandle === null && !this.duplexFailed) {
      this.duplexFilled = 0;
      this.duplexInference = null;
      try {
        this.duplexHandle = openDuplexTurn(
          (inference) => {
            this.duplexInference = inference;
          },
          (reason) => {
            this.failOpenDuplex(reason);
          },
        );
        voiceLog("voice", "duplex.enabled", { enabled: true });
      } catch (error) {
        this.failOpenDuplex(String(error));
      }
    } else if (!enabled) {
      this.duplexFailed = false;
      if (this.duplexHandle !== null) {
        this.duplexHandle.close(true);
        this.duplexHandle = null;
        this.duplexInference = null;
        this.duplexFilled = 0;
        voiceLog("voice", "duplex.enabled", { enabled: false });
      }
    }
  }

  /** Opens the local turn detector when this page runs on a capable Mac (or a check forces it). */
  private async syncTurnDetector(generation: number): Promise<void> {
    if (this.smartTurn !== null || this.smartTurnFailed) return;
    let on = this.options.turnDetector;
    let host: unknown = null;
    if (on === undefined) {
      // A desktop Mac page only: an iPhone or iPad behind a tunnel to the Mac is not that Mac.
      const desktopMac = navigator.platform === "MacIntel" && navigator.maxTouchPoints === 0;
      host = desktopMac
        ? await fetch("/__lalala/host", { signal: AbortSignal.timeout(2_000) })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null)
        : null;
      on = hostRunsTurnDetector(host);
    }
    if (generation !== this.callGeneration || this.stream === null) return;
    voiceLog("voice", "turn-detector.gate", { on, forced: this.options.turnDetector !== undefined, host });
    if (!on) return;
    try {
      this.smartTurn = openSmartTurn(
        (verdict) => {
          if (verdict.spell === this.quietSpell) this.turnAsking = false;
          this.turnVerdicts = addVerdict(this.turnVerdicts, verdict, this.quietSpell);
        },
        (reason) => this.failOpenTurnDetector(reason),
      );
    } catch (error) {
      this.failOpenTurnDetector(String(error));
    }
  }

  /** Model failing to load or run: the fixed wait again, for the rest of this call. */
  private failOpenTurnDetector(reason: string): void {
    if (this.smartTurnFailed) return;
    this.smartTurnFailed = true;
    voiceLog("voice", "turn-detector.fallback", { reason });
    this.smartTurn?.close();
    this.smartTurn = null;
    this.newQuietSpell();
    this.turnFrames = [];
  }

  /** New speech (or a new turn): the detector's checks start again. */
  private newQuietSpell(): void {
    this.quietSpell += 1;
    this.turnAsked = 0;
    this.turnAsking = false;
    this.turnVerdicts = null;
  }

  private readonly onTouch = (): void => {
    const context = this.context;
    if (context !== null && ((context.state as string) !== "running" || this.clockStuck)) {
      voiceLog("voice", "audio.context.touch", { state: context.state, stuck: this.clockStuck });
      if (this.clockStuck) this.kickContext();
      else void context.resume().catch(() => {});
    }
    this.checkMic();
  };

  stop(): void {
    this.callGeneration += 1;
    if (this.stream !== null) {
      // What the end of the call cuts is still told to the brain with his next words.
      this.stopSpeaking("call ended");
      keepTails(unheardLines(this.unheard));
    }
    this.micTrackLabel = null;
    this.micTrackRate = null;
    this.waiting = [];
    this.ownWaiting = [];
    this.topics.clear();
    noteWaiting([]);
    this.onAir = [];
    this.unheard = [];
    this.cutParts.clear();
    this.muted = false;
    this.player?.stop("call ended");
    this.player?.dispose();
    this.sounds?.silence();
    document.removeEventListener("touchend", this.onTouch);
    this.context?.removeEventListener("statechange", this.checkMic);
    document.removeEventListener("visibilitychange", this.checkMic);
    window.removeEventListener("pageshow", this.checkMic);
    if (this.reviveTimer !== null) window.clearTimeout(this.reviveTimer);
    this.reviveTimer = null;
    if (this.clockTimer !== null) window.clearInterval(this.clockTimer);
    this.clockTimer = null;
    this.duplexSettingsUnsub?.();
    this.duplexSettingsUnsub = null;
    this.duplexHandle?.close(this.duplexFailed);
    this.duplexHandle = null;
    this.duplexInference = null;
    this.duplexFailed = false;
    this.duplexFilled = 0;
    this.smartTurn?.close();
    this.smartTurn = null;
    this.smartTurnFailed = false;
    this.turnFrames = [];
    this.newQuietSpell();
    this.clockStuck = false;
    this.clockKicks = 0;
    this.clockRebuilt = false;
    this.kicking = false;
    this.clockSeen = { time: -1, at: 0 };
    if (this.micPaused) this.events.onMicPaused?.(false);
    this.micPaused = false;
    this.stt.close();
    if (this.capture !== null) this.capture.port.onmessage = null;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    void this.context?.close();
    // iOS keeps a play-and-record session after the call, and other audio on the page then plays distorted.
    const audioSession = (navigator as { audioSession?: { type: string } }).audioSession;
    if (audioSession !== undefined && this.sessionBefore !== null) {
      audioSession.type = this.sessionBefore;
    }
    this.sessionBefore = null;
    this.stream = null;
    this.context = null;
    this.capture = null;
    this.microphone = null;
    this.windCut = null;
    this.player = null;
    this.sounds = null;
    this.input = null;
    this.comb = null;
    this.inSpeech = false;
    this.probing = false;
    this.setPhase("off");
  }

  /**
   * Queues one sentence of a reply (`opensReply` on its first and on one the brain marked
   * `[new topic]`, which is `switching`); empty or markdown-only text stays silent. `part` names
   * the `[new topic]` part it belongs to, held while Tim's own turn is open (topicHold). Returns
   * the text as the player will say it ("" when nothing will).
   */
  speak(text: string, opensReply = false, switching = false, part?: string): string {
    const spoken = speakableText(text);
    if (spoken === "") return "";
    // Replies bringing in something from outside open with a label ("Kokoro: ...", a thread title): brain.md.
    const topic = opensReply
      ? /^([^:.!?]{1,80}):\s/.exec(spoken)?.[1]?.trim().toLowerCase()
      : undefined;
    if (part !== undefined) {
      if (this.cutParts.has(part)) return "";
      const sentence = { text: spoken, topic, switching, part };
      // He talks over it while it is still being written: the rest waits with what he cuts.
      if (this.timHasTheFloor() || this.waiting.length > 0) this.topics.pause(true);
      const wasHeld = this.topics.count;
      if (this.topics.hold(sentence)) {
        if (this.topics.count > wasHeld)
          voiceLog("voice", "topic.held", { text: spoken, held: this.topics.count });
        return spoken;
      }
      const news = this.newsIn(sentence);
      if (news === null) return "";
      this.onAir = [...this.onAir.slice(-40), news];
      this.beforeSpeech("a topic is ready");
      if (this.player !== null) this.say(this.player, news);
      return news.text;
    }
    // Never over Tim: a reply that arrives while he talks (or his words are still being written
    // down) waits until his turn is over (2 Nov: a reply woken by another thread talked over him).
    if (this.timHasTheFloor() || this.waiting.length > 0) {
      if (this.waiting.length === 0) voiceLog("voice", "say.waiting", { text: spoken });
      this.waiting.push({ text: spoken, topic, switching });
      return spoken;
    }
    this.beforeSpeech("a reply is ready");
    if (this.player !== null) this.say(this.player, { text: spoken, topic, switching });
    return spoken;
  }

  private beforeSpeech(why: string): void {
    if (this.inSpeech) this.dropNoiseTurn(why);
    this.sounds?.silence();
  }

  /** The sound and label of a topic's first sentence when that one is left out: the next one takes them. */
  private readonly openings = new Map<string, Pick<TopicSentence, "topic" | "switching">>();
  /**
   * A result's sentence as it is said now: without what he has heard in an earlier result of its name (1 Jan:
   * "12:30" twice within two minutes), or null when that is all of it.
   */
  private newsIn(sentence: TopicSentence): TopicSentence | null {
    const { part } = sentence;
    const text = newsOf(part, sentence.text);
    const opening = this.openings.get(part) ?? sentence;
    if (text !== sentence.text) voiceLog("voice", "topic.known", { text: sentence.text, says: text });
    if (text === "") {
      this.openings.set(part, { topic: opening.topic, switching: opening.switching });
      return null;
    }
    this.openings.delete(part);
    return { ...sentence, text, topic: sentence.topic ?? opening.topic, switching: sentence.switching || opening.switching };
  }

  /** Gives the player a sentence of the brain's; after a question, held results leave time to answer. */
  private say(
    player: SpeechPlayer,
    sentence: Pick<TopicSentence, "text" | "topic" | "switching"> & { readonly part?: string },
  ): void {
    player.speak(sentence.text, sentence.topic, sentence.switching, sentence.part);
  }

  /**
   * Tim's words went to the brain. A reply that arrived while he talked and hasn't started never
   * plays now: it answered what he has since followed up (Tim, 1 Dec: "you have to also look at all
   * of them together"), so it goes back with his message as `[unheard: …]` and the brain answers all
   * of it in one reply (14 Nov's "you don't answer me" came from dropping it with no answer after).
   * Only a bare backchannel ("okay") lets it play. What he cut off of an answer is returned too. Held
   * `[new topic]` parts wait on (the first follows if he asks for updates), unless his words turn them away ("stop", "never
   * mind"): what of them hasn't reached him is results.ts's to say.
   */
  timSpoke(text = ""): string[] {
    const replaces = REPLACES_WAITING.test(text.trim());
    const dropWaiting = replaces || !isBackchannelOnly(text);
    if (this.waiting.length > 0)
      voiceLog("voice", dropWaiting ? "say.superseded" : "say.kept", {
        sentences: this.waiting.length,
      });
    const waiting = dropWaiting ? this.waiting.map(({ text: line }) => line) : [];
    if (dropWaiting) this.waiting = [];
    const asks = asksForUpdates(text);
    const dropped = this.topics.awaitAnswer(performance.now(), replaces, asks, isBackchannelOnly(text));
    // "Updates": the app has them, so the first plays at once (the brain says nothing to it).
    if (asks && this.topics.count > 0) this.playUpdate();
    for (const part of dropped) this.cutParts.add(part);
    if (dropped.length > 0) voiceLog("voice", "topic.dropped", { parts: dropped.length, by: text });
    const lines = unheardLines([...this.unheard, waiting]);
    this.unheard = [];
    if (lines.length > 0) voiceLog("voice", "unheard", { lines });
    return lines;
  }

  /**
   * This `[new topic]` part waits, still plays, or was cut off for good: what a restart of its reply adds
   * goes to it.
   */
  knows(part: string): boolean {
    return (
      this.cutParts.has(part) ||
      this.topics.parts.includes(part) ||
      this.player?.partsLeft.has(part) === true
    );
  }

  /** The user wants to hear what waits: this part, or the first. It plays once nothing else is heard. */
  playUpdate(part: string | null = null, atOnce = true): void {
    voiceLog("voice", "topic.wanted", { part, held: this.topics.count });
    this.topics.want(part, atOnce);
  }

  /** What an earlier call (or the page before a reload) left unheard waits in this one too. */
  restoreUpdates(results: ReadonlyArray<{ readonly id: string; readonly left: ReadonlyArray<string> }>): void {
    for (const { id, left } of results) {
      if (this.topics.parts.includes(id)) continue;
      left.forEach((text, index) =>
        this.topics.hold({ text, part: id, switching: index === 0, topic: index === 0 ? id : undefined }),
      );
    }
    noteWaiting(this.topics.parts);
  }

  /** The `[new topic]` parts that wait to play, in order: Tim has not heard them (or only their start). */
  get waitingTopics(): string[] {
    return this.topics.parts;
  }

  /** The parts that still reach him by themselves: those that wait, and the ones playing now. */
  get comingTopics(): string[] {
    const player = this.player;
    const playing =
      player !== null && (player.speaking || player.holding || performance.now() < player.audibleUntil);
    return [...new Set([...this.topics.parts, ...(playing ? this.onAir.map(({ part }) => part) : [])])];
  }

  /** This part stays unsaid from here on. */
  wasDropped(part: string): boolean {
    return this.cutParts.has(part);
  }

  /** Tim read these parts in the chat, or they are outdated: they don't play any more. */
  dropTopics(parts: ReadonlyArray<string>, stopPlaying = false): void {
    for (const part of parts) {
      this.cutParts.add(part);
      this.topics.drop(part);
      if (stopPlaying) this.player?.dropPart(part);
    }
  }

  /** The brain's answer to Tim's words is complete; held topics follow once it has played. */
  answered(withResult = false): void {
    this.topics.answered(withResult);
  }

  /** Sentences the app kept from playing (a reply's second item on): his next words report them. */
  withhold(texts: ReadonlyArray<string>): void {
    if (texts.length === 0) return;
    voiceLog("voice", "say.withheld", { text: texts[0], sentences: texts.length });
    this.unheard.push([...texts]);
  }

  /** Tim has the floor, or a reply is still waiting, playing or echoing: no held topic starts. */
  private topicBusy(now: number): boolean {
    const player = this.player;
    return (
      this.timHasTheFloor() ||
      this.waiting.length > 0 ||
      (player !== null && (player.speaking || now < player.audibleUntil + ECHO_TAIL_MS))
    );
  }

  /** Plays the next held topic when its time has come (every frame). */
  private releaseTopic(player: SpeechPlayer, now: number): void {
    // One whose time has passed is dropped (results.ts tells the engine, and that this session).
    if (this.topics.count > 0) expireResults();
    noteWaiting(this.topics.parts);
    const next = this.topics.next(this.topicBusy(now), now);
    if (next.length === 0) return;
    const topic = next.flatMap((sentence) => this.newsIn(sentence) ?? []);
    // He knew all of it: he asked for news, so the next one.
    if (topic.length === 0) return this.topics.another();
    voiceLog("voice", "topic.released", { text: topic[0]?.text, held: this.topics.count });
    this.beforeSpeech("a topic is ready");
    this.onAir = [...this.onAir.slice(-40), ...topic];
    for (const sentence of topic) this.say(player, sentence);
  }

  /**
   * Stops the reply for Tim. What he cut off of an answer never comes back by itself: his next message
   * reports it and the brain decides. Nor does a result he had begun to hear (31 Dec: "I don't want to
   * listen to updates again"); only one cut within its first second gets one more go (topicHold's giveBack).
   */
  private stopForTim(reason: string): void {
    const heardMs = this.player?.heardMs() ?? 0;
    const unsaid = this.player?.stop(`barge-in: ${reason}`) ?? [];
    // The call's own line he cut says itself again once his voice stops: it is never lost.
    for (const { text } of unsaid)
      if (this.ownLines.has(text) && !this.ownWaiting.includes(text)) this.ownWaiting.push(text);
    this.noteUnheard(unsaid, heardMs);
    this.events.onStopped?.(reason);
  }

  /**
   * The brain's compaction started, finished or stopped: its cue now and one short line, so Tim
   * hears it with the screen off. The line is the call's own, never the brain's: a cut one is not
   * reported back as unheard.
   */
  compactionNotice(kind: CompactionNoticeKind): void {
    this.sounds?.compaction(kind === "start");
    const line = speakableText(COMPACTION_LINES[kind]);
    this.ownLines.add(line);
    // A newer notice replaces one not yet said: only the compaction's latest state is told.
    this.ownWaiting = [
      ...this.ownWaiting.filter(
        (text) => !Object.values(COMPACTION_LINES).some((own) => speakableText(own) === text),
      ),
      line,
    ];
    voiceLog("voice", "say.own", { text: line, held: this.timVoiceNow() });
    if (this.player !== null) this.releaseOwn(this.player);
  }

  /**
   * Tim's own voice holds the floor now: a turn with voice in it (comb or VAD), or his words still
   * being written down. A noise turn with no voice never does (timHasTheFloor counts it).
   */
  private timVoiceNow(): boolean {
    return timVoiceHoldsFloor({
      muted: this.muted,
      inSpeech: this.inSpeech,
      turnVoiced: this.turnVoiced,
      turnVoiceMs: this.turnVoiceMs,
      pendingTranscriptions: this.pendingTranscriptions,
    });
  }

  /** Plays the call's own waiting lines once Tim's voice is not on the floor. */
  private releaseOwn(player: SpeechPlayer): void {
    if (this.ownWaiting.length === 0 || this.timVoiceNow()) return;
    if (this.inSpeech) this.dropNoiseTurn("the call's own line");
    this.sounds?.silence();
    for (const text of this.ownWaiting) player.speak(text);
    this.ownWaiting = [];
  }

  /**
   * What a stop left unsaid: an answer's rest is kept for Tim's next message, a topic's rest waits for
   * the next pause (`heardMs` is how long its cut sentence was heard; null when he tapped stop: it
   * doesn't come back).
   */
  private noteUnheard(spoken: ReadonlyArray<Said>, heardMs: number | null = null): void {
    const unsaid = spoken.filter(({ text }) => !this.ownLines.has(text));
    const played = this.onAir;
    this.onAir = [];
    const answer = unsaid.filter(({ part }) => part === undefined).map(({ text }) => text);
    if (answer.length > 0) this.unheard.push(answer);
    const cut = new Set(unsaid.flatMap(({ part }) => (part === undefined ? [] : [part])));
    // The last one first, so that they wait in the order they were in.
    for (const part of [...cut].reverse()) {
      const whole = played.filter((sentence) => sentence.part === part);
      const left = unsaid.filter((sentence) => sentence.part === part);
      const rest = left.map(({ text }, index) => ({
        text,
        part,
        // A label of its own: the topic's sound plays again, so he knows it is the update going on.
        topic: index === 0 ? `${whole[0]?.topic ?? part}, going on` : undefined,
        switching: index === 0 && whole.some(({ switching }) => switching),
      }));
      // Something of it played before the sentence he cut: that was heard.
      const heard =
        whole.length > left.length || hasBegun(part)
          ? Number.POSITIVE_INFINITY
          : left[0] === spoken[0]
            ? (heardMs ?? 0)
            : 0;
      if (whole.length > left.length || hasBegun(part)) resultBegun(part);
      const back = heardMs !== null && !this.cutParts.has(part) && this.topics.giveBack(rest, heard);
      if (!back) {
        this.cutParts.add(part);
        // Also its sentences that came in while he talked: they wait, and would play as if they were new.
        this.topics.drop(part);
      }
      voiceLog("voice", back ? "topic.back" : "topic.cut", { text: rest[0]?.text, held: this.topics.count });
    }
  }

  /**
   * Tim talking: a turn with his voice in it, the gate open on a voice, someone talking close with
   * no reply to echo (closetalk's `voiced`: nothing starts by itself then), or his words being written.
   */
  private timHasTheFloor(): boolean {
    if (this.muted) return false;
    const player = this.player;
    const replyAudible =
      player !== null &&
      !player.holding &&
      (player.speaking || performance.now() < player.audibleUntil + ECHO_TAIL_MS);
    return (
      (this.inSpeech && (this.turnVoiced || this.turnFollowsTim)) ||
      ((this.gate.open || (this.gate.voiced && !replyAudible)) && this.voiceLike) ||
      this.pendingTranscriptions > 0
    );
  }

  /** A held reply (silent) is not echoing: Tim's voice on the gate since the hold makes his words his. */
  private timOverHold(): boolean {
    return (
      this.player?.holding === true &&
      this.heldVoiceAt > this.holdAt &&
      performance.now() - this.heldVoiceAt < BARGE_WINDOW_MS
    );
  }

  /** A turn the gate opened on noise alone: no words, no voice. Nothing of it is Tim's. */
  private dropNoiseTurn(reason: string): void {
    if (!this.inSpeech || this.turnVoiced) return;
    voiceLog("voice", "turn.noise", { reason, ms: this.speechMs });
    this.inSpeech = false;
    this.stt.discard();
    this.updatePhase();
  }

  private outputWasSpeaking = false;

  /**
   * This frame's levels (0..1) and the microphone's and the reply's spectrum and waveform, in the
   * shape Presence's wave (presence/callwave.js) reads; null while voice is off.
   */
  analysis(): {
    readonly levels: { readonly input: number; readonly output: number };
    readonly spectrum: VoiceSession["spectrum"];
  } | null {
    const player = this.player;
    if (this.context === null || this.input === null || player === null) return null;
    const spectrum = this.spectrum;
    spectrum.rate = this.context.sampleRate;
    this.input.getByteFrequencyData(spectrum.input);
    this.input.getFloatTimeDomainData(spectrum.inputWave);
    if (player.speaking) {
      this.outputWasSpeaking = true;
      player.analyser.getByteFrequencyData(spectrum.output);
      player.analyser.getFloatTimeDomainData(spectrum.outputWave);
    } else if (this.outputWasSpeaking) {
      this.outputWasSpeaking = false;
      spectrum.output.fill(0);
      spectrum.outputWave.fill(0);
    }
    return {
      levels: {
        input: Math.min(1, this.micLevel * 3),
        output: player.speaking ? Math.min(1, player.voiceLevel() * 3) : 0,
      },
      spectrum,
    };
  }

  /** Drops a queued sentence that has not started playing (the hold line when the real one lands). */
  cancelQueued(text: string): boolean {
    const waiting = this.waiting.findIndex((sentence) => sentence.text === text);
    if (waiting >= 0) {
      this.waiting.splice(waiting, 1);
      return true;
    }
    return this.player?.drop(text) ?? false;
  }

  stopSpeaking(reason = "tap"): void {
    const waiting = this.waiting.map(({ text }) => ({ text }));
    this.waiting = [];
    this.ownWaiting = [];
    this.noteUnheard([...(this.player?.stop(reason) ?? []), ...waiting]);
  }

  private onFrame(pcm: Int16Array, level: number): void {
    const player = this.player;
    if (player === null) return;
    const now = performance.now();
    if (this.muted) {
      for (const sentence of this.waiting) this.say(player, sentence);
      this.waiting = [];
      this.releaseOwn(player);
      this.releaseTopic(player, now);
      const replyAudible = player.speaking || now < player.audibleUntil + ECHO_TAIL_MS;
      this.sounds?.step(!replyAudible, false);
      return;
    }
    this.micLevel = level;
    this.stt.listen(pcm);
    const vadVoice = this.stt.speechOnly && this.stt.voiceWithin(VAD_VOICE_MS);
    const voiceNow = (this.comb?.step(FRAME_MS) ?? false) || vadVoice;
    if (voiceNow) this.lastVoiceAt = now;
    this.voiceLike = !this.combProven || now - this.lastVoiceAt < VOICE_HOLD_MS;
    if (this.waiting.length > 0 && !this.timHasTheFloor()) {
      this.dropNoiseTurn("a reply is ready");
      voiceLog("voice", "say.released", { sentences: this.waiting.length });
      this.sounds?.silence();
      for (const sentence of this.waiting) this.say(player, sentence);
      this.waiting = [];
    }
    this.releaseOwn(player);
    this.releaseTopic(player, now);
    // The reply is heard while it plays, between its sentences and for its echo's tail.
    const replyAudible = player.speaking || now < player.audibleUntil + ECHO_TAIL_MS;
    const duplexEnabled =
      this.duplexHandle !== null && !this.duplexFailed && !this.duplexHandle.failed();
    if (duplexEnabled) {
      for (let i = 0; i < pcm.length; i += 1) {
        this.duplexBuf[this.duplexFilled++] = pcm[i]! / 0x8000;
        if (this.duplexFilled === DUPLEX_CHUNK_SAMPLES) {
          try {
            this.duplexHandle!.listen(this.duplexBuf, replyAudible ? 1 : 0);
          } catch (error) {
            this.failOpenDuplex(String(error));
            break;
          }
          this.duplexBuf = new Float32Array(DUPLEX_CHUNK_SAMPLES);
          this.duplexFilled = 0;
        }
      }
    }
    const mode: CloseTalkMode = replyAudible ? "speak" : this.thinking ? "think" : "listen";
    const decision =
      now < this.ignoreGateUntil
        ? null
        : this.gate.step(10 * Math.log10(level * level + 1e-12), mode, FRAME_MS);
    if (decision) this.floorDb = decision.floor;
    if (!this.gate.open || player.speaking) this.gateHasTim = false;
    if (decision?.opened || decision?.closed) {
      voiceLog("voice", decision.opened ? "gate.open" : "gate.close", {
        mode,
        by: decision.by,
        level: Math.round(decision.level),
        bar: Math.round(decision.bar),
        floor: Math.round(decision.floor),
        voice: Math.round(decision.voice),
      });
    }

    // Tim's close voice over the reply: it goes quiet now; his words make it a stop, else it goes on.
    const close = this.gate.voiced || this.gate.open;
    // The thinking pulse only into a quiet room: never with Tim's turn, a reply or its echo. Only Tim
    // holds it back afterwards: our reply's echo and plain noise also voice the gate, and counting
    // them kept the pulse off for the short thinking after a reply or "One moment.".
    // A noise turn is not his (3 Nov, walking: wind and steps opened one every 1.6 s, no pulse).
    this.sounds?.step(
      !(this.inSpeech && this.turnVoiced) &&
        !this.probing &&
        !replyAudible &&
        this.waiting.length === 0,
      close && this.voiceLike && !replyAudible,
    );
    const micDb = 20 * Math.log10(level + 1e-9);
    if (decision?.opened && decision.by === "speak") this.closeVoiceAt = this.strongVoiceAt = now;
    const vad = {
      ready: this.stt.speechOnly,
      voiceMs: this.stt.voiceMs,
      voiceNow: vadVoice,
    };
    const baseWait = endpointWait(this.partial, this.stt.speechOnly);
    const duplex = safeEvaluateDuplexPolicy(
      {
        enabled: this.duplexHandle !== null && !this.duplexFailed,
        failed: this.duplexFailed,
        inference: this.duplexInference,
        now,
        baseWaitMs: baseWait.ms,
        baseRule: baseWait.rule,
        partial: this.partial,
        hasRealWords: hasRealWords(this.partial),
        replyAudible,
        playerSpeaking: player.speaking,
        playerHolding: player.holding,
        inSpeech: this.inSpeech,
        turnVoiced: this.turnVoiced,
        micDb,
        floorDb: this.floorDb,
      },
      (error) => this.failOpenDuplex(String(error)),
    );
    const rawHold = this.bargeHold.step({
      frameMs: FRAME_MS,
      micDb,
      replyDb: 20 * Math.log10(player.level() + 1e-9),
      close,
      openedOverReply: decision?.opened === true && decision.by === "speak",
      voiceLike: this.voiceLike,
      floorDb: this.floorDb,
      vad,
      canHold: replyAudible && player.speaking && !player.holding,
    });
    let hold: BargeHold | "duplex" | null = rawHold;
    if (duplex.active) {
      if (hold !== null && hold !== "level" && duplex.suppressHold) {
        if (now - this.duplexSuppressLogAt >= 1_000) {
          this.duplexSuppressLogAt = now;
          voiceLog("voice", "barge.duplex-suppressed", {
            by: hold,
            action: this.duplexInference?.action ?? null,
          });
        }
        hold = null;
      } else if (hold === null && duplex.triggerHold) {
        hold = "duplex";
        this.closeVoiceAt = this.strongVoiceAt = now;
      }
    }
    if (hold !== null) {
      voiceLog("voice", "barge.hold", {
        by: hold,
        voiceMs: Math.round(this.stt.voiceMs),
        micDb: Math.round(micDb),
        replyDb: Math.round(this.bargeHold.replyDb),
        floorDb: Math.round(this.floorDb),
        vad: vad.ready,
      });
      this.holdAt = now;
      this.holdRead = false;
      player.hold();
      // His words decide whether the held reply stops: the probe transcribes them as he talks.
      if (!this.probing) this.beginProbe();
    }
    if (player.holding) {
      if (voiceOverHold({ close, voiceLike: this.voiceLike, vad })) this.heldVoiceAt = now;
      else if (this.heldVoiceAt < this.holdAt) this.heldVoiceAt = this.holdAt;
      const verdict = heldReply(now, this.holdAt, this.heldVoiceAt, HOLD_RELEASE_MS, HOLD_MAX_MS);
      // He said something over the held reply and went quiet ("remove"): his words are read before it
      // goes on, and they stop it (onPartial), however short (Tim, 4 Dec: "my first word … stop it").
      if (verdict === "release" && !this.holdRead && this.heldVoiceAt - this.holdAt >= HELD_ECHO_MS) {
        this.holdRead = true;
        this.stt.readNow();
      }
      if (verdict === "release" && this.stt.busy) {
        // His words are still being written; they decide.
      } else if (verdict === "release") {
        voiceLog("voice", "barge.released", { heldMs: Math.round(now - this.holdAt) });
        player.release();
      } else if (verdict === "stop") {
        // He kept talking over the held reply: his turn, from the probe's audio.
        this.bargeIn("Tim kept talking", "");
      }
    }

    if (this.probing) {
      this.stt.push(pcm);
      this.probeMs += FRAME_MS;
      // The pre-roll keeps rolling: a turn that starts as the probe ends still has its onset.
      this.preRoll.push(pcm);
      if (this.preRoll.length > PRE_ROLL_FRAMES) this.preRoll.shift();
      if (decision?.opened && decision.by === "speak") this.closeVoiceAt = now;
      if (
        tailVoiceFrame({
          now,
          speaking: player.speaking,
          audibleUntil: player.audibleUntil,
          vadVoice,
          close,
          voiceLike: this.voiceLike,
        })
      ) {
        this.tailVoiceMs += FRAME_MS;
      }
      // The reply ended while Tim is talking or after he talked in its echo tail (he answers the
      // moment the question ends): the segment is his turn, not a probe (2 Nov: his "keep it" vanished
      // three times between reply and turn; 4 Dec: "keep" and "remove" said in the tail, gone).
      if (
        probeBecomesTurn({
          replyAudible,
          close,
          voiceLike: this.voiceLike,
          tailVoiceMs: this.tailVoiceMs,
        })
      ) {
        this.probeToTurn();
        return;
      }
      // A segment never ends while someone talks close: Tim's interruption stays in one transcript.
      if (
        !replyAudible ||
        (this.probeMs >= PROBE_SEGMENT_MS && !this.gate.open && !this.gate.voiced && !vadVoice) ||
        this.probeMs >= MAX_SEGMENT_MS
      ) {
        this.endProbe();
      }
      return;
    }

    if (!this.inSpeech) {
      this.preRoll.push(pcm);
      if (this.preRoll.length > PRE_ROLL_FRAMES) this.preRoll.shift();
      // During a reply the mic goes to speech-to-text only once the gate hears someone close (its
      // pre-roll keeps the onset): a quiet room sends nothing (the eval: 182 empty transcripts in 6 min).
      // Its words cut the reply only with the gate's barge-in bar or a hold behind them (closeVoice),
      // with or without the voice detector: without it, nothing Tim said stopped a reply (15 Nov).
      if (replyAudible) {
        if (this.gate.voiced || this.gate.open || vadVoice) this.beginProbe();
      } else if (decision?.opened || this.gate.open) {
        if (duplex.suppressStart) {
          if (now - this.duplexSuppressLogAt >= 1_000) {
            this.duplexSuppressLogAt = now;
            voiceLog("voice", "turn.duplex-suppressed", {
              action: this.duplexInference?.action ?? null,
              prob: this.duplexInference ? Math.round(this.duplexInference.probs[0] * 100) / 100 : null,
            });
          }
          return;
        }
        // Opened now, or already open from the reply's last moments: either way Tim is talking.
        this.beginSpeech(false);
      }
      return;
    }

    this.stt.push(pcm);
    if (this.smartTurn !== null) {
      this.turnFrames.push(pcm);
      if (this.turnFrames.length > TURN_FRAMES_KEPT) this.turnFrames.shift();
    }
    this.speechMs += FRAME_MS;
    if (voiceNow) this.turnVoiceMs += FRAME_MS;
    if (!this.turnVoiced && (voiceNow || !this.combProven)) this.markTurnVoiced();
    const loud =
      this.gate.open ||
      this.gate.voiced ||
      20 * Math.log10(level + 1e-9) >= this.floorDb + QUIET_OVER_FLOOR_DB;
    // The voice detector, once running, says when he is quiet: a loud room no longer holds a turn open.
    const vadTurn = this.stt.speechOnly;
    // Quiet takes both witnesses: the detector's silence and a mic near the room's floor. A narrowband
    // Bluetooth headset mic (16 kHz hands-free) makes the detector miss Tim's softer words, and his
    // turns ended mid-sentence while he talked (16 Nov, "…can you make sure that now that we have").
    const heard = vadTurn
      ? this.stt.voiceWithin(VAD_VOICE_MS) || (loud && this.voiceLike && this.combProven)
      : loud && this.voiceLike;
    if (heard && this.turnVoiced) this.heardTim(now);
    const carried =
      !vadTurn && this.turnVoiced && this.gateHasTim && now - this.timHeardAt < GATE_CARRY_MS;
    if ((heard || carried) && this.closedMs > 0) this.newQuietSpell();
    this.closedMs = heard || carried ? 0 : this.closedMs + FRAME_MS;
    if (this.turnVoiced && this.closedMs === 0) this.timVoiceAt = now;
    // The local turn detector runs with the voice detector only: its quiet is what it was tuned on.
    const detector =
      this.smartTurn !== null && !this.smartTurnFailed && vadTurn && this.turnVoiced && !duplex.active;
    // One check at a time: a slow one (WASM) skips the checks it overran.
    const due =
      detector && this.smartTurn!.ready() && !this.turnAsking
        ? checkDue({ active: true, quietMs: this.closedMs, asked: this.turnAsked })
        : null;
    if (due !== null) {
      while (checkDue({ active: true, quietMs: this.closedMs, asked: this.turnAsked + 1 }) !== null)
        this.turnAsked += 1;
      this.turnAsked += 1;
      this.turnAsking = true;
      this.smartTurn!.predict(this.quietSpell, this.closedMs, this.turnAudio());
    }
    const turnWait = safeTurnDetectorWait(
      {
        active: detector,
        verdicts: this.turnVerdicts,
        spell: this.quietSpell,
        baseWaitMs: baseWait.ms,
        baseRule: baseWait.rule,
      },
      (error) => this.failOpenTurnDetector(String(error)),
    );
    const waitMs = duplex.active ? duplex.effectiveWaitMs : turnWait.ms;
    const waitRule = duplex.active ? duplex.rule : turnWait.rule;
    if (this.closedMs >= waitMs) {
      if (!this.turnVoiced) return this.dropNoiseTurn("no voice");
      voiceLog("voice", "turn.end", {
        rule: waitRule,
        quietMs: this.closedMs,
        voiceMs: this.turnVoiceMs,
        partial: this.partial,
        ...(detector && this.turnVerdicts?.spell === this.quietSpell
          ? {
              smartTurn: Math.round(this.turnVerdicts.lastProb * 1000) / 1000,
              smartTurnChecks: this.turnVerdicts.answered,
            }
          : {}),
        ...(duplex.active
          ? {
              duplexAction: this.duplexInference?.action ?? null,
              umai: duplex.umai.source,
            }
          : {}),
      });
      this.inSpeech = false;
      this.finishUtterance();
      this.updatePhase();
    }
  }

  /**
   * While a reply plays, the mic streams in short segments; a reply stops only when the gate hears
   * Tim close (in its speaking mode) and the segment's transcript has words that are his.
   */
  private beginProbe(): void {
    this.stt.warm();
    this.probing = true;
    this.probeMs = 0;
    this.probeOverReply = this.player?.speaking === true;
    this.tailVoiceMs = 0;
    this.rejectedInSegment = false;
    this.stt.discard();
    for (const frame of this.preRoll) this.stt.push(frame);
    this.preRoll = [];
  }

  private probeToTurn(): void {
    voiceLog("voice", "probe.to-turn", { ms: this.probeMs, tailVoiceMs: this.tailVoiceMs });
    this.probing = false;
    this.inSpeech = true;
    this.turnVoiced = true;
    this.turnVoiceMs = this.tailVoiceMs;
    // Begun over the reply, its audio can hold the reply's last words: they are stripped as echo.
    this.startedDuringReply = this.probeOverReply;
    this.utteranceStartedAt = performance.now() - this.probeMs;
    this.speechMs = this.probeMs;
    this.closedMs = 0;
    // A turn made from a probe has no audio here yet: the detector hears it from now on.
    this.newQuietSpell();
    this.turnFrames = [];
    this.partial = "";
    this.partials = 0;
    this.updatePhase();
  }

  private strongVoice(): boolean {
    return (
      this.gate.open ||
      performance.now() - this.strongVoiceAt < BARGE_WINDOW_MS ||
      this.timOverHold()
    );
  }

  private closeVoiceRecently(): boolean {
    return this.gate.open || performance.now() - this.closeVoiceAt < BARGE_WINDOW_MS;
  }

  /** The comb heard Tim in a turn with words: from now on loud without a voice is not him. */
  private proveComb(voiceMs: number): void {
    if (this.combProven || voiceMs < VOICE_PROOF_MS) return;
    this.combProven = true;
    voiceLog("voice", "voice-check.on", { voiceMs });
  }

  private heardTim(now: number): void {
    this.timHeardAt = this.timVoiceAt = now;
    this.gateHasTim = this.gate.open;
  }

  private markTurnVoiced(): void {
    this.turnVoiced = true;
    this.updatePhase();
  }

  private onPartial(text: string): void {
    if (this.inSpeech) {
      if (hasRealWords(text)) {
        this.proveComb(this.turnVoiceMs);
        if (!this.turnVoiced) this.markTurnVoiced();
      }
      // New words are Tim still talking, whatever the level says.
      if (wordCount(text) > wordCount(this.partial)) {
        this.closedMs = 0;
        if (this.turnVoiced) this.heardTim(performance.now());
      }
      this.partial = text;
      this.partials += 1;
      return;
    }
    if (!this.probing) return;
    const spoken = this.player?.recentlySpoken() ?? [];
    // His words over the held, silent reply, past its echo: they stop it, even one it said itself.
    if (
      this.player?.holding &&
      this.timOverHold() &&
      heldVoiceIsTim(this.heldVoiceAt - this.holdAt) &&
      isHeldAnswer(text, spoken)
    ) {
      this.bargeIn("Tim's word over the held reply", text);
      return;
    }
    if (this.player?.holding && this.strongVoice() && isTakeover(text, spoken)) {
      this.bargeIn("Tim took over", text);
      return;
    }
    if (!isInterruption(text, spoken)) return;
    if (this.closeVoiceRecently() || this.timOverHold()) {
      this.bargeIn("close voice and new words", text);
    } else if (!this.rejectedInSegment) {
      // Echo or room noise the recogniser turned into words: the gate heard nobody close.
      this.rejectedInSegment = true;
      voiceLog("voice", "barge.rejected", { reason: "words without a close voice", heard: text });
    }
  }

  /** Tim is talking over the reply: stop it and keep the segment's audio as his utterance. */
  private bargeIn(reason: string, heard: string): void {
    voiceLog("voice", "barge.in", { reason, heard });
    this.stopForTim(reason);
    this.probing = false;
    this.inSpeech = true;
    this.turnVoiced = true;
    this.turnVoiceMs = 0;
    this.startedDuringReply = true;
    this.utteranceStartedAt = performance.now() - this.probeMs;
    this.speechMs = this.probeMs;
    this.closedMs = 0;
    this.partial = heard;
    this.partials = 1;
    this.updatePhase();
  }

  /** Closes a segment. Its final transcript can still show Tim (partials lag); else it was echo. */
  private endProbe(): void {
    this.probing = false;
    const closeVoice = this.closeVoiceRecently() || this.timOverHold();
    const strong = this.strongVoice();
    const ms = this.probeMs;
    void this.stt
      .commit()
      .then((text) => {
        voiceLog("voice", "probe.segment", { ms, chars: text.trim().length, closeVoice });
        if (this.stream === null || text.trim() === "") return;
        const spoken = this.player?.recentlySpoken() ?? [];
        const takeover = Boolean(this.player?.holding) && strong && isTakeover(text, spoken);
        if (!takeover && !isInterruption(text, spoken)) return;
        if (!closeVoice) {
          voiceLog("voice", "barge.rejected", {
            reason: "words without a close voice",
            heard: text,
          });
          return;
        }
        voiceLog("voice", "barge.in", {
          reason: "close voice and new words (segment end)",
          heard: text,
        });
        this.stopForTim("close voice and new words (segment end)");
        this.deliver(stripEcho(text, spoken), spoken, {
          speechMs: PROBE_SEGMENT_MS,
          duringReply: true,
        });
      })
      .catch(() => {});
  }

  /** The turn's audio so far (its last 8 s), as the turn detector takes it. */
  private turnAudio(): Float32Array<ArrayBuffer> {
    const out = new Float32Array(this.turnFrames.length * FRAME_SAMPLES);
    let at = 0;
    for (const frame of this.turnFrames) {
      for (let i = 0; i < frame.length; i += 1) out[at + i] = frame[i]! / 0x8000;
      at += frame.length;
    }
    return at === out.length ? out : out.slice(0, at);
  }

  private beginSpeech(duringReply: boolean): void {
    this.stt.warm();
    this.newQuietSpell();
    this.turnFrames = this.smartTurn !== null ? [...this.preRoll] : [];
    this.inSpeech = true;
    this.turnVoiced = false;
    this.turnVoiceMs = 0;
    this.turnFollowsTim = performance.now() - this.timVoiceAt < FOLLOW_ON_MS;
    this.startedDuringReply = duringReply;
    this.utteranceStartedAt = performance.now() - this.preRoll.length * FRAME_MS;
    this.speechMs = 0;
    this.closedMs = 0;
    this.partial = "";
    this.partials = 0;
    this.stt.discard();
    for (const frame of this.preRoll) this.stt.push(frame);
    this.preRoll = [];
    this.updatePhase();
  }

  private finishUtterance(): void {
    const startedDuringReply = this.startedDuringReply;
    const speechMs = this.speechMs - this.closedMs;
    const partials = this.partials;
    const partial = this.partial;
    const startedAt = this.utteranceStartedAt;
    const voiceMs = this.turnVoiceMs;
    this.pendingTranscriptions += 1;
    // Noise that opened the gate has no words yet; a tick for it would sound like being heard.
    if (hasRealWords(partial)) this.blip();
    this.updatePhase();
    // The comb heard his voice: transcribed even if the voice detector missed it (a narrowband mic).
    const force = forceTranscript(voiceMs);
    void this.stt
      .commit(force)
      .then((committed) => {
        const spoken = this.player?.recentlySpoken() ?? [];
        // The final transcript came back empty though the partials had words: they were heard
        // (2 Nov: Tim's answer to "how much per day?" showed "Yeah, yeah." and then vanished).
        const fromPartial = committed.trim() === "" && hasRealWords(partial);
        if (fromPartial) voiceLog("user", "transcript.from-partial", { partial });
        const text = fromPartial ? partial : committed;
        // Without partials (the socket down, batch transcripts only) the final words prove it
        // (3 Nov: no partials for a whole call, the comb never came on and noise counted as Tim).
        if (!startedDuringReply && hasRealWords(text)) this.proveComb(voiceMs);
        this.deliver(startedDuringReply ? stripEcho(text, spoken) : text, spoken, {
          speechMs,
          partials,
          startedAt,
          duringReply: startedDuringReply,
          voiced: force,
        });
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        voiceLog("system", "error", { where: "stt", message });
        // Its sound is kept and transcribed once speech is back, whole: a partial is only what was read so far
        // (1 Dec: a 10 s partial went on for a 96 s answer, the rest was lost).
        const onHeldAudio = this.events.onHeldAudio;
        if (error instanceof SttFailed && onHeldAudio !== undefined && error.audio.length > 0) {
          const spoken = this.player?.recentlySpoken() ?? [];
          voiceLog("user", "transcript.held", {
            partial,
            speechMs: Math.round(speechMs),
            audioMs: Math.round((error.audio.length / STT_SAMPLE_RATE) * 1000),
            because: message.slice(0, 200),
          });
          onHeldAudio(error.audio, { partial, speechMs, duringReply: startedDuringReply, spoken });
          return;
        }
        // The final transcript failed (the computer's speech service gone, this phone's recogniser
        // out of memory), but the live partials heard the words: send those, never drop them
        // (17 Nov: four minutes of Tim's words were lost this way).
        if (hasRealWords(partial)) {
          voiceLog("user", "transcript.from-partial", { partial, because: message.slice(0, 200) });
          const spoken = this.player?.recentlySpoken() ?? [];
          this.deliver(startedDuringReply ? stripEcho(partial, spoken) : partial, spoken, {
            speechMs,
            partials,
            startedAt,
            duringReply: startedDuringReply,
          });
          return;
        }
        this.events.onError(voiceErrorText(error));
      })
      .finally(() => {
        this.pendingTranscriptions -= 1;
        this.updatePhase();
      });
  }

  private deliver(
    transcript: string,
    spoken: ReadonlyArray<string>,
    info: {
      readonly speechMs: number;
      readonly partials?: number;
      readonly startedAt?: number;
      readonly duringReply: boolean;
      /** The comb or the voice detector heard his voice in it (replyTail.ts FORCE_VOICE_MS). */
      readonly voiced?: boolean;
    },
  ): void {
    const heard = asciiPunctuation(transcript)
      .replace(/^[\s.,;:!?…-]+/, "")
      .trim();
    const words = heard.split(/\s+/).filter(Boolean);
    const drop = !hasRealWords(heard)
      ? "no real words"
      : isNoisePhrase(heard)
        ? "a phrase made up from noise"
        : isEchoOfSpoken(heard, spoken)
          ? "our own words coming back"
          : words.length === 1 && info.speechMs < MIN_LONE_WORD_MS && info.voiced !== true
            ? "a lone word from a short noise"
            : null;
    const detail = {
      text: heard,
      speechMs: Math.round(info.speechMs),
      partials: info.partials ?? null,
      startedMsAgo: info.startedAt ? Math.round(performance.now() - info.startedAt) : null,
      duringReply: info.duringReply,
    };
    if (this.stream === null) return;
    if (drop !== null) {
      voiceLog("user", "utterance.dropped", { ...detail, reason: drop });
      return;
    }
    voiceLog("user", "utterance", detail);
    this.events.onUtterance(heard);
  }

  /** A soft tick the moment an utterance is captured, so Tim hears he was heard. */
  private blip(): void {
    const context = this.context;
    if (context === null) return;
    this.ignoreGateUntil = performance.now() + BLIP_IGNORE_MS;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = 880;
    gain.gain.setValueAtTime(0.04, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.12);
    oscillator.connect(gain).connect(soundOutput(context));
    oscillator.start();
    oscillator.stop(context.currentTime + 0.12);
  }

  private updatePhase(): void {
    if (this.stream === null) return this.setPhase("off");
    if (this.inSpeech && this.turnVoiced) return this.setPhase("hearing");
    if (this.player?.speaking) return this.setPhase("speaking");
    if (this.pendingTranscriptions > 0) return this.setPhase("transcribing");
    this.setPhase("listening");
  }

  private setPhase(phase: VoicePhase): void {
    if (phase === this.phase) return;
    this.phase = phase;
    this.events.onPhase(phase);
  }
}
