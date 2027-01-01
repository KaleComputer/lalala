import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { BridgeState } from "../../t3/bridge";
import { callStartsWith, useBrainVersion, wantCallOnConnect } from "../adapters/harness/paired";
import { setChatCompact } from "../chatActions";
import { openVoiceSettings, useSettingsOpen } from "../settingsOpen";
import { askForUpdate, subscribeResults, waitingCount } from "../results";
import { StreamerText } from "../streamerMode";
import { type OpenThread, closeThread, isBackToBrain, openThreadNow, sendToOpenThread, useOpenThread } from "../subThread";
import type { VoiceFileRef } from "../VoiceInput";
import type { CallActions, CallRuntimeState } from "./CallRuntime";
import { Chat } from "./Chat";
import {
  dropRestored,
  hasRestoredRecordings,
  hasStoredOutbox,
  hasStoredRecordings,
  holdTypedWords,
  sendRestored,
} from "./chatOutbox";
import type { ChatSendStatus } from "./chatSend";
import { ErrorBoundary } from "./ErrorBoundary";
import { markdownReady } from "./Markdown";
import { Icon, type IconName } from "./Icon";
import { callClock } from "./callFormat";
import { bindIosViewport } from "./iosViewport";
import { Mark } from "./Mark";
import {
  backToBrain,
  followBrainFocus,
  followBrainOpenThread,
  openTab,
  recordCall,
  setCallView,
  setCanvasPanelHost,
  setCanvasTabHost,
  type Tab,
  useCallView,
  useFrameBridge,
  useTab,
} from "./stores";
import "../extras/cutFrame.css";
import "./v3.css";

// Loaded on first use, never with the chat: canvas, agents (tree and factories), call engine +
// screen, and settings.
const CanvasTab = lazy(() => import("./CanvasTab"));
const AgentsTab = lazy(() => import("./AgentsTab"));
const SettingsSheet = lazy(() => import("./SettingsSheet"));
/** The call's code, fetched again on each try: a failed lazy import stays failed (9 Dec, the phone). */
const loadCallRuntime = () => lazy(() => import("./CallRuntime"));

/** Agents waiting on the user (input, an approval or a secret): the Agents tab's only badge. */
const selectNeedsYou = (state: BridgeState) => {
  let count = 0;
  for (const agent of state.agents) if (agent.status === "waiting") count += 1;
  return count;
};
const selectBrainId = (state: BridgeState) => state.shell?.id ?? null;
const selectAgents = (state: BridgeState) => state.agents;
// The open thread's state in its header, as the Agents tab says it (fleets.ts, which Chat never loads).
const AGENT_WORD: Record<string, string> = {
  running: "working",
  starting: "working",
  queued: "queued",
  waiting: "waiting",
  completed: "done",
  failed: "failed",
  error: "failed",
  interrupted: "stopped",
  cancelled: "stopped",
};

const readAutoStart = () => {
  try {
    return localStorage.getItem("lalala:auto-start") === "on";
  } catch {
    return false;
  }
};

const IDLE_CALL: CallRuntimeState = { live: false, connected: false, starting: false, compacting: false, heldMessage: null };
const CONNECT_GIVE_UP_MS = 25_000;
// Restored recordings still sound (speech out of reach) are tried again this often.
const RESTORED_RETRY_MS = 30_000;
const IDLE_SEND: ChatSendStatus = { heldMessage: null, compacting: false };

/**
 * lalala v3: one chat first. Chat is where the app opens and the only thing it loads; Canvas,
 * Agents, Settings and the call (engine + screen + strip) load only when first used.
 */
export function V3App() {
  const tab = useTab();
  const settingsAt = useSettingsOpen();

  const [callLoaded, setCallLoaded] = useState(() => readAutoStart() || hasStoredRecordings());
  const [callTry, setCallTry] = useState(0);
  // The call's code failed to load and waits for its next try: the chat's sender has the outbox.
  const [callDown, setCallDown] = useState(false);
  // Each try of the call is a new import (a failed one stays failed).
  const CallRuntime = useMemo(loadCallRuntime, [callTry]);
  const [startOnReady, setStartOnReady] = useState(false);
  // From the tap until the engine says the call is starting: the call view and the top pill show "connecting" at once.
  const [pending, setPending] = useState(false);
  const [callState, setCallState] = useState<CallRuntimeState>(IDLE_CALL);
  const callActionsRef = useRef<CallActions | null>(null);
  const callLiveRef = useRef(false);
  callLiveRef.current = callState.live;

  const [sendStatus, setSendStatus] = useState<ChatSendStatus>(IDLE_SEND);
  const sendSubscribedRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const version = useBrainVersion();
  const needsYou = useFrameBridge(selectNeedsYou);
  const brainThreadId = useFrameBridge(selectBrainId);
  // A thread open in the chat instead of the brain (src/voice/subThread.ts).
  const openThread = useOpenThread();
  const connecting = pending && !callState.live;
  const live = callState.live || connecting;
  const callStartedAt = useCallStart(live, callState.connected);
  const callView = useCallView();
  // The call screen is up: the engine's (CallRuntime shows it while the engine is live and the view is full), or
  // the connecting one meanwhile (Tim, 15 Dec: the call view at once, the time only once the call runs).
  const inCall = live && callView === "full";

  const updateCallState = useCallback((next: CallRuntimeState) => {
    setCallState((prev) =>
      prev.live === next.live &&
      prev.connected === next.connected &&
      prev.starting === next.starting &&
      prev.compacting === next.compacting &&
      prev.heldMessage === next.heldMessage
        ? prev
        : next,
    );
  }, []);

  // The engine took over (its own connecting look) or the tap never got a call (code or config never came, 25 s).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ends the tap's connecting look when the engine reports, or gives up on a call that never started
  useEffect(() => {
    if (!pending) return;
    if (callState.live) {
      setPending(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setPending(false);
      setStartOnReady(false);
    }, CONNECT_GIVE_UP_MS);
    return () => window.clearTimeout(timer);
  }, [pending, callState.live]);

  const ensureSendDriver = useCallback(async () => {
    const mod = await import("./chatSend");
    if (!sendSubscribedRef.current) {
      sendSubscribedRef.current = true;
      setSendStatus(mod.getChatSendStatus());
      mod.subscribeChatSendStatus(() => setSendStatus(mod.getChatSendStatus()));
    }
    return mod;
  }, []);

  // The boot screen goes as soon as the chat is there, and `data-v3-page` styles html/body without `:has()`.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- marks html (outside React), tracks iOS visualViewport, and ends index.html's boot screen once the chat mounts
  useEffect(() => {
    document.documentElement.toggleAttribute("data-v3-page", true);
    // Replies are drawn as markdown under the boot screen, never redrawn in view (at most 1.5 s).
    void Promise.race([markdownReady, new Promise((done) => window.setTimeout(done, 1_500))]).then(endBootScreen);
    const unbindViewport = rootRef.current ? bindIosViewport(rootRef.current) : undefined;
    return () => {
      unbindViewport?.();
      document.documentElement.toggleAttribute("data-v3-page", false);
    };
  }, []);

  // The brain's `[focus: <card>]` opens the Canvas tab on it, whatever tab is open (Tim, 9 Dec).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches the bridge's rows (outside React) for new focus tags and opens the Canvas tab
  useEffect(() => followBrainFocus(), []);
  // The brain's `[open thread: <id>]` opens that thread in the chat, in a call or not (Tim, 16 Dec).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches the bridge's rows (outside React) for new open-thread tags
  useEffect(() => followBrainOpenThread(), []);

  // Words a reload left in the outbox never go on their own (17 Dec: a restored iPhone tab sent three
  // messages from the day before): the chat shows them with Send and Drop (heldSession). The sender
  // still loads, so it logs what was restored and has the outbox once a tap sends them.
  useEffect(() => {
    if (hasStoredOutbox()) void ensureSendDriver().then((mod) => mod.drainTypedOutbox());
  }, [ensureSendDriver]);

  // Restored recordings show as their words, not "A recording" (17 Dec: two held during the NetBird outage):
  // transcribed on this device once the page loads, and again when it comes back to the front, goes online,
  // or every RESTORED_RETRY_MS while one waits. Nothing sends: they still wait for Send or Drop.
  const callLoadedRef = useRef(callLoaded);
  callLoadedRef.current = callLoaded;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- transcribes recordings a reload left in the outbox (localStorage, outside React) when speech can be reached
  useEffect(() => {
    const show = () => {
      if (!hasRestoredRecordings()) return;
      void import("../restoredRecordings")
        .then((mod) => mod.showRestoredRecordings(() => callLoadedRef.current))
        .catch(() => {});
    };
    show();
    const timer = window.setInterval(show, RESTORED_RETRY_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") show();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", show);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", show);
    };
  }, []);

  // The call failed to load: the chat sends the typed words meanwhile, and the boundary tries again.
  const onCallCrash = useCallback(() => {
    setCallDown(true);
    callActionsRef.current = null;
    setPending(false);
    setStartOnReady(false);
    setCallState(IDLE_CALL);
    void ensureSendDriver().then((mod) => {
      mod.setCallRuntimeOwnsOutbox(false);
      return mod.drainTypedOutbox();
    });
  }, [ensureSendDriver]);
  const retryCall = useCallback(() => {
    setCallDown(false);
    setCallTry((n) => n + 1);
  }, []);

  const startOrOpenCall = useCallback(() => {
    // Not paired with T3 Code yet: Connection first; the call starts once it is set up.
    if (globalThis.__lalalaAdapters?.harness?.paired?.() === false) {
      wantCallOnConnect(true);
      openVoiceSettings("Connection");
      return;
    }
    setCallView("full");
    if (callActionsRef.current !== null) {
      if (!callLiveRef.current) {
        setPending(true);
        callActionsRef.current.startCall();
      }
      return;
    }
    setCallLoaded(true);
    setStartOnReady(true);
    setPending(true);
  }, []);

  // The call button led to pairing: the call starts as soon as the brain is followed.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the call the pairing (outside React) was asked for
  useEffect(() => {
    if (callStartsWith(version)) startOrOpenCall();
  }, [version, startOrOpenCall]);

  // Global mic hotkey (Ctrl+Option+V) loads the call engine on first press.
  useEffect(() => {
    if (callLoaded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      if (event.ctrlKey && event.altKey && !event.metaKey && event.code === "KeyV") {
        event.preventDefault();
        setCallView("full");
        setCallLoaded(true);
        setStartOnReady(true);
        setPending(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [callLoaded]);

  const sendWords = useCallback(
    (text: string, images: ReadonlyArray<File> = [], files: ReadonlyArray<VoiceFileRef> = [], spoken = false) => {
      // A thread open instead of the brain, no call: typed words go straight to it ("back to brain" closes it).
      if (openThreadNow() !== null && callActionsRef.current === null) {
        if (isBackToBrain(text)) {
          closeThread("typed");
          return true;
        }
        if (text.trim() === "") return false;
        void sendToOpenThread(text).catch((error: Error) => window.alert(`Not sent: ${error.message}`));
        return true;
      }
      if (callActionsRef.current !== null) {
        return callActionsRef.current.sendWords(text, images, files, spoken);
      }
      holdTypedWords(text, images, files, spoken);
      void ensureSendDriver().then((mod) => mod.drainTypedOutbox());
      return true;
    },
    [ensureSendDriver],
  );

  const compactNow = useCallback(async () => {
    if (callActionsRef.current !== null) return callActionsRef.current.compactNow();
    const mod = await ensureSendDriver();
    return mod.compactChatNow("menu", true);
  }, [ensureSendDriver]);
  // Settings (Voice brain) compacts the chat through this.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands Settings the chat's compact action while v3 is mounted
  useEffect(() => setChatCompact(compactNow), [compactNow]);

  const retryHeld = useCallback(() => {
    if (callActionsRef.current !== null) {
      callActionsRef.current.retryHeld();
      return;
    }
    void ensureSendDriver().then((mod) => mod.retryChatHeld());
  }, [ensureSendDriver]);

  // Restored words: a tap on Send makes them this page's own and they go now; a recording needs the
  // call's speech-to-text first, so the call's code loads (without starting a call) and transcribes it.
  const sendRestoredWords = useCallback(
    (id: string) => {
      void sendRestored(id).then((words) => {
        if (words === null) return;
        if (callActionsRef.current !== null) {
          callActionsRef.current.retryHeld();
          return;
        }
        if (words.recording && !callDown) {
          setCallLoaded(true);
          return;
        }
        void ensureSendDriver().then((mod) => mod.drainTypedOutbox());
      });
    },
    [callDown, ensureSendDriver],
  );
  const dropRestoredWords = useCallback((id: string) => void dropRestored(id), []);

  const onCallStarted = useCallback(() => setStartOnReady(false), []);
  const compacting = callLoaded ? callState.compacting : sendStatus.compacting;
  const heldMessage = callLoaded && !callDown ? callState.heldMessage : sendStatus.heldMessage;

  return (
    <div ref={rootRef} className="v3" data-v3="" data-tab={tab}>
      <TopBar live={live} inCall={inCall} startedAt={callStartedAt} onCall={startOrOpenCall} tab={tab} thread={openThread} />
      <main className="v3-main">
        {tab === "chat" ? (
          <Chat
            key={openThread?.id ?? "brain"}
            brainThreadId={brainThreadId}
            thread={openThread}
            compacting={compacting}
            heldMessage={heldMessage}
            onSendWords={sendWords}
            onRetryHeld={retryHeld}
            onSendRestored={sendRestoredWords}
            onDropRestored={dropRestoredWords}
          />
        ) : null}
        {tab === "canvas" ? (
          <ErrorBoundary what="The canvas">
            <Suspense fallback={<Loading what="canvas" />}>
              <CanvasTab />
            </Suspense>
          </ErrorBoundary>
        ) : null}
        {tab === "agents" ? (
          <ErrorBoundary what="Agents">
            <Suspense fallback={<Loading what="agents" />}>
              <AgentsTab onSend={sendWords} />
            </Suspense>
          </ErrorBoundary>
        ) : null}
      </main>
      {connecting && callView === "full" ? <CallConnecting /> : null}
      {callLoaded ? (
        <ErrorBoundary what="The call" onError={onCallCrash} onRetry={retryCall}>
        <Suspense fallback={null}>
          <CallRuntime
            startOnReady={startOnReady}
            onStarted={onCallStarted}
            actionsRef={callActionsRef}
            onState={updateCallState}
          />
        </Suspense>
        </ErrorBoundary>
      ) : null}
      {/* Three icon-only tabs under the composer, on a phone and a desktop alike. */}
      <BottomNav tab={tab} needsYou={needsYou} />
      {settingsAt !== null ? (
        <ErrorBoundary what="Settings">
          <Suspense fallback={null}>
            <SettingsSheet />
          </Suspense>
        </ErrorBoundary>
      ) : null}
    </div>
  );
}

function endBootScreen() {
  const boot = document.getElementById("lala-boot");
  if (!boot) return;
  // At once, not after the canvas's fade: the chat is ready now.
  boot.classList.add("is-done");
  boot.style.transition = "none";
  boot.style.opacity = "0";
  window.setTimeout(() => {
    boot.remove();
    window.dispatchEvent(new Event("lalala:canvas-shown"));
  }, 0);
  try {
    sessionStorage.removeItem("lalala:boot-tries");
  } catch {}
}

function Loading({ what }: { readonly what: string }) {
  return (
    <div className="v3-loading" data-v3-loading="">
      <span>Loading {what}</span>
    </div>
  );
}

// ── top bar ──

/**
 * When the call really started (null until then): the time begins once the mic is granted and the call
 * runs (`connected`), never at the tap, and never starts over while the call lasts. Records the call when it
 * ends, and opens it full screen whenever one starts (CALL, Ctrl+Option+V or anything else).
 */
function useCallStart(live: boolean, connected: boolean): number | null {
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const startedRef = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new call (connecting or live) opens full screen
  useEffect(() => {
    if (live) setCallView("full");
  }, [live]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- times the call from the moment it really runs
  useEffect(() => {
    if (!connected || startedRef.current !== null) return;
    startedRef.current = Date.now();
    setStartedAt(startedRef.current);
  }, [connected]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the call when it ends (a start that never connected leaves no record)
  useEffect(() => {
    if (live) return;
    const at = startedRef.current;
    if (at === null) return;
    startedRef.current = null;
    setStartedAt(null);
    recordCall(at, Date.now());
  }, [live]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a call the page leaves is recorded too
  useEffect(
    () => () => {
      if (startedRef.current !== null) recordCall(startedRef.current, Date.now());
    },
    [],
  );
  return startedAt;
}

/** The running call's time in the top bar's pill, ticking once a second in its own leaf. */
const CallTime = memo(function CallTime({ startedAt }: { readonly startedAt: number | null }) {
  const [now, setNow] = useState(Date.now);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the call's time ticks once a second (a browser timer)
  useEffect(() => {
    if (startedAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  // Until the call runs, the pill holds the loading animation in the time's place, never the call screen's
  // centre (Tim, 17 Dec: "the loading state in the top right, in this blue button ... not in the center").
  if (startedAt === null) {
    return (
      <time className="v3-call-time" data-v3-call-time="" data-connecting="" aria-label="Connecting">
        <span className="v3-call-loading" data-v3-call-loading="" aria-hidden="true">
          {Array.from({ length: 5 }, (_, index) => (
            <i key={index} style={{ animationDelay: `${index * 0.12}s` }} />
          ))}
        </span>
      </time>
    );
  }
  return (
    <time className="v3-call-time" data-v3-call-time="">
      {callClock(now - startedAt)}
    </time>
  );
});

/**
 * The call view from the tap until the call's code and the engine are there: the call's screen, empty, no time
 * (Tim, 15 Dec). Its loading animation is in the top bar's pill; the centre is only ever the engine's own room
 * (Tim, 17 Dec: "in the center, we already have the awesome animations that I designed").
 */
function CallConnecting() {
  return (
    <section
      className="v3-incall-pre"
      role="dialog"
      aria-modal="true"
      aria-label="Call"
      data-v3-incall-pre=""
      data-state="CONNECTING"
    >
      <div className="v3-incall-pre-top" aria-hidden="true" />
      <span className="v3-incall-pre-sr" role="status">
        CONNECTING
      </span>
    </section>
  );
}

const TopBar = memo(function TopBar({
  live,
  inCall,
  startedAt,
  onCall,
  tab,
  thread,
}: {
  readonly live: boolean;
  readonly inCall: boolean;
  readonly startedAt: number | null;
  readonly onCall: () => void;
  readonly tab: Tab;
  readonly thread: OpenThread | null;
}) {
  // One bar for the chat and the call (it stays over the call screen), so nothing in it moves
  // between them: lalala's mark on the left; the Canvases button (on Canvas), Settings and the call
  // on the right (Tim, 8 Dec: one Settings, top right, left of the call). In a call that button is a calm pill with the call's time (Tim, 8 Dec: no
  // end button, no animation): back to the call from the chat, and down to the chat from the call,
  // the same size in both.
  const label = inCall ? "Minimize the call" : live ? "Back to the call" : "Start a call (Ctrl+Option+V)";
  return (
    <header
      className="v3-top"
      data-v3-top=""
      data-tab={tab}
      data-incall={inCall ? "" : undefined}
      data-in-thread={thread !== null ? "" : undefined}
    >
      <div className="v3-top-l">
        {thread === null ? (
          <div className="v3-brand" data-v3-brand="" role="img" aria-label="lalala">
            <Mark size={24} />
          </div>
        ) : (
          // In another thread than the brain: which one, and the way back (Tim, 16 Dec). Also over the
          // call screen and the other tabs, since the call's words go to it.
          <div className="v3-subthread" data-v3-subthread={thread.id} data-cut="">
            <button
              type="button"
              className="v3-subthread-back"
              data-v3-subthread-back=""
              aria-label="Back to lalala"
              title="Back to lalala (or say “back to brain”)"
              onClick={backToBrain}
            >
              <Icon name="arrow-left" />
              <Mark size={18} />
            </button>
            <ThreadTitle thread={thread} />
          </div>
        )}
      </div>
      <div className="v3-top-r">
        {/* The Canvas tab's Canvases button (CanvasSwitcher's, with the canvas's code) goes here. */}
        <span className="v3-cvhost" data-cut="" ref={setCanvasTabHost} data-v3-canvas-tab-host="" />
        <Updates />
        {/* Settings, the app's only one, just left of the call (Tim, 8 Dec). */}
        <button
          type="button"
          className="v3-act"
          data-cut=""
          data-v3-settings=""
          aria-label="Settings"
          title="Settings"
          onClick={() => openVoiceSettings("")}
        >
          <Icon name="settings" />
        </button>
        <button
          type="button"
          className="v3-call"
          data-cut=""
          data-v3-call=""
          data-live={live ? "" : undefined}
          data-incall={inCall ? "" : undefined}
          aria-label={label}
          title={label}
          onClick={inCall ? () => setCallView("strip") : onCall}
        >
          <Icon name={inCall ? "minimize-2" : "phone"} />
          {live ? <CallTime startedAt={startedAt} /> : null}
        </button>
      </div>
      {/* Its list of canvases drops down from the bar's right edge. */}
      <div className="v3-cvpanel-host" ref={setCanvasPanelHost} data-v3-canvas-panel-host="" />
    </header>
  );
});

/**
 * How many updates from outside wait in the call, over the call and the chat alike: they never play by
 * themselves (Tim, 1 Jan), a tap plays the next one.
 */
function Updates() {
  const count = useSyncExternalStore(subscribeResults, waitingCount, () => 0);
  if (count === 0) return null;
  const label = `${count} ${count === 1 ? "update" : "updates"}`;
  return (
    <button
      type="button"
      className="v3-updates"
      data-cut=""
      data-v3-updates={count}
      aria-label={`${label} waiting. Play the next one.`}
      title="Play the next one (or say “updates”)"
      onClick={() => askForUpdate()}
    >
      {label}
    </button>
  );
}

/** The open thread's title and, when the brain's agents list has it, its state and step. */
function ThreadTitle({ thread }: { readonly thread: OpenThread }) {
  const agents = useFrameBridge(selectAgents);
  const run = agents.find((agent) => agent.id === thread.id) ?? null;
  const state = run === null ? null : (AGENT_WORD[run.status] ?? run.status);
  return (
    <p className="v3-subthread-title" data-v3-subthread-title="" aria-label={`Talking with ${thread.title ?? "a thread"}`}>
      <small data-v3-subthread-status="">
        {state === null ? "Talking with" : `${state}${run?.step ? ` · ${run.step}` : ""}`}
      </small>
      <StreamerText text={thread.title ?? run?.title ?? "a thread"} />
    </p>
  );
}

// ── bottom tabs ──

const TABS: ReadonlyArray<{ readonly id: Tab; readonly icon: IconName; readonly label: string }> = [
  { id: "chat", icon: "message-square", label: "Chat" },
  { id: "canvas", icon: "layout-dashboard", label: "Canvas" },
  { id: "agents", icon: "network", label: "Agents" },
];

const BottomNav = memo(function BottomNav({ tab, needsYou }: { readonly tab: Tab; readonly needsYou: number }) {
  return (
    <nav className="v3-nav" data-v3-nav="" aria-label="lalala">
      {TABS.map((item) => (
        <button
          key={item.id}
          type="button"
          data-v3-tab={item.id}
          data-on={tab === item.id ? "" : undefined}
          aria-current={tab === item.id ? "page" : undefined}
          data-cut=""
          aria-label={item.label}
          title={item.label}
          onClick={() => openTab(item.id)}
        >
          <Icon name={item.icon} />
          {item.id === "agents" && needsYou > 0 ? (
            <b className="v3-badge" data-v3-badge="">
              {needsYou}
            </b>
          ) : null}
        </button>
      ))}
    </nav>
  );
});
