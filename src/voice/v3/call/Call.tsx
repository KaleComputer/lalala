// The call, v3: full screen (Character A, the state, the timer, the wave, the last sentence and three
// controls) or the strip above the tabs while the user looks at something else. Loaded on the first
// call with the speech code, never with the chat.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { activeSpeech } from "../../browserSpeech/browser";
import { narrowbandCall } from "../../callRoute";
import { onAir, subscribeOnAir, wordSpans } from "../../onAir";
import { replyVoice, setMicDeviceId, speechModelName, useMicDeviceId } from "../../settingsStore";
import { micLabel, subscribeMicLabel } from "../../speech";
import { SIGNED_OUT_TEXT } from "../../voiceErrors";
import type { VoiceEngine } from "../../voiceEngine";
import { VoiceRoom } from "../../VoiceRoom";
import { Icon } from "../Icon";
import { openTab, setCallView } from "../stores";
import { type CallState, callClock, callState, characterMode, type Route, routeOf, shortMicName } from "../callFormat";
import { runCharacter } from "./ascii";
import "./call.css";

export { callClock, callState, routeOf, shortMicName } from "../callFormat";
export type { CallState } from "../callFormat";

/** The call's time, ticking once a second in its own leaf component so CallScreen/CallStrip never re-render per second. */
const CallClock = memo(function CallClock({
  startedAt,
  className,
  role,
  ariaLabel,
  attr,
}: {
  readonly startedAt: number | null;
  readonly className?: string;
  readonly role?: string;
  readonly ariaLabel?: string;
  readonly attr: "call" | "strip";
}) {
  const [now, setNow] = useState(Date.now);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the call timer ticks once a second (a browser timer)
  useEffect(() => {
    if (startedAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  const text = callClock(startedAt === null ? 0 : now - startedAt);
  return (
    <time
      className={className}
      role={role}
      aria-label={ariaLabel}
      data-v3-call-timer={attr === "call" ? "" : undefined}
      data-v3-strip-timer={attr === "strip" ? "" : undefined}
    >
      {text}
    </time>
  );
});

const openFullCall = () => setCallView("full");

/**
 * The device bar's room (VoiceRoom: Presence's frame, its wave, the listening wash, the room's notes and
 * the compacting defrag), fed exactly what the bar gets from the engine. A tap on it never ends the
 * call (End does): it brings a paused mic back, stops a reply, tries held words again, signs in, or
 * (`onRest`, the strip) opens the call.
 */
const CallRoom = memo(function CallRoom({
  engine,
  variant,
  onRest,
}: {
  readonly engine: VoiceEngine;
  readonly variant: "call" | "strip";
  readonly onRest?: () => void;
}) {
  const { bar } = engine;
  const press = () => {
    if (bar.message === SIGNED_OUT_TEXT) return bar.onPress();
    if (bar.paused) return engine.revive();
    if (bar.held !== null || bar.message !== null) return engine.retryHeld();
    if (bar.state === "speaking") return engine.stopReply();
    onRest?.();
  };
  const label = bar.paused
    ? "Resume the mic"
    : bar.held !== null
      ? "Try the held words now"
      : bar.state === "speaking"
        ? "Stop the reply"
        : onRest
          ? "Open the call"
          : "The call's voice";
  return (
    <div className={variant === "call" ? "v3-room" : "v3-room v3-strip-room"} data-v3-room={variant}>
      <VoiceRoom
        variant={variant}
        state={bar.state}
        message={bar.message}
        disabled={false}
        label={label}
        onPress={press}
        analysis={bar.analysis}
        stoppedAt={bar.stoppedAt}
        live={bar.live}
        compacting={bar.compacting}
        models={bar.models}
        reconnecting={bar.reconnecting}
        paused={bar.paused}
        tapToStart={bar.tapToStart}
        held={bar.held}
      />
    </div>
  );
});

// ── the audio route ──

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

/** The sentence being said under the wave, tracking the live word on the audio clock; a tap stops the reply. */
function Said({ engine, state }: { readonly engine: VoiceEngine; readonly state: CallState }) {
  const said = useSyncExternalStore(subscribeOnAir, onAir, onAir);
  const speaking = state === "SPEAKING";
  const words = useMemo(() => (said.current ? wordSpans(said.current) : []), [said.current]);
  const track = speaking && said.active && said.wordIndex >= 0 && words.length > 0;
  return (
    <button
      type="button"
      className="v3-said"
      data-v3-said=""
      data-kind="said"
      data-word-index={track ? said.wordIndex : undefined}
      aria-label={speaking ? "Stop the reply" : undefined}
      disabled={!speaking}
      onClick={speaking ? engine.stopReply : undefined}
    >
      {track
        ? words.map((item, index) => (
            <span
              key={index}
              data-v3-word={index < said.wordIndex ? "past" : index === said.wordIndex ? "now" : "next"}
            >
              {item.token}
            </span>
          ))
        : (said.current ?? "")}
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
        <pre ref={character} className="v3-char" data-v3-char="" aria-hidden="true" />
        <div className="v3-who-state" data-v3-call-state="" role="status">
          {state}
        </div>
        <CallClock
          startedAt={startedAt}
          className="v3-timer"
          role="timer"
          ariaLabel="Call time"
          attr="call"
        />
      </div>

      <div className="v3-live">
        <CallRoom engine={engine} variant="call" />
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

export const CallStrip = memo(function CallStrip({
  engine,
  startedAt,
}: {
  readonly engine: VoiceEngine;
  readonly startedAt: number | null;
}) {
  const state = callState(engine);
  return (
    <div className="v3-strip" data-cut="" data-v3-strip="" data-state={state}>
      <button
        type="button"
        className="v3-strip-open"
        data-v3-strip-open=""
        aria-label={`Open the call (${state.toLowerCase()})`}
        onClick={openFullCall}
      >
        <CallClock startedAt={startedAt} attr="strip" />
      </button>
      <CallRoom engine={engine} variant="strip" onRest={openFullCall} />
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
});
