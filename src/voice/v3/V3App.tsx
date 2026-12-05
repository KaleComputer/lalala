import { lazy, Suspense, useEffect, useRef, useState } from "react";

import type { BridgeState } from "../../t3/bridge";
import { formatElapsed, isActiveAgent } from "../agents/model";
import { openVoiceSettings, useSettingsOpen } from "../settingsOpen";
import { StreamerText } from "../streamerMode";
import { useVoiceEngine, type VoiceEngine } from "../voiceEngine";
import { Chat } from "./Chat";
import { Icon, type IconName } from "./Icon";
import { Mark } from "./Mark";
import {
  openTab,
  recordCall,
  setCallView,
  type Tab,
  useCallView,
  useFrameBridge,
  useShownAgent,
  useTab,
} from "./stores";
import "../extras/cutFrame.css";
import "./v3.css";

// Loaded on first use, never with the chat: the canvas and its cards, and the settings sheet.
const CanvasTab = lazy(() => import("./CanvasTab"));
const SettingsSheet = lazy(() => import("./SettingsSheet"));
// The call's screen and strip come with its speech code, on the first call.
const loadCall = () => import("./call/Call");
const CallScreen = lazy(() => loadCall().then((module) => ({ default: module.CallScreen })));
const CallStrip = lazy(() => loadCall().then((module) => ({ default: module.CallStrip })));

const selectAgents = (state: BridgeState) => state.agents;
const selectConnected = (state: BridgeState) => state.connected;

/**
 * lalala v3: one chat first. Chat is where the app opens and the only thing it loads; Canvas and
 * Agents are the other two tabs, the call starts from CALL (top right, or Ctrl+Option+V).
 */
export function V3App() {
  const engine = useVoiceEngine({ prewarmOnShow: false });
  const tab = useTab();
  const settingsAt = useSettingsOpen();
  const [settingsUsed, setSettingsUsed] = useState(false);
  if (settingsAt !== null && !settingsUsed) setSettingsUsed(true);
  const agents = useFrameBridge(selectAgents);
  const working = agents.filter(isActiveAgent).length;
  const model = useBrainModel();
  const live = engine !== null && (engine.phase !== "off" || engine.starting);
  const callStartedAt = useCallStart(live);
  const view = useCallView();

  // The boot screen goes as soon as the chat is there: nothing else is waited for.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ends index.html's boot screen (outside React) once the chat has mounted
  useEffect(() => {
    endBootScreen();
  }, []);

  return (
    <div className="v3" data-v3="" data-tab={tab}>
      <TopBar engine={engine} working={working} model={model} callStartedAt={callStartedAt} />
      <main className="v3-main">
        {tab === "chat" ? <Chat engine={engine} /> : null}
        {tab === "canvas" ? (
          <Suspense fallback={<Loading what="canvas" />}>
            <CanvasTab />
          </Suspense>
        ) : null}
        {tab === "agents" ? <AgentsPanel /> : null}
      </main>
      {live && engine !== null ? (
        <Suspense fallback={null}>
          {view === "full" ? (
            <CallScreen engine={engine} startedAt={callStartedAt} model={model} />
          ) : (
            <CallStrip engine={engine} startedAt={callStartedAt} />
          )}
        </Suspense>
      ) : null}
      <BottomNav tab={tab} working={working} />
      {settingsUsed ? (
        <Suspense fallback={null}>
          <SettingsSheet />
        </Suspense>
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

const pad = (value: number) => String(value).padStart(2, "0");
const callClock = (ms: number) => `${pad(Math.floor(ms / 60_000))}:${pad(Math.floor(ms / 1000) % 60)}`;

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

function TopBar({
  engine,
  working,
  model,
  callStartedAt,
}: {
  readonly engine: VoiceEngine | null;
  readonly working: number;
  readonly model: string | null;
  readonly callStartedAt: number | null;
}) {
  const [menu, setMenu] = useState(false);
  const live = engine !== null && (engine.phase !== "off" || engine.starting);
  const [now, setNow] = useState(Date.now);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the CALL button's call time ticks once a second (a browser timer)
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [live]);
  const subtitle = [model, working > 0 ? `${working} ${working === 1 ? "agent" : "agents"} working` : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <header className="v3-top" data-v3-top="">
      <div className="v3-brand">
        <Mark />
        <div>
          <b>LALALA</b>
          <small data-v3-subtitle="">{subtitle || "one chat"}</small>
        </div>
      </div>
      <div className="v3-top-r">
        <button
          type="button"
          className="v3-chip"
          data-cut=""
          data-v3-model=""
          onClick={() => openVoiceSettings("Voice brain")}
          title="Models and connections"
        >
          <Icon name="cpu" />
          <span>{model ?? "Model"}</span>
          <Icon name="chevron-down" />
        </button>
        <div className="v3-menu-wrap">
          <button
            type="button"
            className="v3-ib"
            data-cut=""
            data-v3-menu-button=""
            aria-label="More"
            aria-expanded={menu}
            onClick={() => setMenu((open) => !open)}
          >
            <Icon name="ellipsis" />
          </button>
          {menu ? <Menu engine={engine} onClose={() => setMenu(false)} /> : null}
        </div>
        <button
          type="button"
          className="v3-call"
          data-cut=""
          data-v3-call=""
          data-live={live ? "" : undefined}
          disabled={engine === null}
          aria-label={live ? "Open the call" : "Start a call (Ctrl+Option+V)"}
          onClick={() => {
            setCallView("full");
            if (!live) engine?.startCall();
          }}
        >
          <Icon name="phone" />
          <span>{live ? (engine?.starting ? "…" : callClock(now - (callStartedAt ?? now))) : "Call"}</span>
        </button>
      </div>
    </header>
  );
}

type MenuItem = {
  readonly id: string;
  readonly icon: IconName;
  readonly label: string;
  readonly hint?: string;
  readonly run: () => void | Promise<void>;
};

function Menu({ engine, onClose }: { readonly engine: VoiceEngine | null; readonly onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes on a press outside or Escape (document listeners)
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const wrap = ref.current?.parentElement;
      if (wrap && !wrap.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const items: MenuItem[] = [
    {
      id: "compact",
      icon: "fold-vertical",
      label: "Compact chat",
      hint: "Keeps a summary",
      run: async () => {
        openTab("chat");
        if (!(await engine?.compactNow())) setProblem("Nothing to compact yet");
        else onClose();
      },
    },
    {
      id: "reset",
      icon: "rotate-ccw",
      label: confirmReset ? "Tap again: start clean" : "Reset chat",
      hint: confirmReset ? "Old chat stays in T3" : "Start clean",
      run: async () => {
        if (!confirmReset) return setConfirmReset(true);
        const response = await fetch("/__lalala/t3/reset", { method: "POST" }).catch(() => null);
        if (response?.ok) {
          openTab("chat");
          onClose();
        } else {
          const body = (await response?.json().catch(() => ({}))) as { error?: string } | undefined;
          setProblem(body?.error ?? "Couldn't reach lalala");
          setConfirmReset(false);
        }
      },
    },
    {
      id: "models",
      icon: "plug",
      label: "Models and connections",
      run: () => {
        openVoiceSettings("Connection");
        onClose();
      },
    },
    {
      id: "settings",
      icon: "settings",
      label: "Settings",
      run: () => {
        openVoiceSettings("");
        onClose();
      },
    },
  ];
  return (
    <div className="v3-menu" ref={ref} role="menu" data-cut="" data-v3-menu="">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          data-v3-menu-item={item.id}
          data-hot={item.id === "reset" && confirmReset ? "" : undefined}
          onClick={() => void item.run()}
        >
          <Icon name={item.icon} />
          <span>{item.label}</span>
          {item.hint ? <small>{item.hint}</small> : null}
        </button>
      ))}
      {problem !== null ? <p className="v3-problem">{problem}</p> : null}
    </div>
  );
}

// ── bottom tabs ──

const TABS: ReadonlyArray<{ readonly id: Tab; readonly icon: IconName; readonly label: string }> = [
  { id: "chat", icon: "message-square", label: "Chat" },
  { id: "canvas", icon: "layout-dashboard", label: "Canvas" },
  { id: "agents", icon: "network", label: "Agents" },
];

function BottomNav({ tab, working }: { readonly tab: Tab; readonly working: number }) {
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
          <span>{item.label}</span>
          {item.id === "agents" && working > 0 ? (
            <b className="v3-badge" data-v3-badge="">
              {working}
            </b>
          ) : null}
        </button>
      ))}
    </nav>
  );
}

// ── agents (P3 draws the fleet tree; for now the brain's agents as a list) ──

function AgentsPanel() {
  const agents = useFrameBridge(selectAgents);
  const shown = useShownAgent();
  const [now, setNow] = useState(Date.now);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- running agents' clocks tick once a second (a browser timer)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const count = (status: string) => agents.filter((agent) => agent.status === status).length;
  return (
    <section className="v3-agents" data-v3-agents="">
      <div className="v3-col">
        <div className="v3-tally">
          <b className="st-run">{count("running")} working</b>
          <b className="st-ask">{count("waiting")} waiting</b>
          <b className="st-done">{count("completed")} done</b>
          {count("failed") > 0 ? <b className="st-fail">{count("failed")} failed</b> : null}
        </div>
        {agents.length === 0 ? (
          <p className="v3-agents-empty">No agents yet. Ask lalala to start one.</p>
        ) : (
          <ul className="v3-runs">
            {agents.map((agent) => (
              <li
                key={agent.id}
                className="v3-run"
                data-status={agent.status}
                data-shown={shown === agent.id ? "" : undefined}
                data-v3-agent=""
              >
                <i className="v3-sq" />
                <p>
                  <StreamerText text={agent.title} />
                  <small>{agent.step ?? agent.status}</small>
                </p>
                <time>{isActiveAgent(agent) ? formatElapsed(agent.startedAt, now) : agent.status}</time>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
