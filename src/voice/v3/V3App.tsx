import { lazy, memo, type ReactNode, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { BridgeState } from "../../t3/bridge";
import { openVoiceSettings, useSettingsOpen } from "../settingsOpen";
import type { VoiceFileRef } from "../VoiceInput";
import type { CallActions, CallRuntimeState } from "./CallRuntime";
import { Chat } from "./Chat";
import { hasStoredOutbox, hasStoredRecordings, holdTypedWords } from "./chatOutbox";
import type { ChatSendStatus } from "./chatSend";
import { ErrorBoundary } from "./ErrorBoundary";
import { Icon, type IconName } from "./Icon";
import { bindIosViewport } from "./iosViewport";
import { Mark } from "./Mark";
import { openTab, recordCall, setCallView, setCanvasRowHost, type Tab, useFrameBridge, useTab } from "./stores";
import "../extras/cutFrame.css";
import "./v3.css";

// Loaded on first use, never with the chat: canvas, agents (tree and factories), call engine +
// screen, and settings.
const CanvasTab = lazy(() => import("./CanvasTab"));
const AgentsTab = lazy(() => import("./AgentsTab"));
const SettingsSheet = lazy(() => import("./SettingsSheet"));
const CallRuntime = lazy(() => import("./CallRuntime"));

// Large screens: the Chat / Canvas / Agents switcher sits centered in the top bar, not at the bottom.
const WIDE = "(min-width: 900px)";
const subscribeWide = (listener: () => void) => {
  const query = matchMedia(WIDE);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};
const isWide = () => matchMedia(WIDE).matches;

/** Agents waiting on the user (input, an approval or a secret): the Agents tab's only badge. */
const selectNeedsYou = (state: BridgeState) => {
  let count = 0;
  for (const agent of state.agents) if (agent.status === "waiting") count += 1;
  return count;
};
const selectConnected = (state: BridgeState) => state.connected;
const selectBrainId = (state: BridgeState) => state.shell?.id ?? null;

const readAutoStart = () => {
  try {
    return localStorage.getItem("lalala:auto-start") === "on";
  } catch {
    return false;
  }
};

const IDLE_CALL: CallRuntimeState = { live: false, starting: false, compacting: false, heldMessage: null };
const IDLE_SEND: ChatSendStatus = { heldMessage: null, compacting: false };

/**
 * lalala v3: one chat first. Chat is where the app opens and the only thing it loads; Canvas,
 * Agents, Settings and the call (engine + screen + strip) load only when first used.
 */
export function V3App() {
  const tab = useTab();
  const settingsAt = useSettingsOpen();

  const [callLoaded, setCallLoaded] = useState(() => readAutoStart() || hasStoredRecordings());
  const [startOnReady, setStartOnReady] = useState(false);
  const [callState, setCallState] = useState<CallRuntimeState>(IDLE_CALL);
  const callActionsRef = useRef<CallActions | null>(null);
  const callLiveRef = useRef(false);
  callLiveRef.current = callState.live;

  const [sendStatus, setSendStatus] = useState<ChatSendStatus>(IDLE_SEND);
  const sendSubscribedRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const needsYou = useFrameBridge(selectNeedsYou);
  const brainThreadId = useFrameBridge(selectBrainId);
  const model = useBrainModel();
  const live = callState.live || startOnReady;
  const starting = callState.starting || startOnReady;
  const callStartedAt = useCallStart(live);

  const updateCallState = useCallback((next: CallRuntimeState) => {
    setCallState((prev) =>
      prev.live === next.live &&
      prev.starting === next.starting &&
      prev.compacting === next.compacting &&
      prev.heldMessage === next.heldMessage
        ? prev
        : next,
    );
  }, []);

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
    endBootScreen();
    const unbindViewport = rootRef.current ? bindIosViewport(rootRef.current) : undefined;
    return () => {
      unbindViewport?.();
      document.documentElement.toggleAttribute("data-v3-page", false);
    };
  }, []);

  // If a reload left typed words in the outbox (without recordings), wake the lazy sender to drain them.
  useEffect(() => {
    if (!callLoaded && hasStoredOutbox()) {
      void ensureSendDriver().then((mod) => mod.drainTypedOutbox());
    }
  }, [callLoaded, ensureSendDriver]);

  const startOrOpenCall = useCallback(() => {
    setCallView("full");
    if (callActionsRef.current !== null) {
      if (!callLiveRef.current) callActionsRef.current.startCall();
      return;
    }
    setCallLoaded(true);
    setStartOnReady(true);
  }, []);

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
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [callLoaded]);

  const sendWords = useCallback(
    (text: string, images: ReadonlyArray<File> = [], files: ReadonlyArray<VoiceFileRef> = []) => {
      if (callActionsRef.current !== null) {
        return callActionsRef.current.sendWords(text, images, files);
      }
      holdTypedWords(text, images, files);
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

  const retryHeld = useCallback(() => {
    if (callActionsRef.current !== null) {
      callActionsRef.current.retryHeld();
      return;
    }
    void ensureSendDriver().then((mod) => mod.retryChatHeld());
  }, [ensureSendDriver]);

  const onCallStarted = useCallback(() => setStartOnReady(false), []);
  const compacting = callLoaded ? callState.compacting : sendStatus.compacting;
  const heldMessage = callLoaded ? callState.heldMessage : sendStatus.heldMessage;

  const wide = useSyncExternalStore(subscribeWide, isWide, () => false);
  const nav = <BottomNav tab={tab} needsYou={needsYou} />;

  return (
    <div ref={rootRef} className="v3" data-v3="" data-tab={tab}>
      <TopBar
        live={live}
        starting={starting}
        onCall={startOrOpenCall}
        onCompact={compactNow}
        tab={tab}
        nav={wide ? nav : null}
      />
      <main className="v3-main">
        {tab === "chat" ? (
          <Chat
            brainThreadId={brainThreadId}
            compacting={compacting}
            heldMessage={heldMessage}
            onSendWords={sendWords}
            onRetryHeld={retryHeld}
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
      {callLoaded ? (
        <ErrorBoundary what="The call">
        <Suspense fallback={null}>
          <CallRuntime
            startOnReady={startOnReady}
            onStarted={onCallStarted}
            actionsRef={callActionsRef}
            onState={updateCallState}
            startedAt={callStartedAt}
            model={model}
          />
        </Suspense>
        </ErrorBoundary>
      ) : null}
      {wide ? null : nav}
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

type Brain = {
  readonly modelSelection: { readonly instanceId: string; readonly model: string } | null;
  readonly providers: ReadonlyArray<{
    readonly instanceId: string;
    readonly models: ReadonlyArray<{ readonly slug: string; readonly name: string }>;
  }>;
};

/** The brain thread's model, by its name in T3 Code ("Opus 5.5"); null until known. */
function useBrainModel(): string | null {
  const connected = useFrameBridge(selectConnected);
  const [model, setModel] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the brain's model from the dev server whenever the link to T3 comes up
  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    fetch("/__lalala/t3/brain", { cache: "no-store", signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<Brain>) : null))
      .then((brain) => {
        const selection = brain?.modelSelection;
        if (!selection) return;
        const name = brain.providers
          .find((provider) => provider.instanceId === selection.instanceId)
          ?.models.find((model) => model.slug === selection.model)?.name;
        setModel((name ?? selection.model).replace(/^Claude\s+/i, ""));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [connected]);
  return model;
}

/**
 * When the live call started (null out of one): records the call when it ends, and opens it full
 * screen whenever one starts (CALL, Ctrl+Option+V or anything else).
 */
function useCallStart(live: boolean): number | null {
  const [startedAt, setStartedAt] = useState<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- times the call and records it when it ends; a new call opens full screen
  useEffect(() => {
    if (!live) return;
    const at = Date.now();
    setStartedAt(at);
    setCallView("full");
    return () => {
      recordCall(at, Date.now());
      setStartedAt(null);
    };
  }, [live]);
  return startedAt;
}

const TopBar = memo(function TopBar({
  live,
  starting,
  onCall,
  onCompact,
  tab,
  nav,
}: {
  readonly live: boolean;
  readonly starting: boolean;
  readonly onCall: () => void;
  readonly onCompact: () => Promise<boolean>;
  readonly tab: Tab;
  /** Large screens: the Chat / Canvas / Agents switcher, centered in the bar. */
  readonly nav: ReactNode;
}) {
  const [confirmReset, setConfirmReset] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const resetBtnRef = useRef<HTMLButtonElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reset confirmation disarms after 4 s, Escape, or outside tap
  useEffect(() => {
    if (!confirmReset) return;
    const timer = window.setTimeout(() => setConfirmReset(false), 4_000);
    const onDown = (event: PointerEvent) => {
      if (resetBtnRef.current && !resetBtnRef.current.contains(event.target as Node)) setConfirmReset(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setConfirmReset(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [confirmReset]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clear brief top-bar error notices after 3 s
  useEffect(() => {
    if (problem === null) return;
    const timer = window.setTimeout(() => setProblem(null), 3_000);
    return () => window.clearTimeout(timer);
  }, [problem]);

  const runCompact = async () => {
    setConfirmReset(false);
    setProblem(null);
    openTab("chat");
    if (!(await onCompact())) setProblem("Nothing to compact yet");
  };

  const runReset = async () => {
    setProblem(null);
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    const response = await fetch("/__lalala/t3/reset", { method: "POST" }).catch(() => null);
    setConfirmReset(false);
    if (response?.ok) {
      openTab("chat");
    } else {
      const body = (await response?.json().catch(() => ({}))) as { error?: string } | undefined;
      setProblem(body?.error ?? "Couldn't reach lalala");
    }
  };

  return (
    <>
      <header className="v3-top" data-v3-top="" data-tab={tab}>
        {tab === "canvas" ? (
          // The Canvas tab's row of canvases (CanvasRow, with the canvas's code) goes here.
          <div className="v3-top-l" ref={setCanvasRowHost} data-v3-canvas-row-host="" />
        ) : (
          <div className="v3-brand" aria-label="lalala">
            <Mark size={24} />
          </div>
        )}
        {nav}
        <div className="v3-top-r">
          {tab === "chat" ? (
            <>
              <button
                type="button"
                className="v3-act"
                data-cut=""
                data-v3-compact=""
                title="Compact chat (keeps a summary)"
                onClick={() => void runCompact()}
              >
                <Icon name="fold-vertical" />
                <span>Compact</span>
              </button>
              <button
                ref={resetBtnRef}
                type="button"
                className="v3-act"
                data-cut=""
                data-v3-reset=""
                data-hot={confirmReset ? "" : undefined}
                title={confirmReset ? "Tap again to start clean (old chat stays in T3)" : "Reset chat"}
                onClick={() => void runReset()}
              >
                <Icon name="rotate-ccw" />
                <span>{confirmReset ? "Confirm" : "Reset"}</span>
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="v3-act"
            data-cut=""
            data-v3-settings=""
            onClick={() => openVoiceSettings("")}
          >
            <Icon name="settings" />
            <span>Settings</span>
          </button>
          <button
            type="button"
            className="v3-call"
            data-cut=""
            data-v3-call=""
            data-live={live ? "" : undefined}
            data-starting={live && starting ? "" : undefined}
            aria-label={live ? "Back to the call" : "Start a call (Ctrl+Option+V)"}
            title={live ? "Back to the call" : "Start a call (Ctrl+Option+V)"}
            onClick={onCall}
          >
            {live ? (
              <>
                <span className="v3-live-wave" data-v3-live-wave="" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                <span>In call</span>
              </>
            ) : (
              <>
                <Icon name="phone" />
                <span>Call</span>
              </>
            )}
          </button>
        </div>
      </header>
      {problem !== null ? (
        <div className="v3-top-note" role="status" data-v3-top-note="">
          {problem}
        </div>
      ) : null}
    </>
  );
});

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
          onClick={() => openTab(item.id)}
        >
          <Icon name={item.icon} />
          {/* The one exception to icon-only buttons (Tim): the tabs keep their names. */}
          <span>{item.label}</span>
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
