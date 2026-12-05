// The call, v3: full screen (Character A, the state, the timer, the wave, the last sentence and three
// controls) or the strip above the tabs while the user looks at something else. Loaded on the first
// call with the speech code, never with the chat.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { activeSpeech } from "../../browserSpeech/browser";
import { narrowbandCall } from "../../callRoute";
import { onAir, subscribeOnAir } from "../../onAir";
import { replyVoice, setMicDeviceId, speechModelName, useMicDeviceId } from "../../settingsStore";
import { micLabel, subscribeMicLabel } from "../../speech";
import type { VoiceBarAnalysis } from "../../VoiceBar";
import type { VoiceEngine } from "../../voiceEngine";
import { Icon, type IconName } from "../Icon";
import { openTab, setCallView } from "../stores";
import { type CharacterMode, runCharacter, runWave } from "./ascii";
import "./call.css";

// ── what the call is doing, in one word ──

export type CallState =
  | "CONNECTING"
  | "LISTENING"
  | "HEARING"
  | "THINKING"
  | "SPEAKING"
  | "MUTED"
  | "PAUSED"
  | "RECONNECTING"
  | "ERROR";

export function callState(engine: VoiceEngine): CallState {
  const { bar } = engine;
  if (bar.state === "error") return bar.reconnecting ? "RECONNECTING" : "ERROR";
  if (bar.paused) return "PAUSED";
  if (engine.starting || bar.state === "connecting" || engine.phase === "off") return "CONNECTING";
  if (bar.state === "speaking") return "SPEAKING";
  if (bar.state === "thinking" || bar.state === "transcribing") return "THINKING";
  if (engine.muted) return "MUTED";
  return bar.state === "hearing" ? "HEARING" : "LISTENING";
}

const characterMode = (state: CallState): CharacterMode =>
  state === "ERROR" || state === "RECONNECTING"
    ? "glitch"
    : state === "SPEAKING" || state === "THINKING" || state === "CONNECTING"
      ? "spin"
      : "rest";

const pad = (value: number) => String(value).padStart(2, "0");
export const callClock = (ms: number) =>
  `${pad(Math.floor(Math.max(0, ms) / 60_000))}:${pad(Math.floor(Math.max(0, ms) / 1000) % 60)}`;

/** The call's time, ticking once a second. */
function useClock(startedAt: number | null): string {
  const [now, setNow] = useState(Date.now);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the call timer ticks once a second (a browser timer)
  useEffect(() => {
    if (startedAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  return callClock(startedAt === null ? 0 : now - startedAt);
}

/** The engine's analysis, read by the wave each frame without re-rendering it. */
function useAnalysis(engine: VoiceEngine) {
  const latest = useRef(engine.bar.analysis);
  latest.current = engine.bar.analysis;
  return useRef(() => latest.current?.() ?? null).current;
}

function Wave({
  read,
  cols,
  rows,
  className,
}: {
  readonly read: () => VoiceBarAnalysis | null;
  readonly cols: number;
  readonly rows: number;
  readonly className: string;
}) {
  const ref = useRef<HTMLPreElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- draws the wave as text from the audio analysis (a frame loop outside React)
  useEffect(() => {
    const driver = runWave(ref.current!, cols, rows, read);
    return driver.stop;
  }, [cols, rows, read]);
  return <pre ref={ref} className={className} data-v3-wave="" aria-hidden="true" />;
}

/** The wave's width in glyphs for the space it has. */
function useWaveCols(phone: number, desk: number): number {
  const wide = useSyncExternalStore(subscribeWide, isWide, () => false);
  return wide ? desk : phone;
}
const WIDE = "(min-width: 900px)";
const isWide = () => typeof matchMedia === "function" && matchMedia(WIDE).matches;
const subscribeWide = (listener: () => void) => {
  const query = matchMedia(WIDE);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};

// ── the audio route ──

type Route = { readonly icon: IconName; readonly name: string };

const BLUETOOTH = /airpods|bluetooth|headset|hands-?free|buds|beats|\bbt\b|bose|sony wh|jabra/i;
const BUILT_IN = /built-?in|macbook|iphone|ipad|internal|default|^microphone$|android/i;

/** A microphone's name as the button says it: "AirPods Pro", not "AirPods Pro (Bluetooth) (05ac:…)". */
export function shortMicName(label: string): string {
  return (
    label
      .replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)/gi, "")
      .replace(/\s*\((bluetooth|built-in|usb|wireless)\)/gi, "")
      .replace(/^default\s*-\s*/i, "")
      .replace(/\s*microphone\b/i, "")
      .replace(/\s+/g, " ")
      .trim() || label
  );
}

export function routeOf(label: string | null, narrow: boolean): Route {
  if (label === null) return { icon: "volume-2", name: "Audio" };
  if (narrow || BLUETOOTH.test(label)) return { icon: "bluetooth", name: shortMicName(label) };
  if (BUILT_IN.test(label)) return { icon: "volume-2", name: "Speaker" };
  return { icon: "mic", name: shortMicName(label) };
}

function useRoute(): { readonly label: string | null; readonly route: Route } {
  const label = useSyncExternalStore(subscribeMicLabel, micLabel, () => null);
  return { label, route: routeOf(label, narrowbandCall()) };
}

function RoutePicker({ engine, onClose }: { readonly engine: VoiceEngine; readonly onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const picked = useMicDeviceId();
  const [mics, setMics] = useState<ReadonlyArray<MediaDeviceInfo> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lists the microphones and follows them being plugged in or out
  useEffect(() => {
    const devices = navigator.mediaDevices;
    if (devices === undefined) return setMics([]);
    let cancelled = false;
    const list = () =>
      void devices
        .enumerateDevices()
        .then((all) => !cancelled && setMics(all.filter((device) => device.kind === "audioinput")))
        .catch(() => !cancelled && setMics([]));
    list();
    devices.addEventListener("devicechange", list);
    return () => {
      cancelled = true;
      devices.removeEventListener("devicechange", list);
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes on a press outside or Escape (document listeners)
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const wrap = ref.current?.parentElement;
      if (wrap && !wrap.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  const named = (mics ?? []).filter((device) => device.deviceId !== "" && device.deviceId !== "default");
  const current = picked !== null && named.some((device) => device.deviceId === picked) ? picked : "";
  const pick = (id: string) => {
    if (id !== current) {
      setMicDeviceId(id === "" ? null : id);
      engine.switchMic();
    }
    onClose();
  };
  const options = [
    { id: "", label: "System default" },
    ...named.map((device, index) => ({ id: device.deviceId, label: device.label || `Microphone ${index + 1}` })),
  ];
  return (
    <div className="v3-route-pick" ref={ref} role="listbox" aria-label="Microphone" data-cut="" data-v3-route-picker="">
      <p>Microphone</p>
      {mics === null ? <small>Looking…</small> : null}
      {options.map((option) => (
        <button
          key={option.id || "default"}
          type="button"
          role="option"
          aria-selected={option.id === current}
          data-v3-route-option={option.id || "default"}
          data-on={option.id === current ? "" : undefined}
          onClick={() => pick(option.id)}
        >
          <Icon name={option.id === "" ? "volume-2" : routeOf(option.label, false).icon} />
          <span>{option.id === "" ? option.label : shortMicName(option.label)}</span>
          {option.id === current ? <Icon name="check" /> : null}
        </button>
      ))}
    </div>
  );
}

// ── what runs the call, for the footer and the desktop's corners ──

type Speech = { readonly hears: string; readonly onComputer: boolean; readonly voice: string };

function readSpeech(): Speech {
  const stt = activeSpeech("stt");
  const voice = activeSpeech("voice");
  const voiceName = voice.where === "browser" && voice.status.name !== null ? voice.status.name : replyVoice();
  return stt.where === "computer"
    ? { hears: speechModelName(stt.name), onComputer: true, voice: speechModelName(voiceName) }
    : {
        hears: stt.status.name === null ? "Parakeet" : speechModelName(stt.status.name),
        onComputer: false,
        voice: speechModelName(voiceName),
      };
}

function useSpeech(): Speech {
  const [speech, setSpeech] = useState(readSpeech);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the speech models' names as they load (the worker's status, polled)
  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = readSpeech();
      setSpeech((was) =>
        was.hears === next.hears && was.voice === next.voice && was.onComputer === next.onComputer ? was : next,
      );
    }, 2_000);
    return () => window.clearInterval(timer);
  }, []);
  return speech;
}

const plain = (text: string) => text.replace(/ /g, " ");

// ── the full screen ──

/** What shows under the wave: a notice when something needs the user, else the last sentence. */
function Said({ engine, state }: { readonly engine: VoiceEngine; readonly state: CallState }) {
  const said = useSyncExternalStore(subscribeOnAir, onAir, onAir);
  const { bar } = engine;
  const downloading = bar.models?.filter((model) => !model.done) ?? [];
  let notice: { readonly text: string; readonly kind: string; readonly tap?: () => void } | null = null;
  if (bar.message !== null) {
    notice = bar.held
      ? { text: `${bar.message} · tap to try again`, kind: "held", tap: engine.retryHeld }
      : { text: bar.message, kind: "error" };
  } else if (bar.reconnecting) {
    notice = { text: "Reconnecting to lalala…", kind: "error" };
  } else if (state === "PAUSED") {
    notice = { text: "The mic is paused · tap to bring it back", kind: "paused", tap: engine.revive };
  } else if (downloading.length > 0) {
    const loaded = downloading.reduce((sum, model) => sum + model.loaded, 0);
    const total = downloading.reduce((sum, model) => sum + model.total, 0);
    const percent = total > 0 ? ` · ${Math.min(99, Math.floor((loaded / total) * 100))}%` : "";
    notice = { text: `Loading ${downloading.map((model) => plain(model.name)).join(", ")}${percent}`, kind: "models" };
  } else if (bar.held) {
    notice = {
      text: `${bar.held.words} ${bar.held.words === 1 ? "message" : "messages"} waiting to send · tap to try now`,
      kind: "held",
      tap: engine.retryHeld,
    };
  }
  if (notice !== null)
    return (
      <button
        type="button"
        className="v3-said v3-notice"
        data-v3-said=""
        data-kind={notice.kind}
        disabled={notice.tap === undefined}
        onClick={notice.tap}
      >
        {notice.text}
      </button>
    );
  const speaking = state === "SPEAKING";
  return (
    <button
      type="button"
      className="v3-said"
      data-v3-said=""
      data-kind="said"
      aria-label={speaking ? "Stop the reply" : undefined}
      disabled={!speaking}
      onClick={speaking ? engine.stopReply : undefined}
    >
      {said.previous ? <em>{said.previous} </em> : null}
      {said.current ?? ""}
    </button>
  );
}

export function CallScreen({
  engine,
  startedAt,
  model,
}: {
  readonly engine: VoiceEngine;
  readonly startedAt: number | null;
  readonly model: string | null;
}) {
  const state = callState(engine);
  const mode = characterMode(state);
  const clock = useClock(startedAt);
  const read = useAnalysis(engine);
  const cols = useWaveCols(38, 96);
  const { label, route } = useRoute();
  const speech = useSpeech();
  const [picking, setPicking] = useState(false);
  const character = useRef<HTMLPreElement>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const driver = useRef<ReturnType<typeof runCharacter> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Character A draws itself as text (a frame loop outside React)
  useLayoutEffect(() => {
    driver.current = runCharacter(character.current!, () => modeRef.current);
    return () => {
      driver.current?.stop();
      driver.current = null;
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new state wakes Character A's loop (stopped while it rests)
  useEffect(() => {
    driver.current?.wake();
  }, [mode]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape shrinks the call to the strip (a document listener)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setCallView("strip");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <section
      className="v3-incall"
      role="dialog"
      aria-modal="true"
      aria-label="Call"
      data-v3-incall=""
      data-state={state}
    >
      <header className="v3-incall-top">
        <button
          type="button"
          className="v3-ib"
          data-cut=""
          data-v3-call-chat=""
          aria-label="Chat"
          onClick={() => {
            setCallView("strip");
            openTab("chat");
          }}
        >
          <Icon name="message-square" />
        </button>
        <button
          type="button"
          className="v3-ib"
          data-cut=""
          data-v3-call-min=""
          aria-label="Minimize the call"
          onClick={() => setCallView("strip")}
        >
          <Icon name="minimize-2" />
        </button>
      </header>

      <div className="v3-who">
        <div className="v3-lock">
          <i className="v3-brk tl" />
          <i className="v3-brk tr" />
          <i className="v3-brk bl" />
          <i className="v3-brk br" />
          <pre ref={character} className="v3-char" data-v3-char="" aria-hidden="true" />
        </div>
        <div className="v3-who-name">LALALA</div>
        <div className="v3-who-state" data-v3-call-state="" role="status">
          {state}
        </div>
        <time className="v3-timer" data-v3-call-timer="" role="timer" aria-label="Call time">
          {clock}
        </time>
      </div>

      <div className="v3-live">
        <Wave read={read} cols={cols} rows={cols > 60 ? 11 : 9} className="v3-wave" />
        <Said engine={engine} state={state} />
      </div>

      <div className="v3-ctl">
        <div className="v3-route-wrap">
          <button
            type="button"
            className="v3-route"
            data-cut=""
            data-v3-call-route=""
            aria-haspopup="listbox"
            aria-expanded={picking}
            aria-label={`Audio: ${label ?? "system default"}`}
            onClick={() => setPicking((open) => !open)}
          >
            <Icon name={route.icon} />
          </button>
          <span data-v3-route-name="">{route.name}</span>
          {picking ? <RoutePicker engine={engine} onClose={() => setPicking(false)} /> : null}
        </div>
        <div>
          <button
            type="button"
            className="v3-end"
            data-cut=""
            data-v3-call-end=""
            aria-label="End the call"
            onClick={engine.endCall}
          >
            <Icon name="phone-off" />
          </button>
          <span>End</span>
        </div>
        <div>
          <button
            type="button"
            className="v3-mute"
            data-cut=""
            data-v3-call-mute=""
            data-on={engine.muted ? "" : undefined}
            aria-pressed={engine.muted}
            aria-label={engine.muted ? "Unmute" : "Mute"}
            onClick={() => engine.bar.onMute?.()}
          >
            <Icon name="mic-off" />
          </button>
          <span>{engine.muted ? "Muted" : "Mute"}</span>
        </div>
      </div>

      <p className="v3-incall-foot" data-v3-call-foot="">
        {speech.onComputer ? "Speech runs on your computer" : "Speech runs on this device"}
      </p>
      <div className="v3-hud l" data-v3-hud="">
        <span>
          mic <b>{label === null ? "starting" : shortMicName(label)}</b>
        </span>
        <span>
          hears <b>{`${plain(speech.hears)} · ${speech.onComputer ? "on your computer" : "on device"}`}</b>
        </span>
      </div>
      <div className="v3-hud r" data-v3-hud="">
        <span>
          voice <b>{`${plain(speech.voice)} · on device`}</b>
        </span>
        <span>
          brain <b>{model ?? "…"}</b>
        </span>
      </div>
    </section>
  );
}

// ── the strip ──

export function CallStrip({ engine, startedAt }: { readonly engine: VoiceEngine; readonly startedAt: number | null }) {
  const clock = useClock(startedAt);
  const read = useAnalysis(engine);
  const state = callState(engine);
  return (
    <div className="v3-strip" data-cut="" data-v3-strip="" data-state={state}>
      <button
        type="button"
        className="v3-strip-open"
        data-v3-strip-open=""
        aria-label={`Open the call (${state.toLowerCase()})`}
        onClick={() => setCallView("full")}
      >
        <time data-v3-strip-timer="">{clock}</time>
        <Wave read={read} cols={52} rows={5} className="v3-strip-wave" />
      </button>
      <button
        type="button"
        className="v3-strip-mute"
        data-v3-strip-mute=""
        data-on={engine.muted ? "" : undefined}
        aria-pressed={engine.muted}
        aria-label={engine.muted ? "Unmute" : "Mute"}
        onClick={() => engine.bar.onMute?.()}
      >
        <Icon name="mic-off" />
      </button>
      <button
        type="button"
        className="v3-strip-end"
        data-v3-strip-end=""
        aria-label="End the call"
        onClick={engine.endCall}
      >
        <Icon name="phone-off" />
      </button>
    </div>
  );
}
