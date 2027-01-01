// The voice's engine (useVoiceEngine): the brain thread, the outbox that sends the user's words, the
// call and its spoken replies, without a look. VoiceHost draws it as the voice bar; v3 (src/voice/v3)
// as its chat, call button and strip. The call's own code loads on the first call.
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { readFileAsDataUrl } from "~/lib/imageCompression";
import { newMessageId, newThreadId, randomUUID } from "~/lib/ids";
import {
  useHarnessDown,
  useHarnessLink,
  useProjects,
  useThreadShells,
  useThreadVisibleTurnItems,
} from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { primaryServerSettingsAtom } from "../state/server";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useVoiceBrainContext } from "../state/voiceBrainContext";
import { uploadVoiceFile } from "../state/voiceUpload";
import { brainFileReader } from "./adapters";
import { stripAudioTags } from "./audioTags";
import { applyCardTags, takeCards } from "./brainCards";
import { compactEstimateMs, compactionDue, shareBrainThread } from "./brainCompaction";
import { COMPACTION_END_SETTLE_MS, NO_COMPACTION_NOTICE, stepCompactionNotice } from "./compactionNotice";
import { markBriefed, needsBrief, withBrief, withCanvas } from "./brief";
import { afterCanvasShown } from "./canvasShown";
import {
  coalescibleRun,
  supersededReply,
  type Unanswered,
  UNANSWERED_MAX,
  unansweredLines,
  waitForMore,
} from "./coalesce";
import {
  followCommand,
  isFollowing,
  isFollowLabEnabled,
  isBrainFocusOwned,
  setFollowing,
  subscribeFollow,
  takeAboutCards,
  takeFocus,
} from "./follow";
import { clearOnAir } from "./onAir";
import { settleBrainThread } from "./settleThread";
import { isBackchannelOnly } from "./backchannel";
import type { VoicePhase, VoiceSession } from "./speech";
import {
  cutsBefore,
  FROM_THE_START,
  restartedReplies,
  resumeAt,
  type Said,
  type SaidMark,
  wholeSentences,
} from "./cutReply";
import { takeSentences } from "./speechText";
import { setCallLive } from "./phoneUpdate";
import type { VoiceBar, VoiceBarModel, VoiceBarState } from "./VoiceBar";
import type { VoiceFileRef } from "./VoiceInput";
import { closeVoiceSettings, CONNECTED_HOLD_MS, onVoiceSettingsClosed, openVoiceSettings } from "./settingsOpen";
import { endVoiceLogSession, startVoiceLogSession, voiceLog } from "./voiceLog";
import {
  isGatewayStatus,
  NOT_SENT_TEXT,
  BRAIN_RETRY_TEXT,
  HELD_TEXT,
  OFFLINE_TEXT,
  SIGNED_OUT_TEXT,
  VOICE_SLOW_TEXT,
  REQUEST_TIMEOUT_MS,
  UNREACHABLE_TEXT,
  voiceErrorText,
  withTimeout,
} from "./voiceErrors";
import {
  checkLink,
  linkIsDown,
  markLinkDown,
  onLinkUp,
  useLinkDown,
  useLinkSignedOut,
} from "./voiceLink";
import { autoStartCall, replyVoice, useAutoStartCall, useSyncedSettings } from "./settingsStore";
import { type ItemState, lateAnswers, NO_ITEMS, oneItem, outsideRuns } from "./oneThing";
import { connectPreview } from "./connectPreview";
import {
  fillRecording,
  type HeldWords,
  heldWords,
  holdRecording,
  holdWords,
  mergeWords,
  outboxReady,
  recordingAudio,
  recordingFailed,
  releaseWords,
  retryJournal,
  useHeldWords,
} from "./voiceOutbox";
import { heldSince, ownHeldWords } from "./heldSession";
import { syncVoiceTheme } from "./voiceThemeSync";
import { setStreamerMode } from "./streamerMode";
import { type SendTyped, type SendTypedOptions, typedSend } from "./sendTyped";
import {
  closeThread,
  isBackToBrain,
  openThreadNow,
  sendToOpenThread,
  useOpenThread,
  useOpenThreadLive,
} from "./subThread";
import { OPEN_THREAD_TAG } from "./subThreadTags";
import {
  ANY_HEARD_TAG,
  forgetSpoken,
  inboxCallStarted,
  replyFinished,
  reportPresent,
  trackSpoken,
} from "./inbox/store";
import { ANY_TOPIC_TAG } from "./topics/model";
import {
  ANY_RESULT_TAG,
  expireResults,
  leftOver,
  newsOf,
  noteResult,
  noteWaiting,
  OPEN_RESULT_TAG,
  openResult,
  readOutdated,
  RESULT_GONE_EVENT,
  type ResultGone,
  resultMarks,
  resultsCall,
  resultWritten,
  takePlays,
  UPDATE_PLAY_EVENT,
  unheardResults,
  waitingLines,
} from "./results";
import { topicReplyFinished, topicsCall, trackTopicSpoken } from "./topics/store";

// A LALALA_MODEL test run gets its own thread, so it never becomes the user's voice thread.
const voiceThreadTitle = (config: VoiceConfig | null) =>
  config?.model ? `voice test (${config.model})` : "voice";
// Thinking shows only after the user has been quiet this long, so a pause never reads as done.
const THINKING_AFTER_QUIET_MS = 1_500;
// From the user's words until the thread shows its run, so the send's round trip never flashes listening.
const AWAIT_RUN_MS = 3_000;
// What the brain says or thinks; anything else in its turn (a command, a search, a file) is work.
const TALK_ITEMS = new Set([
  "user_message",
  "assistant_message",
  "reasoning",
  "notification",
  "system_notice",
  "checkpoint",
]);
// No thread rows yet (an open thread before its first snapshot).
const NO_ROWS: ReturnType<typeof useThreadVisibleTurnItems> = [];
const MODELS_READ_EVERY_MS = 250;
/** In a call this long without a voice: the screen says it. A phone's normal load takes 5 to 13 s. */
const VOICE_SLOW_MS = 20_000;
const RECONNECT_EVERY_MS = 2_000;
/** The brain puts this before outside material, at the start or after its answer to the user (brain.md). */
const NEW_TOPIC_TAG = /\s*\[new topic\]\s*/gi;
// The marker becomes a paragraph break plus this invisible mark, so the material after it is its
// own sentence and the topic sound plays right before it.
const TOPIC_MARK = "\u2063";
// An update about a card the user is looking at (`[new topic] [about: <id>]`): it still waits for their
// turn to end, but plays as plain speech, without the UPDATE takeover and its sound. Same length as
// TOPIC_MARK, so offsets into the text hold whichever way it was decided.
const QUIET_TOPIC_MARK = "\u2064";
const ABOUT_TOPIC_TAG = /\s*\[new topic\]\s*\[about:\s*([^\]]*)\]\s*/gi;
const ABOUT_TAG = /\s*\[about:[^\]]*\]\s*/gi;
const ANY_TOPIC_MARK = /[\u2063\u2064]/;
const opensTopic = (text: string) => /^\s*[\u2063\u2064]/.test(text);
// `[tidy]` repacks the open canvas, `[tidy: <group name>]` only that group.
const TIDY_TAG = /\[tidy(?::\s*([^\]]*))?\]\s*/gi;
// `[settle]` settles the current brain thread in T3 Code.
const SETTLE_TAG = /\[settle\]\s*/gi;
// A call whose mic another tab or app holds tries again this often until it opens.
const MIC_RETRY_MS = 4_000;
const MIC_IN_USE = /microphone is in use/i;
// `[streamer: on]` / `[streamer: off]` flips streamer mode, the same switch as in settings.
const STREAMER_TAG = /\[streamer:\s*(on|off)\s*\]\s*/gi;
// A sent `/compact` counts as running this long at most, until its run shows on the thread.
const COMPACT_SHOWS_MS = 10_000;

// Pictures go inside the send as data URLs, so a send with them may take longer.
const SEND_WITH_IMAGES_TIMEOUT_MS = 30_000;
// Tries for one held message while lalala answers (1, 2, 4, 8, 16 s apart, then every 16 s, never giving up);
// after this many the bar says they aren't sent yet. Offline doesn't count.
const SEND_TRIES = 6;
const sendBackoffMs = (tries: number) => Math.min(16_000, 1_000 * 2 ** (tries - 1));
// While anything is held, the outbox and its recordings are tried again this often (a send that stopped on
// a missing thread or model, a transcript while speech is down), besides when the link comes back.
const HELD_RETRY_MS = 15_000;
/** The longest held words wait for a running compaction before they go anyway. */
const COMPACT_WAIT_MS = 30_000;
// A send is answered or times out (REQUEST_TIMEOUT_MS) within this: words held longer show on the bar, so a
// normal send never flashes it. A held recording shows at once, and is first tried again after RECORDING_RETRY_MS.
const HELD_SHOWS_MS = 10_000;
const RECORDING_RETRY_MS = 3_000;
// A recording whose transcript failed this often while live words transcribed fine stops holding the line.
const RECORDING_STUCK_TRIES = 3;
/**
 * A recording still waiting for its words holds the words after it only this long, even while speech stays
 * down: typed words never need speech (9 Dec: two failed recordings held "why does it not recover"
 * on the phone from 7:58 to 18:07). It stays held and goes once speech is back.
 */
const RECORDING_HOLDS_LINE_MS = 60_000;
// The user's newest words went this long ago and still aren't on the thread: replies stop waiting for them.
const NEWEST_UNSEEN_MS = 5_000;
// How often held words check whether the user has finished talking (coalesce.ts).
const COALESCE_POLL_MS = 100;

// Whether the canvas (its store) has loaded: v3 loads it on the Canvas tab's first open.
const CANVAS_LOADED = "lalala:canvas-loaded";
const canvasLoadedNow = () => globalThis.__lalalaCanvases !== undefined;
const subscribeCanvasLoaded = (listener: () => void) => {
  window.addEventListener(CANVAS_LOADED, listener);
  return () => window.removeEventListener(CANVAS_LOADED, listener);
};

// The call's code (microphone, speech-to-text, the reply voice and its models) loads on the first
// call, or on held recordings: a typed send never needs it, so the chat opens without it.
const loadSpeech = () => import("./speech");
const loadStt = () => import("./realtimeStt");
const loadBrowserSpeech = () => import("./browserSpeech/browser");

type SendOutcome =
  | { readonly sent: true }
  | {
      readonly sent: false;
      readonly retry: boolean;
      readonly message: string;
      readonly timedOut?: boolean;
    };

type VoiceConfig = {
  readonly workspaceRoot: string;
  /** LALALA_MODEL: a model for new voice threads instead of the default model's. */
  readonly model: string | null;
};

/**
 * lalala: a hands-free conversation with the brain thread (LALALA_THREAD_ID). The user's
 * words go to that thread as turns, its finished replies are spoken back, and the thread (a normal
 * agent with T3's tools) acts on the instance or edits this UI. Ctrl+Option+V toggles the mic.
 */
declare global {
  /** The bar's typed send, for cards (extras/ may not import the host): true once the words are held. */
  var __lalalaSendTyped: SendTyped | undefined;
}

/** What the voice bar shows and does: every VoiceBar prop the host decides. */
export type VoiceBarDrive = Omit<Parameters<typeof VoiceBar>[0], "settings" | "preview">;

export type VoiceEngine = {
  /** The bar's props (VoiceHost renders VoiceBar with them). */
  readonly bar: VoiceBarDrive;
  /** The user's typed words (with pictures and uploaded files) into the outbox, without starting a call; `spoken`: sent from the composer's mic. */
  readonly sendWords: (
    text: string,
    images?: ReadonlyArray<File>,
    files?: ReadonlyArray<VoiceFileRef>,
    spoken?: boolean,
  ) => boolean;
  /** Starts the call, or ends it (what the bar's main button does). */
  readonly toggleCall: () => void;
  /** Starts the call; a live one goes on (v3's CALL). */
  readonly startCall: () => void;
  /** Ends the call at once, even while a reply plays or the call is still connecting (v3's End). */
  readonly endCall: () => void;
  /** Stops the reply playing now; the call goes on. */
  readonly stopReply: () => void;
  /** Brings a mic the platform paused back (the paused call's tap). */
  readonly revive: () => void;
  /** Opens the microphone picked in settings now, mid-call (v3's audio route picker). */
  readonly switchMic: () => void;
  /** The user's mic is muted for this call. */
  readonly muted: boolean;
  /** Sends `/compact` to the brain thread now (the "…" menu's Compact chat). */
  readonly compactNow: () => Promise<boolean>;
  /** Tries the held words again now, without starting a call (v3's held banner). */
  readonly retryHeld: () => void;
  readonly phase: VoicePhase;
  readonly starting: boolean;
  readonly compacting: boolean;
  readonly thinking: boolean;
  /** The brain thread, once known. */
  readonly brainThreadId: string | null;
};

/**
 * Everything the voice does, without its look: VoiceHost draws it as the bar, v3 as its chat and
 * call. `prewarmOnShow`: start the speech models once the page is shown (the bar), else on the
 * first call (v3's chat loads without them).
 */
export function useVoiceEngine({
  autoStart = false,
  prewarmOnShow = true,
}: {
  /** Starts the call as soon as the voice is set up (lalala.talk, right after pairing). */
  readonly autoStart?: boolean;
  readonly prewarmOnShow?: boolean;
} = {}): VoiceEngine | null {
  const environmentId = usePrimaryEnvironmentId();
  const projects = useProjects();
  const shells = useThreadShells();
  const link = useHarnessLink();
  const down = useHarnessDown();
  const serverSettings = useAtomValue(primaryServerSettingsAtom);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });

  const [config, setConfig] = useState<VoiceConfig | null>(null);
  const [phase, setPhase] = useState<VoicePhase>("off");
  const [quiet, setQuiet] = useState(true);
  const quietTimerRef = useRef<number | null>(null);
  const [awaitingRun, setAwaitingRun] = useState(false);
  const awaitTimerRef = useRef<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Between the tap and a live microphone (permission, speech socket): Presence's connecting look.
  const [starting, setStarting] = useState(false);
  // When the user last cut a reply off; the bar shows Presence's stopped look.
  const [stoppedAt, setStoppedAt] = useState(0);
  // The user's mic is muted for this call (the bar's mic cell); the call and its replies go on.
  const [muted, setMuted] = useState(false);
  // The platform took the mic away mid-call (iOS: another app playing sound); a tap takes it back.
  const [micPaused, setMicPaused] = useState(false);
  const sessionRef = useRef<VoiceSession | null>(null);
  const micRetryRef = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the busy mic's quiet retry (a browser timer) when the host goes away
  useEffect(() => () => window.clearTimeout(micRetryRef.current), []);
  // A tap while the mic opens would start a second session that nothing ever stops (13 Nov).
  const startingRef = useRef(false);
  const endedWhileLoadingRef = useRef(false);
  const sessionStartedAtRef = useRef(0);
  /** Replies to words the user has since followed up: only a result behind the answer plays. */
  const staleRef = useRef(new Set<string>());
  /** The `[new topic]` parts results.ts knows of. */
  const openedRef = useRef(new Set<string>());
  // When the user's last words went to the thread (performance time), for the log's reply timings.
  const sentAtRef = useRef(0);
  /** The send's wall time, to tell this turn's items from the previous turn's. */
  const sentEpochRef = useRef(0);
  /** The brain started a tool in this turn (it will be slow). */
  const workStartedRef = useRef(false);
  const firstTextLoggedRef = useRef(false);
  // How much of each reply has been queued for speech, by turn item id.
  const spokenRef = useRef(new Map<string, number>());
  // Replies already spoken to the end: never read again, since the offsets above are into the
  // stripped text and a hot reload that changes the stripping left them pointing at old tails.
  const finishedRef = useRef(new Set<string>());
  // Focus tags already applied, by turn item id; and whether the user asked to be shown something.
  const focusedRef = useRef(new Map<string, number>());
  const passiveFollowedRef = useRef<Map<string, number> | null>(null);
  const tidiedRef = useRef(new Set<string>());
  const settledRef = useRef(new Set<string>());
  // How many `[new topic]` parts of each reply have started, by turn item id.
  const topicPartsRef = useRef(new Map<string, number>());
  // Labs "One thing at a time" (oneThing.ts): where each reply part stands in a list it reads out,
  // and what of each reply was kept from playing, by turn item id, until it finishes.
  const itemStatesRef = useRef(new Map<string, ItemState>());
  const withheldRef = useRef(new Map<string, string[]>());
  // A reply cut off by something from outside and written again (cutReply.ts): what the call took of
  // each reply, the part a restart goes on with, the newest reply spoken, and halves not told whole yet.
  const saidRef = useRef(new Map<string, Said>());
  const resumedRef = useRef(new Map<string, { id: string; parts: number; at: number }>());
  const lastSpokenRef = useRef<string | null>(null);
  const cutTailsRef = useRef(new Map<string, string>());
  const oneThing = useSyncedSettings().labs.oneThing;
  // Per `[about: …]` update (reply id and its index): whether its card was on screen when it arrived.
  const quietTopicsRef = useRef(new Map<string, boolean>());
  // The user's latest words: a reply after them on the thread is their answer.
  const awaitedMessageRef = useRef<string | null>(null);
  // Their newest words that say something (not a bare "okay"), and when they went: a reply that
  // started before them is to something they followed up, and never plays (coalesce.ts).
  const newestWordsRef = useRef<{ messageId: string; sentAt: number | null } | null>(null);
  // Their messages sent in this call and not answered yet: the next message lists them (`[unanswered: …]`).
  const unansweredRef = useRef<Unanswered[]>([]);
  // Spoken words held in this page and never tried: they may still join the words before them.
  const mergeableRef = useRef(new Set<string>());
  // The thread this client just created, until its shell arrives.
  const pendingThreadIdRef = useRef<ThreadId | null>(null);
  // The page can't reach lalala: the user's words wait in the outbox (voiceOutbox) until it can.
  const linkDown = useLinkDown();
  const signedOut = useLinkSignedOut();
  // Restored words (an earlier page left them) wait in the chat for Send or Drop: never sent, retried or
  // shown on the bar from here (heldSession).
  const everyHeld = useHeldWords();
  const held = useMemo(() => ownHeldWords(everyHeld), [everyHeld]);
  const heldCount = held.length;
  const drainingRef = useRef(false);
  const transcribingRef = useRef(false);
  // When a live utterance last transcribed (speech works), so a recording that still fails can't hold the line.
  const sttWorkedAtRef = useRef(0);
  // This page sent words itself: its state is loaded, so held words may go before the thread shows.
  const sentHereRef = useRef(false);
  // The outbox's oldest held words failed again and again while lalala answers; the bar says so (it keeps trying).
  const [notSent, setNotSent] = useState(false);
  // The oldest held words have waited past a normal send: the bar shows what it holds.
  const [heldLong, setHeldLong] = useState(false);

  const project = projects.find(
    (candidate) =>
      candidate.environmentId === environmentId &&
      config !== null &&
      candidate.workspaceRoot === config.workspaceRoot,
  );
  const voiceThread = shells
    .filter(
      (shell) =>
        project !== undefined &&
        shell.environmentId === project.environmentId &&
        shell.projectId === project.id &&
        shell.title === voiceThreadTitle(config) &&
        shell.archivedAt === null &&
        shell.deletedAt === null,
    )
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const voiceThreadRef = voiceThread
    ? scopeThreadRef(voiceThread.environmentId, voiceThread.id)
    : null;
  // lalala.talk: the harness and speech adapters stand in for the dev server and the speech service.
  const harness = globalThis.__lalalaAdapters?.harness;
  const following = useSyncExternalStore(subscribeFollow, isFollowing, () => false);
  // Out of a call too where follow is on or the brain's replies carry cards (brainCards.ts).
  const brainItems = useThreadVisibleTurnItems(
    phase === "off" && !following && !brainFileReader() ? null : voiceThreadRef,
  );
  // A thread open instead of the brain (subThread.ts): the call speaks its replies, not the brain's,
  // and sends the user's words to it. The brain's replies from before it opened still play (its
  // "Opening it." with the `[open thread: …]` tag); back with the brain, what it said meanwhile plays.
  const openThread = useOpenThread();
  const openLive = useOpenThreadLive();
  const openRows = openLive?.rows ?? NO_ROWS;
  const items = useMemo(() => {
    if (openThread === null) return brainItems;
    const before = brainItems.filter(
      ({ item }) => Date.parse(item.startedAt ?? item.updatedAt) <= openThread.at,
    );
    return before.length === 0 ? openRows : [...before, ...openRows];
  }, [openThread, brainItems, openRows]);
  // Which thread `items` is ("brain" or the open thread's id), and the one whose replies were seeded.
  const itemsOf = openThread === null ? "brain" : openLive === null ? null : openThread.id;
  const seededItemsRef = useRef<string>("brain");
  const thinking =
    openThread === null ? threadRuntimeIsActive(voiceThread?.runtime) : openLive?.active === true;
  const brainContext = useVoiceBrainContext(voiceThreadRef);
  // When this page sent a `/compact`, until its run shows or ends; and the usage it compacted.
  const [compactSentAt, setCompactSentAt] = useState<number | null>(null);
  const compactedForRef = useRef<number | null>(null);
  // The user's words that wait for the compaction, so they and the brief land after it.
  const compactWaitersRef = useRef<Array<() => void>>([]);
  // The `/compact` on its way to T3, so words spoken meanwhile wait for it too.
  const compactSendingRef = useRef<Promise<boolean> | null>(null);
  const compacting =
    brainContext?.compacting === true ||
    (compactSentAt !== null && (brainContext?.compactedAt ?? 0) < compactSentAt);
  // A compaction is the thread's run too, but no reply: the call waits through it, with the bar's
  // defrag and no thinking pulse (16 Nov: the pulse looped through a whole /compact).
  const replying = thinking && !compacting;
  // The provider failing and retrying its request (16 Nov: eight retries, 105 s of a looping pulse
  // in a demo): the bar says so instead of thinking.
  const brainRetrying = thinking && items.some(({ item }) => item.retrying === true);

  // The in-browser models' download and warm-up (the bar's readout); null once ready.
  const [loading, setLoading] = useState<ReadonlyArray<VoiceBarModel> | null>(null);
  // Why the reply voice is still not loaded while it tries again (never quiet on "voice loading").
  const [voiceLoadError, setVoiceLoadError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the speech models' workers (outside React) once the canvas is shown, so a call finds them ready
  useEffect(() => {
    // The connect preview is a picture of lalala.talk before pairing: no speech to load.
    if (config === null || connectPreview || !prewarmOnShow) return;
    return afterCanvasShown(() => void loadBrowserSpeech().then(({ prewarm }) => prewarm()));
  }, [config, prewarmOnShow]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the dev server's voice config once
  useEffect(() => {
    let cancelled = false;
    (harness
      ? harness.config()
      : fetch("/__lalala/config", { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }).then((response) =>
          response.ok ? (response.json() as Promise<VoiceConfig>) : null,
        ))
      .then((value) => {
        if (!cancelled) setConfig(value);
      })
      .catch(() => {
        if (!cancelled) setConfig(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const live = phase !== "off" || starting;
  // When this call began to wait for the voice.
  const voiceWaitRef = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the in-browser models' load state (workers outside React) while a call loads them, and whenever it changes after that
  useEffect(() => {
    if (!live) return;
    voiceWaitRef.current = Date.now();
    let timer = 0;
    let stopped = false;
    let unsubscribe = () => {};
    void loadBrowserSpeech().then(({ speechProgress, speechStatus, subscribeSpeechState }) => {
      if (stopped) return;
      const read = () => {
        const models = speechProgress();
        setLoading(models);
        // A voice that isn't there says so on the screen, also between its tries and later in the call
        // (31 Dec: two calls in silence, "VOICE LOADING" all along).
        const voice = speechStatus("voice");
        // A download shows its bytes: the wait counts from its end, or from when the voice was last there.
        const downloading = models?.some(({ done, loaded, total }) => !done && loaded < total) === true;
        if (voice?.phase === "ready" || downloading) voiceWaitRef.current = Date.now();
        const slow = Date.now() - voiceWaitRef.current > VOICE_SLOW_MS;
        // The voice first; then hearing him, where this browser does that (null while the computer does).
        const trouble =
          voice?.trouble ?? speechStatus("stt")?.trouble ?? (slow ? VOICE_SLOW_TEXT : null);
        setVoiceLoadError((before) => {
          if (trouble !== null && trouble !== before) voiceLog("system", "voice.missing", { message: trouble });
          return trouble;
        });
        window.clearTimeout(timer);
        if (models !== null || voice?.phase !== "ready") timer = window.setTimeout(read, MODELS_READ_EVERY_MS);
      };
      unsubscribe = subscribeSpeechState(read);
      read();
    });
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [live]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls lalala while the bar says it is unreachable, and clears that once it answers again
  useEffect(() => {
    if (error !== UNREACHABLE_TEXT) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      (harness
        ? harness.config().then(() => true)
        : fetch("/__lalala/config", {
            cache: "no-store",
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          }).then((response) => response.ok)
      )
        .then((ok) => {
          if (!cancelled && ok) setError((now) => (now === UNREACHABLE_TEXT ? null : now));
        })
        .catch(() => {});
    }, RECONNECT_EVERY_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [error, harness]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installs the brain-edited theme file as T3's "Voice" theme
  useEffect(() => syncVoiceTheme(), []);

  /**
   * T3's "compact when you return": a big brain context whose cache went cold compacts before
   * the user's next words. True while a compaction runs, so the caller waits for it.
   */
  const compactIfDue = useEffectEvent(async (why: string, force = false): Promise<boolean> => {
    if (compacting) return true;
    if (compactSendingRef.current !== null) return compactSendingRef.current;
    if (environmentId === null || voiceThread === undefined || thinking) return false;
    if (!force) {
      if (brainContext === null || !compactionDue(brainContext, Date.now())) return false;
      if (compactedForRef.current === brainContext.reportedAt) return false;
    }
    if (brainContext !== null) compactedForRef.current = brainContext.reportedAt;
    const tokens = brainContext?.usedTokens ?? null;
    const sending = (async () => {
      const sentAt = Date.now();
      voiceLog("system", "compact", { why, tokens });
      const result = await startTurn({
        environmentId,
        input: {
          threadId: voiceThread.id,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: "/compact",
            attachments: [],
            // Asked for (the "…" menu) it is the user's own /compact; otherwise T3's compact-on-return.
            ...(force ? {} : { idleCompaction: "onReturn" as const }),
          },
          runtimeMode: voiceThread.runtimeMode,
          interactionMode: voiceThread.interactionMode,
          createdAt: new Date(sentAt).toISOString(),
        },
      });
      if (result._tag === "Failure") {
        const failure = squashAtomCommandFailure(result);
        voiceLog("system", "error", { where: "compact", message: String(failure) });
        return false;
      }
      setCompactSentAt(sentAt);
      window.setTimeout(
        () => setCompactSentAt((current) => (current === sentAt ? null : current)),
        COMPACT_SHOWS_MS,
      );
      return true;
    })();
    compactSendingRef.current = sending;
    return sending.finally(() => {
      compactSendingRef.current = null;
    });
  });

  const brainKnown = brainContext !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- compacts a big, cold brain when the page opens (T3's "compact when you return")
  useEffect(() => {
    if (brainKnown) void compactIfDue("page open");
  }, [brainKnown]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lets the user's words that waited for a compaction go once it ended
  useEffect(() => {
    if (compacting) return;
    for (const resolve of compactWaitersRef.current.splice(0)) resolve();
  }, [compacting]);

  // Tim with the screen off hears a compaction: a cue and "Compacting. Please wait." as it starts, and
  // a cue and "Compacting is done." once a newer compaction finished (compactionNotice.ts).
  const noticeRef = useRef(NO_COMPACTION_NOTICE);
  const callTalking = phase !== "off" && !starting;
  const noticeCompaction = useEffectEvent(() => {
    const session = sessionRef.current;
    if (session === null || !callTalking) {
      noticeRef.current = NO_COMPACTION_NOTICE;
      return;
    }
    const next = stepCompactionNotice(noticeRef.current, compacting, brainContext?.compactedAt ?? null);
    noticeRef.current = next.state;
    if (next.say === null) return;
    voiceLog("system", "compact.notice", { say: next.say });
    session.compactionNotice(next.say);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- speaks the compaction's start and end into the live call
  useEffect(() => {
    if (compacting) {
      noticeCompaction();
      return;
    }
    // Its end waits a moment: compacting can blink off between the sent /compact and its run showing.
    const timer = window.setTimeout(noticeCompaction, COMPACTION_END_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [compacting, callTalking]);

  const brainThreadId = voiceThread?.id ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the settings sheet (rendered by the bar, without the thread) which thread is the brain
  useEffect(() => {
    shareBrainThread(
      environmentId === null || brainThreadId === null
        ? null
        : scopeThreadRef(environmentId, brainThreadId),
    );
  }, [environmentId, brainThreadId]);

  /**
   * The user's words join the outbox, which sends them in order; true once they are held. Spoken
   * words wait only while the user talks on (then they go with what they say next as one message), and
   * go into the brain's running turn; typed ones wait for its end.
   */
  const send = (
    text: string,
    images: ReadonlyArray<File> = [],
    files: ReadonlyArray<VoiceFileRef> = [],
    spoken = false,
  ) => {
    const session = sessionRef.current;
    const answers = session?.timSpoke(text) ?? [];
    const unheard = [...unheardResults(session?.comingTopics ?? null), ...answers];
    if (unheard.length > answers.length) voiceLog("voice", "results.unheard", { lines: unheard });
    reportPresent();
    sentHereRef.current = true;
    const words = holdWords(text, images, files, unheard, spoken);
    awaitedMessageRef.current = words.messageId;
    if (!isBackchannelOnly(text)) newestWordsRef.current = { messageId: words.messageId, sentAt: null };
    if (spoken && images.length === 0 && files.length === 0) mergeableRef.current.add(words.id);
    if (linkIsDown() || heldWords().length > 1) voiceLog("user", "held", { text, held: heldWords().length });
    setNotSent(false);
    // New words wait behind a held recording: try it now, speech may be back.
    if (ownHeldWords(heldWords()).some((words) => words.recording !== null)) void transcribeHeld();
    void drain();
    return true;
  };

  /**
   * The next held words to send: oldest first; a recording still waiting for its words holds the line.
   * Only this page's own: restored words wait for a tap on Send and never hold the line.
   */
  const nextToSend = (): HeldWords | undefined => {
    for (const words of ownHeldWords(heldWords())) {
      if (words.recording === null) return words;
      const stuck =
        (words.recording.tries >= RECORDING_STUCK_TRIES && sttWorkedAtRef.current > heldSince(words)) ||
        Date.now() - heldSince(words) > RECORDING_HOLDS_LINE_MS;
      if (!stuck) return undefined;
    }
    return undefined;
  };

  /**
   * Turns held recordings into words, oldest first, once speech-to-text works again; the words keep their place
   * in the outbox, which sends them. A recording that still fails stays and is tried again later.
   */
  const transcribeHeld = useEffectEvent(async () => {
    if (transcribingRef.current) return;
    transcribingRef.current = true;
    try {
      await outboxReady;
      // A restored recording is transcribed only once a tap on Send made it this page's own.
      if (!ownHeldWords(heldWords()).some((words) => words.recording !== null)) return;
      const [{ heardLater }, { transcribeAudio }] = await Promise.all([loadSpeech(), loadStt()]);
      for (const words of ownHeldWords(heldWords())) {
        const recording = words.recording;
        if (recording === null) continue;
        const audio = await recordingAudio(words.id);
        if (audio === null) {
          // The sound is gone (no IndexedDB after a reload): the partial is all there is.
          voiceLog("system", "transcript.audio-lost", { id: words.id, partial: recording.info.partial });
          fillRecording(words.id, heardLater(recording.info.partial, recording.info));
          continue;
        }
        try {
          const transcript = await transcribeAudio(audio);
          const text = heardLater(transcript, recording.info);
          voiceLog("user", "transcript.recovered", {
            text: transcript,
            kept: text !== null,
            audioMs: recording.ms,
            tries: recording.tries,
            heldMs: Date.now() - words.at,
          });
          fillRecording(words.id, text);
          if (text !== null) awaitedMessageRef.current = words.messageId;
          if (text !== null && !isBackchannelOnly(text) && heldWords().at(-1)?.id === words.id) {
            newestWordsRef.current = { messageId: words.messageId, sentAt: null };
          }
        } catch (error) {
          recordingFailed(words.id);
          voiceLog("system", "transcript.retry-failed", {
            id: words.id,
            tries: recording.tries + 1,
            message: error instanceof Error ? error.message.slice(0, 200) : String(error),
          });
          break;
        }
      }
    } finally {
      transcribingRef.current = false;
    }
    void drain();
  });

  /**
   * Spoken words at the head of the outbox wait while the user talks on, then go
   * with everything they said meanwhile as one message (1 Dec: several messages in a row each got
   * their own answer). Words already tried never join others: T3 may have taken them.
   */
  const coalesceHead = async (words: HeldWords): Promise<HeldWords> => {
    if (!mergeableRef.current.has(words.id)) return words;
    const run = () => coalescibleRun(ownHeldWords(heldWords()), mergeableRef.current);
    while (waitForMore(run(), Date.now(), sessionRef.current?.userTalking ?? false)) {
      await new Promise((resolve) => window.setTimeout(resolve, COALESCE_POLL_MS));
    }
    const parts = run();
    for (const part of parts) mergeableRef.current.delete(part.id);
    mergeableRef.current.delete(words.id);
    if (parts.length < 2 || parts[0]?.id !== words.id) {
      return heldWords().find((held) => held.id === words.id) ?? words;
    }
    const joined = mergeWords(parts.map((part) => part.id));
    if (joined === undefined) return words;
    voiceLog("user", "coalesced", { parts: parts.length, text: joined.text });
    const gone = new Set(parts.slice(1).map((part) => part.messageId));
    if (awaitedMessageRef.current !== null && gone.has(awaitedMessageRef.current)) {
      awaitedMessageRef.current = joined.messageId;
    }
    const newest = newestWordsRef.current;
    if (newest !== null && gone.has(newest.messageId)) {
      newestWordsRef.current = { messageId: joined.messageId, sentAt: null };
    }
    return joined;
  };

  /**
   * Sends the held words oldest first, each after a compaction that is due or running (its turn
   * re-reads less). Offline they wait for the link; a failure while lalala answers retries with
   * backoff, for as long as it takes (the bar says so after a few tries). Nothing leaves the outbox
   * until the thread took it.
   */
  const drain = useEffectEvent(async () => {
    if (drainingRef.current) return;
    drainingRef.current = true;
    try {
      await outboxReady;
      let tries = 0;
      for (let next = nextToSend(); next !== undefined; next = nextToSend()) {
        if (linkIsDown()) return;
        const words = await coalesceHead(next);
        if (linkIsDown()) return;
        // Bounded: on a dead link the compaction never answers and held the words forever (9 Dec);
        // the send below finds the outage and marks the link down instead.
        if ((await withTimeout(compactIfDue("send"), REQUEST_TIMEOUT_MS)) === true) {
          await withTimeout(
            new Promise<void>((resolve) => compactWaitersRef.current.push(resolve)),
            COMPACT_WAIT_MS,
          );
        }
        const outcome = await sendNow(words);
        if (outcome.sent) {
          releaseWords(words.id);
          tries = 0;
          setNotSent(false);
          continue;
        }
        tries += 1;
        voiceLog("system", "send.failed", {
          text: words.text,
          tries,
          message: outcome.message,
          heldMs: Date.now() - words.at,
          held: heldWords().length,
        });
        // Nowhere to send yet (no thread, no model): they stay, and the held retry tries again.
        if (!outcome.retry) return;
        // No answer at all is the outage itself; an answered failure asks whether lalala is there.
        if (outcome.timedOut) {
          markLinkDown("send timed out");
          return;
        }
        if (!(await checkLink("send failed"))) return;
        if (tries === SEND_TRIES) {
          voiceLog("system", "send.still-failing", { text: words.text, tries, held: heldWords().length });
          setNotSent(true);
        }
        await new Promise((resolve) => window.setTimeout(resolve, sendBackoffMs(tries)));
      }
    } finally {
      drainingRef.current = false;
    }
  });

  /** The user's words (spoken, or typed in the bar's input with its pictures and uploaded files) as a turn on the voice thread, made on first use. */
  const sendNow = useEffectEvent(
    async ({
      text,
      images,
      files,
      messageId,
      commandId,
      unheard,
      spoken,
    }: HeldWords): Promise<SendOutcome> => {
      if (openThreadNow() !== null) return sendToThread({ text, images, files, messageId });
      if (environmentId === null || project === undefined) {
        setError("No brain thread yet: pair with T3 Code in the settings.");
        return { sent: false, retry: false, message: "no brain thread" };
      }
      const defaultSelection = serverSettings.defaultModelSelection;
      const modelSelection =
        defaultSelection !== null && config?.model
          ? // Same instance and options (effort) as the default; only the model differs.
            { ...defaultSelection, model: config.model }
          : defaultSelection;
      const createdAt = new Date().toISOString();
      // The data-URL form startTurn persists itself (the composer's path without upload URLs).
      const attachments = await Promise.all(
        images.map(async (file) => ({
          type: "image" as const,
          id: randomUUID(),
          name: file.name || "image",
          mimeType: file.type,
          sizeBytes: file.size,
          dataUrl: await readFileAsDataUrl(file),
        })),
      );
      const message = {
        messageId,
        role: "user" as const,
        attachments: [...attachments, ...files],
        ...(spoken === true ? { spoken: true } : {}),
      };
      const existingThreadId = voiceThread?.id ?? pendingThreadIdRef.current;
      if (existingThreadId === null && modelSelection === null) {
        setError("Pick a default model in Settings first.");
        return { sent: false, retry: false, message: "no default model" };
      }
      const threadId = existingThreadId ?? newThreadId();
      if (existingThreadId === null) pendingThreadIdRef.current = threadId;
      const follow = followCommand(text);
      if (follow === false || (follow === true && isFollowLabEnabled())) setFollowing(follow);
      const briefed =
        existingThreadId === null || needsBrief(threadId, brainItems, brainContext?.compactedAt ?? null);
      // Their earlier messages in this call still waiting for an answer: this one is answered with them.
      const unanswered =
        sessionRef.current === null
          ? []
          : unansweredLines(unansweredRef.current, messageId, Date.now());
      const waiting = waitingLines(sessionRef.current?.waitingTopics ?? []);
      const tagged = withCanvas(text, unheard, unanswered, waiting);
      const turnMessage = briefed ? withBrief(tagged) : { text: tagged };
      // A send queued on a dead connection never fails on its own; it counts as failed after this.
      let timer = 0;
      const timedOut = new Promise<"timeout">((resolve) => {
        timer = window.setTimeout(
          () => resolve("timeout"),
          images.length > 0 ? SEND_WITH_IMAGES_TIMEOUT_MS : REQUEST_TIMEOUT_MS,
        );
      });
      const turn =
        existingThreadId !== null || modelSelection === null
          ? startTurn({
              environmentId,
              input: {
                commandId,
                threadId,
                message: { ...message, ...turnMessage },
                runtimeMode: voiceThread?.runtimeMode ?? "full-access",
                interactionMode: voiceThread?.interactionMode ?? "default",
                createdAt,
              },
            })
          : startTurn({
              environmentId,
              input: {
                commandId,
                threadId,
                message: { ...message, ...turnMessage },
                modelSelection,
                runtimeMode: "full-access",
                interactionMode: "default",
                bootstrap: {
                  createThread: {
                    projectId: project.id,
                    title: voiceThreadTitle(config),
                    modelSelection,
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    branch: null,
                    worktreePath: null,
                    createdAt,
                  },
                },
                createdAt,
              },
            });
      const result = await Promise.race([turn, timedOut]).finally(() => window.clearTimeout(timer));
      if (result === "timeout" || result._tag === "Failure") {
        if (existingThreadId === null) pendingThreadIdRef.current = null;
        const failure = result === "timeout" ? null : squashAtomCommandFailure(result);
        // The standalone's send aborts itself after the same time (a TimeoutError).
        if (
          result === "timeout" ||
          (failure instanceof DOMException && failure.name === "TimeoutError")
        ) {
          return { sent: false, retry: true, message: "send timed out", timedOut: true };
        }
        return { sent: false, retry: true, message: voiceErrorText(failure) };
      }
      if (briefed) markBriefed(threadId);
      if (newestWordsRef.current?.messageId === messageId) {
        newestWordsRef.current = { messageId, sentAt: Date.now() };
      }
      if (sessionRef.current !== null && !isBackchannelOnly(text)) {
        unansweredRef.current = [
          ...unansweredRef.current.filter((entry) => entry.messageId !== messageId),
          { messageId, text, at: Date.now() },
        ].slice(-UNANSWERED_MAX);
      }
      voiceLog("user", "send", {
        text,
        unheard: unheard.length,
        unanswered: unanswered.length,
        waiting: waiting.length,
        briefed,
        threadId,
        images: images.length,
        files: files.length,
      });
      sentAtRef.current = performance.now();
      sentEpochRef.current = Date.now();
      workStartedRef.current = false;
      firstTextLoggedRef.current = false;
      return { sent: true };
    },
  );

  /**
   * The user's words while a thread is open instead of the brain (subThread.ts): to that thread as
   * they are, no canvas tag or brain rules. "Back to brain" (said or typed) goes nowhere: it closes it.
   */
  const sendToThread = useEffectEvent(
    async ({
      text,
      images,
      files,
      messageId,
    }: Pick<HeldWords, "text" | "images" | "files" | "messageId">): Promise<SendOutcome> => {
      const thread = openThreadNow();
      if (thread === null) return { sent: false, retry: true, message: "the thread closed" };
      if (isBackToBrain(text)) {
        closeThread("voice");
        unansweredRef.current = [];
        sessionRef.current?.speak("Back with lalala.", true);
        return { sent: true };
      }
      if (images.length > 0 || files.length > 0) {
        voiceLog("user", "thread.attachments-dropped", { id: thread.id, images: images.length, files: files.length });
      }
      if (text.trim() === "") return { sent: true };
      let timer = 0;
      const timedOut = new Promise<"timeout">((resolve) => {
        timer = window.setTimeout(() => resolve("timeout"), REQUEST_TIMEOUT_MS);
      });
      try {
        const result = await Promise.race([sendToOpenThread(text, messageId), timedOut]);
        if (result === "timeout") return { sent: false, retry: true, message: "send timed out", timedOut: true };
      } catch (error) {
        return { sent: false, retry: true, message: voiceErrorText(error) };
      } finally {
        window.clearTimeout(timer);
      }
      if (newestWordsRef.current?.messageId === messageId) {
        newestWordsRef.current = { messageId, sentAt: Date.now() };
      }
      voiceLog("user", "send", { text, threadId: thread.id, openThread: true });
      sentAtRef.current = performance.now();
      sentEpochRef.current = Date.now();
      workStartedRef.current = false;
      firstTextLoggedRef.current = false;
      return { sent: true };
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends the held words (and transcribes held recordings) when the link (voiceLink, outside React) comes back
  useEffect(
    () =>
      onLinkUp(() => {
        retryJournal();
        void transcribeHeld();
        void drain();
      }),
    [],
  );

  // This page's own held words (and restored ones a tap on Send made its own before the call loaded) go once
  // the voice thread is known (sooner, a new thread would start). Words a reload left wait for that tap.
  const voiceThreadKnown = voiceThread !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends words a reload or a closed tab left in the outbox (localStorage) once the thread is there
  useEffect(() => {
    if (!voiceThreadKnown || ownHeldWords(heldWords()).length === 0) return;
    void transcribeHeld();
    void drain();
  }, [voiceThreadKnown]);

  // While anything is held, it is tried again every HELD_RETRY_MS and when the page comes back to the front,
  // whatever stopped it (a missing thread, speech down, a send that kept failing).
  const anyHeld = heldCount > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a browser timer and visibility listener that retry the outbox (outside React) while it holds words
  useEffect(() => {
    if (!anyHeld) return;
    const retry = () => {
      if (!voiceThreadKnown && !sentHereRef.current) return;
      void transcribeHeld();
      void drain();
    };
    const timer = window.setInterval(retry, HELD_RETRY_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") retry();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [anyHeld, voiceThreadKnown]);

  // The oldest held words show on the bar once they've waited longer than a send takes.
  const oldestHeldAt = held[0] === undefined ? null : heldSince(held[0]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a browser timer: the bar shows held words only after a normal send's time
  useEffect(() => {
    setHeldLong(false);
    if (oldestHeldAt === null) return;
    const timer = window.setTimeout(
      () => setHeldLong(true),
      Math.max(0, oldestHeldAt + HELD_SHOWS_MS - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [oldestHeldAt]);

  // Ends the call whatever it is doing (v3's End; the bar's tap ends it once nothing plays).
  const hangUp = useEffectEvent((why: string) => {
    window.clearTimeout(micRetryRef.current);
    // Still loading the call's code: it never opens the mic.
    if (startingRef.current && sessionRef.current === null) endedWhileLoadingRef.current = true;
    const current = sessionRef.current;
    if (current === null) return;
    current.stop();
    sessionRef.current = null;
    setMuted(false);
    forgetSpoken();
    resultsCall(false);
    topicsCall("end");
    endVoiceLogSession(why);
  });

  const toggle = useEffectEvent(async (quiet = false) => {
    if (startingRef.current) return;
    // A call started by hand ends auto start's wait for a tap.
    if (!sessionRef.current?.active) disarmAutoStartRef.current?.();
    const current = sessionRef.current;
    // A tap on the paused bar brings the mic back; it never hangs up.
    if (current?.active && current.micPausedForTap) {
      current.revive();
      return;
    }
    // While a reply plays, a tap only stops the reply; on a phone its speaker sits next to the mic.
    if (current?.active && phase === "speaking") {
      current.stopSpeaking("tap");
      setStoppedAt(Date.now());
      return;
    }
    if (current?.active) {
      hangUp("mic off (tap)");
      return;
    }
    window.clearTimeout(micRetryRef.current);
    clearOnAir();
    // A quiet retry keeps the message up until the call really starts.
    if (!quiet) setError(null);
    // The call's code loads on the first call (v3's chat opens without it); a second tap meanwhile waits.
    startingRef.current = true;
    endedWhileLoadingRef.current = false;
    setStarting(true);
    let VoiceSessionClass: typeof VoiceSession;
    let sampleRate: number;
    try {
      const [speech, stt] = await Promise.all([loadSpeech(), loadStt()]);
      VoiceSessionClass = speech.VoiceSession;
      sampleRate = stt.STT_SAMPLE_RATE;
      void loadBrowserSpeech().then(({ prewarm }) => prewarm());
    } catch (cause) {
      startingRef.current = false;
      setStarting(false);
      setError(voiceErrorText(cause));
      return;
    }
    // Ended (v3's End) before the call's code was there: no mic opens.
    if (endedWhileLoadingRef.current) {
      startingRef.current = false;
      setStarting(false);
      return;
    }
    const session = new VoiceSessionClass({
      onPhase: (next) => {
        setPhase(next);
        if (quietTimerRef.current !== null) window.clearTimeout(quietTimerRef.current);
        quietTimerRef.current = null;
        if (next === "hearing") {
          setError(null);
          setQuiet(false);
          return;
        }
        // From the user's last voice, not this change (transcribing then listening flipped the bar back
        // to listening), checked again when due: their turn can end while the user still talks (3 Nov).
        const settle = () => {
          const left = THINKING_AFTER_QUIET_MS - (performance.now() - session.lastUserVoiceAt);
          quietTimerRef.current = left > 0 ? window.setTimeout(settle, left) : null;
          setQuiet(left <= 0);
        };
        settle();
      },
      onUtterance: (text) => {
        sttWorkedAtRef.current = Date.now();
        setAwaitingRun(true);
        if (awaitTimerRef.current !== null) window.clearTimeout(awaitTimerRef.current);
        awaitTimerRef.current = window.setTimeout(() => setAwaitingRun(false), AWAIT_RUN_MS);
        void send(text, [], [], true);
      },
      // The transcript failed: the sound waits in the outbox, in its place, until speech is back.
      onHeldAudio: (audio, info) => {
        reportPresent();
        sentHereRef.current = true;
        holdRecording(audio, info, sampleRate);
        window.setTimeout(() => void transcribeHeld(), RECORDING_RETRY_MS);
      },
      onError: (message) => {
        voiceLog("system", "error", { where: "voice", message });
        setError(message);
      },
      onStopped: () => setStoppedAt(Date.now()),
      onMicPaused: setMicPaused,
    });
    startVoiceLogSession({ voice: replyVoice(), thread: voiceThread?.id ?? null });
    inboxCallStarted();
    resultsCall(true);
    topicsCall("start");
    sessionRef.current = session;
    sessionStartedAtRef.current = Date.now();
    setCallLive(true);
    setStarting(true);
    startingRef.current = true;
    void compactIfDue("call start");
    try {
      await session.start();
      session.restoreUpdates(leftOver());
      // Muted before the call: it starts muted.
      if (muted) session.setMuted(true);
    } catch (cause) {
      // Whatever the start opened (the audio context, a mic it did get) is let go at once.
      session.stop();
      sessionRef.current = null;
      resultsCall(false);
      const message = voiceErrorText(cause);
      setError(message);
      // The mic is busy elsewhere: try again quietly until it's free, no tap needed.
      if (MIC_IN_USE.test(message)) {
        micRetryRef.current = window.setTimeout(() => {
          if (sessionRef.current !== null) return;
          if (document.visibilityState === "visible") void toggle(true);
          else document.addEventListener("visibilitychange", () => void toggle(true), { once: true });
        }, MIC_RETRY_MS);
      }
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the session while the brain works, so the user needs a little more to cut in (Presence's think bar)
  useEffect(() => {
    sessionRef.current?.setThinking(replying);
  }, [replying]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts the cards and templates named in the brain's finished replies on the canvas
  // v3 loads the canvas on its tab's first open: the cards the brain named meanwhile go on then.
  const canvasLoaded = useSyncExternalStore(subscribeCanvasLoaded, canvasLoadedNow, () => false);
  useEffect(() => {
    const readFile = brainFileReader();
    if (voiceThread) applyCardTags(voiceThread.id, brainItems, readFile);
  }, [brainItems, voiceThread?.id, canvasLoaded]);

  // Passive follow: when Follow is on, focus cards named by incoming `[focus: …]` or `[about: …]`
  // tags even when voice is OFF (e.g. on a big screen). Seeds existing history on first snapshot so
  // reloading or re-enabling Follow never jumps to an old message.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the canvas camera in response to incoming brain messages while follow is enabled
  useEffect(() => {
    if (!following) {
      passiveFollowedRef.current = null;
      return;
    }
    if (brainItems.length === 0) return;
    if (passiveFollowedRef.current === null) {
      const seed = new Map<string, number>();
      for (const { item } of brainItems) {
        if (item.type !== "assistant_message" || item.parentItemId !== null) continue;
        const count = takeFocus(item.text).cards.length + takeAboutCards(item.text).length;
        seed.set(item.id, count);
      }
      passiveFollowedRef.current = seed;
      return;
    }
    const seen = passiveFollowedRef.current;
    for (const { item, visibility } of brainItems) {
      if (item.type !== "assistant_message" || visibility !== "local") continue;
      if (item.parentItemId !== null) continue;
      const { cards: focusCards, go: focusGo } = takeFocus(item.text);
      const aboutCards = takeAboutCards(item.text);
      const total = focusCards.length + aboutCards.length;
      const prev = seen.get(item.id) ?? 0;
      if (total <= prev) continue;
      seen.set(item.id, total);
      // During an active call, `[focus:]` is handled by the voice loop below; passive follow still
      // covers `[about:]` updates and any `[focus:]` when voice is off.
      const passiveFocus = sessionRef.current === null && !isBrainFocusOwned();
      const card = passiveFocus ? (focusCards.at(-1) ?? aboutCards.at(-1)) : aboutCards.at(-1);
      // Only a `[show: …]` opens another canvas; a focus or an about aims it (Tim, 16 Dec).
      const go = passiveFocus && focusCards.length > 0 && (focusGo.at(-1) ?? false);
      if (card) {
        voiceLog("brain", "follow.focus", {
          card,
          via: sessionRef.current === null ? "passive" : "about",
        });
        globalThis.__lalalaCanvases?.focus?.(card, false, go);
      }
    }
  }, [brainItems, following]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- speaks the voice thread's replies sentence by sentence as they stream while the mic is on
  useEffect(() => {
    // A thread just opened in place of the brain: what it said before never plays, only its next
    // replies. (Back with the brain, its replies that came meanwhile play as they would have.)
    if (itemsOf === null) return;
    if (seededItemsRef.current !== itemsOf) {
      seededItemsRef.current = itemsOf;
      if (itemsOf !== "brain") {
        for (const { item } of openRows) if (item.type === "assistant_message") finishedRef.current.add(item.id);
        voiceLog("brain", "thread.seeded", { id: itemsOf, rows: openRows.length });
      }
    }
    const session = sessionRef.current;
    if (session === null) return;
    readOutdated(brainItems);
    // Replies in runs only something from outside woke wait like a `[new topic]`, marker or not.
    const outside = outsideRuns(items);
    // Unless it is the answer to the user's words that came late.
    const late = lateAnswers(items, outside);
    // The user's latest words on the thread (by message id; an older bridge's rows carry none).
    const awaited = awaitedMessageRef.current;
    const asked =
      awaited === null
        ? undefined
        : items.findLast(
            ({ item }) =>
              item.type === "user_message" && (item.messageId ?? awaited) === awaited,
          )?.item;
    // By the server's start times: the bridge's rows come in update order.
    const askedAt = asked ? DateTime.toEpochMillis(asked.startedAt ?? asked.updatedAt) : undefined;
    // Their newest words that say something: a reply started before them never plays (coalesce.ts).
    // Not on the thread yet, every reply still coming is from before them, until they're long sent.
    const newest = newestWordsRef.current;
    const newestItem =
      newest === null
        ? undefined
        : items.findLast(
            ({ item }) =>
              item.type === "user_message" &&
              (item.messageId ?? newest.messageId) === newest.messageId,
          )?.item;
    const newestAt = newestItem
      ? DateTime.toEpochMillis(newestItem.startedAt ?? newestItem.updatedAt)
      : undefined;
    const supersedes =
      newest !== null &&
      (newestItem !== undefined ||
        newest.sentAt === null ||
        Date.now() - newest.sentAt < NEWEST_UNSEEN_MS);
    const cuts = cutsBefore(items);
    for (const { item, visibility } of items) {
      const startedAt = DateTime.toEpochMillis(item.startedAt ?? item.updatedAt);
      const thisTurn = sentEpochRef.current > 0 && startedAt >= sentEpochRef.current - 500;
      if (thisTurn && !TALK_ITEMS.has(item.type)) workStartedRef.current = true;
      if (item.type !== "assistant_message" || visibility !== "local") continue;
      if (item.parentItemId !== null) continue;
      if (startedAt < sessionStartedAtRef.current - 1_000) continue;
      // Focus tags move the canvas and are never spoken, nor is the brain's `[new topic]` marker.
      const tidies = [...item.text.matchAll(TIDY_TAG)].map((m) =>
        (m[1] ?? "").replace(/[`"]/g, "").trim(),
      );
      const wantsSettle = SETTLE_TAG.test(item.text);
      SETTLE_TAG.lastIndex = 0;
      // Whether an update is about a card on screen is decided once, when its tag first arrives.
      let abouts = 0;
      const marked = stripAudioTags(takeCards(item.text).text, item.streaming)
        // What the brain says about a result (results.ts) is never spoken.
        .replace(ANY_RESULT_TAG, " ")
        .replace(item.streaming ? OPEN_RESULT_TAG : /$^/, "")
        // The away inbox's `[heard: …]` is never spoken (inbox/store.ts).
        .replace(ANY_HEARD_TAG, " ")
        // Topic tags (topics/model.ts) are never spoken either.
        .replace(ANY_TOPIC_TAG, " ")
        .replace(ABOUT_TOPIC_TAG, (_tag, card: string) => {
          const key = `${item.id}#${abouts++}`;
          let quiet = quietTopicsRef.current.get(key);
          if (quiet === undefined) {
            quiet = globalThis.__lalalaCanvases?.inView?.(card) ?? false;
            quietTopicsRef.current.set(key, quiet);
            voiceLog("brain", "update.about", { card, inView: quiet });
          }
          return `\n\n${quiet ? QUIET_TOPIC_MARK : TOPIC_MARK}`;
        })
        .replace(NEW_TOPIC_TAG, `\n\n${TOPIC_MARK}`)
        .replace(ABOUT_TAG, " ")
        .replace(TIDY_TAG, "")
        .replace(SETTLE_TAG, "")
        .replace(OPEN_THREAD_TAG, "")
        .replace(STREAMER_TAG, "");
      const streamer = [...item.text.matchAll(STREAMER_TAG)].at(-1)?.[1]?.toLowerCase();
      if (thisTurn && streamer) setStreamerMode(streamer === "on");
      const forced =
        item.runId != null && outside.has(item.runId) && !late.has(item.id) && !/^\s*[\u2063\u2064]/.test(marked);
      if (forced && !finishedRef.current.has(item.id) && !topicPartsRef.current.has(item.id))
        voiceLog("brain", "topic.forced", { text: marked.slice(0, 140) });
      const { text, cards, go: cardsGo } = takeFocus(forced ? `${TOPIC_MARK}${marked}` : marked);
      if (thisTurn && tidies.length > 0 && !tidiedRef.current.has(item.id)) {
        tidiedRef.current.add(item.id);
        const canvases = globalThis.__lalalaCanvases;
        for (const group of tidies) {
          if (group === "") canvases?.tidy?.();
          else voiceLog("brain", "tidy.group", { group, found: canvases?.tidyGroup?.(group) });
        }
        if (tidies.includes("")) voiceLog("brain", "tidy", {});
      }
      if (thisTurn && wantsSettle && !settledRef.current.has(item.id)) {
        settledRef.current.add(item.id);
        void settleBrainThread("brain");
      }
      const focused = focusedRef.current.get(item.id) ?? 0;
      if (thisTurn && cards.length > focused) {
        focusedRef.current.set(item.id, cards.length);
        const card = cards.at(-1);
        // The brain adds a focus tag only when follow is on or the user asked to see a card; a regex
        // over the transcript missed "shout me" and "follow the card", so its tag is trusted.
        // v3 opens its Canvas tab for it first (v3/brainFocus.ts), whatever tab is open.
        if (card && !isBrainFocusOwned()) {
          const go = cardsGo.at(-1) ?? false;
          voiceLog("brain", "focus", { card, go });
          globalThis.__lalalaCanvases?.focus?.(card, false, go);
        }
      }
      if (finishedRef.current.has(item.id)) continue;
      let queued = spokenRef.current.get(item.id) ?? 0;
      if (supersedes) {
        // Wait for the reply's first words (past a tag still coming in) to tell an answer from a `[new topic]`.
        if (item.streaming && !/[\p{L}\p{N}]/u.test(text.replace(/\[[^\]]*$/, ""))) continue;
        // Past its answer, in a `[new topic]` part: that brings something from outside, whatever came before it.
        const inTopic = (topicPartsRef.current.get(item.id) ?? 0) > 0;
        if (
          !inTopic &&
          !staleRef.current.has(item.id) &&
          supersededReply(startedAt, opensTopic(text), newestAt)
        ) {
          staleRef.current.add(item.id);
          voiceLog("brain", "reply.superseded", {
            text: text.slice(queued, queued + 140),
            spokenBefore: queued,
            streaming: item.streaming,
          });
        }
      }
      if (staleRef.current.has(item.id)) {
        // The answer never plays; a result the brain put behind it in the same reply still does.
        const result = text.slice(queued).search(ANY_TOPIC_MARK);
        if (result < 0) {
          if (item.streaming) continue;
          finishedRef.current.add(item.id);
          replyFinished(item.id, item.text);
          topicReplyFinished(item.id, item.text);
          continue;
        }
        staleRef.current.delete(item.id);
        queued += result;
        spokenRef.current.set(item.id, queued);
      }
      if (queued === 0 && !resumedRef.current.has(item.id)) {
        // A cut reply written again: it goes on after the sentences the half already gave the call.
        let from: SaidMark | null = FROM_THE_START;
        let half = "";
        const halves = cuts.get(item.id) ?? [late.get(item.id) ?? []].flat();
        for (const cut of halves) {
          const said = saidRef.current.get(cut.id);
          const point = said === undefined ? FROM_THE_START : resumeAt(said, text, item.streaming);
          if (point === null) from = null;
          else if (from !== null && point.at > from.at) [from, half] = [point, cut.id];
        }
        if (from === null) continue;
        if (from.at > 0) {
          queued = from.at;
          topicPartsRef.current.set(item.id, from.parts);
          // Straight after the half it is the same part (one Tim cut stays cut); with something else
          // said in between, a part of its own.
          const earlier = resumedRef.current.get(half);
          const row = halves.find((cut) => cut.id === half);
          const part =
            earlier !== undefined && from.parts <= earlier.parts
              ? { ...earlier, parts: from.parts }
              : {
                  id: half,
                  parts: from.parts,
                  at: row ? DateTime.toEpochMillis(row.startedAt ?? row.updatedAt) : startedAt,
                };
          const goesOn = lastSpokenRef.current === half || session.knows(`${part.id}#${part.parts}`);
          resumedRef.current.set(item.id, goesOn ? part : { id: item.id, parts: 0, at: startedAt });
          voiceLog("brain", "reply.resumed", { from: queued, goesOn, text: text.slice(queued, queued + 140) });
        }
      }
      if (queued >= text.length && item.streaming) continue;
      // Only this turn's reply: the previous turn's finished one is still in the list (eval 2 Nov:
      // first-text read 1 ms after every send).
      if (!firstTextLoggedRef.current && text.length > 0 && thisTurn) {
        firstTextLoggedRef.current = true;
        voiceLog("brain", "first-text", {
          msSinceSend: Math.round(performance.now() - sentAtRef.current),
          streaming: item.streaming,
        });
      }
      // A reply stopped mid-sentence: its half sentence is never spoken.
      const speakable = item.cut ? wholeSentences(text) : text;
      const { sentences, consumed } = takeSentences(speakable.slice(queued), !item.streaming);
      spokenRef.current.set(item.id, queued + consumed);
      if (item.cut) {
        const tail = text.slice(queued + consumed).trim();
        if (/[\p{L}\p{N}]/u.test(tail)) cutTailsRef.current.set(item.id, tail);
      }
      const resumed = resumedRef.current.get(item.id);
      const marks = [...(saidRef.current.get(item.id)?.marks ?? [])];
      let end = queued;
      let resultMarksNow: ReturnType<typeof resultMarks> | null = null;
      for (const [index, sentence] of sentences.entries()) {
        voiceLog("brain", "sentence", {
          text: sentence,
          streaming: item.streaming,
          msSinceSend:
            sentAtRef.current > 0 ? Math.round(performance.now() - sentAtRef.current) : null,
        });
        const switching = opensTopic(sentence);
        const quiet = sentence.trimStart().startsWith(QUIET_TOPIC_MARK);
        const opensReply = (queued === 0 && index === 0) || switching;
        // What follows a `[new topic]` waits while the user's turn is open (topicHold); the rest answers them.
        const parts = (topicPartsRef.current.get(item.id) ?? 0) + (switching ? 1 : 0);
        topicPartsRef.current.set(item.id, parts);
        const goesOn = resumed !== undefined && parts <= resumed.parts;
        const owner = goesOn ? resumed.id : item.id;
        const part = parts > 0 ? `${owner}#${parts}` : undefined;
        end = text.indexOf(sentence, end) + sentence.length;
        marks.push({ at: end, parts });
        saidRef.current.set(item.id, { text, marks: [...marks] });
        lastSpokenRef.current = item.id;
        if (part !== undefined) resultMarksNow ??= resultMarks(item.text, forced, startedAt);
        const mark = resultMarksNow?.get(parts);
        // Also the rest of a reply cut off and written again: it can be a part of its own then.
        if (part !== undefined && !openedRef.current.has(part)) {
          openedRef.current.add(part);
          openResult(part, item.id, goesOn ? resumed.at : startedAt, mark, (cuts.get(item.id) ?? []).map(({ id }) => id));
          if (mark?.until !== undefined && mark.until <= Date.now()) {
            // Past before it could be said: the brain hears that, with its first words.
            noteResult(part, item.id, sentence.replaceAll(TOPIC_MARK, "").replaceAll(QUIET_TOPIC_MARK, "").trim(), startedAt, mark);
            expireResults();
          }
        }
        if (oneThing) {
          // A reply (or `[new topic]` part) that lists several things plays only its first (oneThing.ts).
          const key = part ?? owner;
          const listed = oneItem(itemStatesRef.current.get(key) ?? NO_ITEMS, sentence);
          itemStatesRef.current.set(key, listed.state);
          if (!listed.speak) {
            const kept = sentence.replaceAll(TOPIC_MARK, "").replaceAll(QUIET_TOPIC_MARK, "").trim();
            // The rest of a result he won't hear: it stays marked in the chat, and the brain is told.
            if (part !== undefined) {
              if (/[\p{L}\p{N}]/u.test(kept) && !session.wasDropped(part) && newsOf(part, kept) !== "") noteResult(part, item.id, kept, startedAt, mark);
              continue;
            }
            withheldRef.current.set(item.id, [...(withheldRef.current.get(item.id) ?? []), kept]);
            continue;
          }
        }
        const spoken = session.speak(
          sentence.replaceAll(TOPIC_MARK, "").replaceAll(QUIET_TOPIC_MARK, ""),
          opensReply,
          switching && !quiet,
          part,
        );
        if (part !== undefined && spoken !== "") noteResult(part, item.id, spoken, startedAt, mark);
        trackSpoken(item.id, spoken);
        trackTopicSpoken(item.id, spoken);
      }
      if (item.streaming) continue;
      finishedRef.current.add(item.id);
      replyFinished(item.id, item.text);
      topicReplyFinished(item.id, item.text);
      resultWritten(item.id);
      const withheld = withheldRef.current.get(item.id);
      if (withheld !== undefined) {
        withheldRef.current.delete(item.id);
        session.withhold(withheld);
      }
      // A finished reply after their words that doesn't open on `[new topic]` is their answer ("..." too).
      // One cut off mid-way isn't yet: its restart is.
      if (askedAt !== undefined && startedAt >= askedAt && !opensTopic(text) && !(item.cut && thinking)) {
        session.answered();
        unansweredRef.current = [];
      } else if (askedAt !== undefined && startedAt >= askedAt && !item.cut && !(item.runId != null && outside.has(item.runId))) {
        // His "what's new?" answered with a result: that is what he asked for.
        session.answered(true);
      }
    }
    // After the replies above went to the voice: what one of them brings on follows it.
    noteWaiting(session.waitingTopics);
    for (const part of takePlays(items, sessionStartedAtRef.current - 1_000)) session.playUpdate(part, false);
    // A half sentence nobody wrote again before the run ended: the next message tells the brain.
    if (cutTailsRef.current.size > 0) {
      const restarted = restartedReplies(items);
      for (const [id, tail] of cutTailsRef.current) {
        if (!restarted.has(id) && thinking) continue;
        cutTailsRef.current.delete(id);
        if (!restarted.has(id)) session.withhold([tail]);
      }
    }
  }, [items, itemsOf, oneThing, thinking]);

  const autoStartedRef = useRef(false);
  const disarmAutoStartRef = useRef<(() => void) | null>(null);
  // On applies from the next time lalala opens (read as it opens); off applies at once.
  const [autoStartAtOpen] = useState(autoStartCall);
  const autoStartLive = useAutoStartCall();
  const autoStartPicked = autoStartAtOpen && autoStartLive;
  const [tapToStart, setTapToStart] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the call once its config (read from the harness) is in; where the browser holds sound back until a gesture, the first tap anywhere does
  useEffect(() => {
    if ((!autoStart && !autoStartPicked) || config === null || autoStartedRef.current) return;
    if (sessionRef.current?.active) return;
    autoStartedRef.current = true;
    // Safari, phones and a Chrome tab that hasn't played sound here start audio only inside a gesture:
    // a fresh AudioContext says so ("suspended"); Firefox turns a permitted one "running" a tick later.
    const probe = new AudioContext();
    // pointerup is the gesture on iOS 13+ too; a scroll cancels the pointer instead of lifting it.
    const events = ["pointerdown", "pointerup", "pointercancel", "keydown"] as const;
    let waiting = true;
    let downAt: { x: number; y: number } | null = null;
    const begin = (how: string) => {
      if (!waiting) return;
      waiting = false;
      for (const type of events) document.removeEventListener(type, onGesture, true);
      void probe.close();
      setTapToStart(false);
      voiceLog("system", "auto-start", { how });
      if (how !== "started" && !sessionRef.current?.active) void toggle();
    };
    // A real tap or Enter/Space starts it; Tab, Escape, modifiers and taps on buttons, links or the
    // settings sheet keep waiting (the gear must still open Settings to turn auto start off).
    function onGesture(event: Event) {
      // START itself was pressed meanwhile: nothing left to wait for.
      if (sessionRef.current?.active || startingRef.current) return begin("started");
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Enter" && event.key !== " ") return;
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      }
      // A right click or a middle click opens menus, and a finger that moved was scrolling.
      if (event instanceof PointerEvent) {
        if (event.type === "pointercancel") return void (downAt = null);
        if (event.button !== 0) return;
        if (event.type === "pointerdown") return void (downAt = { x: event.clientX, y: event.clientY });
        const from = downAt;
        downAt = null;
        if (from === null || Math.hypot(event.clientX - from.x, event.clientY - from.y) > 10) return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("button, a, input, select, textarea, [role='dialog'], [data-lalala-settings]"))
        return;
      begin("tap");
    }
    // Pressing START meanwhile clears the wait at once (toggle calls it).
    disarmAutoStartRef.current = () => begin("started");
    if (probe.state === "running") begin("allowed");
    else {
      setTapToStart(true);
      probe.onstatechange = () => probe.state === "running" && begin("allowed");
      for (const type of events) document.addEventListener(type, onGesture, true);
    }
    return () => {
      // Auto start turned off (or the host left) while it waited: nothing starts; on again re-arms it.
      if (waiting) autoStartedRef.current = false;
      waiting = false;
      disarmAutoStartRef.current = null;
      for (const type of events) document.removeEventListener(type, onGesture, true);
      void probe.close();
      setTapToStart(false);
    };
  }, [autoStart, autoStartPicked, config]);

  // The amber CONNECT TO T3 CODE button was tapped: once the pairing links T3, Connected shows for a
  // moment and the settings close onto the normal START CALL. Closing them first drops that intent.
  const closeOnConnectRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the settings sheet closing, outside React
  useEffect(
    () =>
      onVoiceSettingsClosed(() => {
        closeOnConnectRef.current = false;
      }),
    [],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the bridge reaching T3 (after pairing) closes the settings the amber button opened
  useEffect(() => {
    if (down || !closeOnConnectRef.current) return;
    closeOnConnectRef.current = false;
    // Connected shows in the sheet for a moment, so the pairing visibly worked before it closes.
    const timer = window.setTimeout(closeVoiceSettings, CONNECTED_HOLD_MS);
    const stop = onVoiceSettingsClosed(() => window.clearTimeout(timer));
    return () => {
      window.clearTimeout(timer);
      stop();
    };
  }, [down]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- global mic hotkey and teardown
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      if (event.ctrlKey && event.altKey && !event.metaKey && event.code === "KeyV") {
        event.preventDefault();
        void toggle();
      }
    };
    // Read in the chat, or outdated: the call doesn't say it any more.
    const onGone = (event: Event) => {
      const { ids, why } = (event as CustomEvent<ResultGone>).detail;
      voiceLog("voice", "result.gone", { why, parts: ids });
      sessionRef.current?.dropTopics(ids, why === "outdated" || why === "replaced");
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener(RESULT_GONE_EVENT, onGone);
    const onPlay = (event: Event) => sessionRef.current?.playUpdate((event as CustomEvent<string | null>).detail);
    document.addEventListener(UPDATE_PLAY_EVENT, onPlay);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener(RESULT_GONE_EVENT, onGone);
      document.removeEventListener(UPDATE_PLAY_EVENT, onPlay);
      sessionRef.current?.stop();
      sessionRef.current = null;
    };
  }, []);

  // Sending out of a call starts one (the user, 8 Nov), so the reply is spoken and the talk goes on;
  // a card's `{ call: false }` only queues the words (sendTyped.ts).
  const submitTyped = useEffectEvent(
    async (
      text: string,
      images?: ReadonlyArray<File>,
      files?: ReadonlyArray<VoiceFileRef>,
      options?: SendTypedOptions,
    ) =>
      typedSend(options, {
        inCall: () => sessionRef.current?.active === true,
        startCall: () => toggle(),
        send: () => send(text, images, files),
      }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands extras/ (cards, which may not import the host) the bar's typed send
  useEffect(() => {
    if (harness) return;
    globalThis.__lalalaSendTyped = (text, options) => submitTyped(text, undefined, undefined, options);
    return () => {
      globalThis.__lalalaSendTyped = undefined;
    };
  }, [harness]);

  const heldRecordings = held.filter((words) => words.recording !== null).length;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors call-live state to callGuard outside React so HMR never reloads mid-call
  useEffect(() => {
    setCallLive(live);
    return () => setCallLive(false);
  }, [live]);

  if (config === null) return null;

  // Offline says why everything else fails; then words that weren't sent (a tap sends them), then the rest.
  const problem = linkDown
    ? signedOut
      ? SIGNED_OUT_TEXT
      : OFFLINE_TEXT
    : brainRetrying && phase !== "off"
      ? BRAIN_RETRY_TEXT
      : notSent && heldCount > 0
      ? NOT_SENT_TEXT
      : heldCount > 0 && (heldRecordings > 0 || (heldLong && !compacting))
      ? HELD_TEXT
      // After his unsent words: this one says to close lalala, and he must know of them first.
      : voiceLoadError !== null && live
        ? voiceLoadError
      : error;
  // In a call, a dropped link to T3 shows while it comes back (the harness retries on its own).
  const linkProblem = live ? link : null;
  const paused = micPaused && phase !== "off";
  const message = problem;
  const downloads = live ? loading : null;
  const state: VoiceBarState =
    problem !== null || linkProblem !== null
      ? "error"
      : starting || downloads !== null || paused
        ? "connecting"
        : phase === "transcribing" || (phase === "listening" && !compacting && (thinking || awaitingRun))
          ? quiet
            ? "thinking"
            : "listening"
          : phase;

  const bar: VoiceBarDrive = {
    models: downloads,
    paused,
    tapToStart: tapToStart && phase === "off" && !starting,
    reconnecting: linkProblem !== null,
    disabled: false,
    state,
    message,
    held:
      heldCount === 0
        ? null
        : {
            words: heldCount,
            recordings: heldRecordings,
            latest: held.at(-1)?.text || held.at(-1)?.recording?.info.partial || "",
          },
    label:
      phase === "off"
        ? "Start voice (Ctrl+Option+V)"
        : paused
          ? "Resume the mic"
          : phase === "speaking"
            ? "Stop the reply"
            : "Stop voice (Ctrl+Option+V)",
    onPress: () => {
      // The front door's login ran out: sign in on a new tab (a reload here would lose the words);
      // the probe sees the new cookie and the held words go.
      if (message === SIGNED_OUT_TEXT) {
        window.open(`${window.location.origin}/`, "_blank", "noopener");
        return;
      }
      // The bar says the words weren't sent yet: a tap tries them now, the call goes on.
      if (message === NOT_SENT_TEXT || message === HELD_TEXT) {
        setNotSent(false);
        retryJournal();
        void transcribeHeld();
        void drain();
        // Holding is no failure: the tap still does what it does (stops a reply, starts the call).
        if (message === NOT_SENT_TEXT) return;
      }
      void toggle();
    },
    analysis: () => sessionRef.current?.analysis() ?? null,
    stoppedAt,
    onSubmit: submitTyped,
    upload:
      environmentId === null || harness
        ? undefined
        : (file, onProgress) => uploadVoiceFile(environmentId, file, onProgress),
    live: phase !== "off",
    offline:
      (down || connectPreview) && !live
        ? () => {
            closeOnConnectRef.current = true;
            openVoiceSettings("Connection");
          }
        : null,
    muted,
    compacting: {
      active: compacting,
      startedAt: brainContext?.compactStartedAt ?? compactSentAt,
      estimateMs: compactEstimateMs(brainContext),
    },
    onMute: () => {
      sessionRef.current?.setMuted(!muted);
      setMuted(!muted);
    },
  };
  return {
    bar,
    sendWords: (text, images, files, spoken) => send(text, images, files, spoken),
    toggleCall: () => void toggle(),
    startCall: () => {
      if (!sessionRef.current?.active && !startingRef.current) void toggle();
    },
    endCall: () => hangUp("mic off (end)"),
    stopReply: () => {
      const current = sessionRef.current;
      if (!current?.active) return;
      current.stopSpeaking("tap");
      setStoppedAt(Date.now());
    },
    revive: () => sessionRef.current?.revive(),
    switchMic: () => sessionRef.current?.switchMic(),
    muted,
    compactNow: () => compactIfDue("menu", true),
    retryHeld: () => {
      setNotSent(false);
      retryJournal();
      void transcribeHeld();
      void drain();
    },
    phase,
    starting,
    compacting,
    thinking: replying,
    brainThreadId,
  };
}
