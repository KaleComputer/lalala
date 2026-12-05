// The call, v3: full screen (Character A, timer, full-bleed waveform, single-sentence caption, and
// labelled controls: Settings, End, Mute). Loaded on the first call with the speech code, never with
// the chat.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { activeSpeech } from "../../browserSpeech/browser";
import { onAir, subscribeOnAir, wordSpans } from "../../onAir";
import { openVoiceSettings } from "../../settingsOpen";
import { replyVoice, speechModelName } from "../../settingsStore";
import { micLabel, subscribeMicLabel } from "../../speech";
import { SIGNED_OUT_TEXT } from "../../voiceErrors";
import type { VoiceEngine } from "../../voiceEngine";
import { VoiceRoom } from "../../VoiceRoom";
import { Icon } from "../Icon";
import { openTab, setCallView } from "../stores";
import { type CallState, callClock, callState, characterMode, shortMicName } from "../callFormat";
import { runCharacter } from "./ascii";
import "./call.css";

export { callClock, callState, routeOf, shortMicName } from "../callFormat";
export type { CallState } from "../callFormat";

/** The call's time, ticking once a second in its own leaf component so CallScreen never re-renders per second. */
const CallClock = memo(function CallClock({
  startedAt,
  className,
  role,
  ariaLabel,
}: {
  readonly startedAt: number | null;
  readonly className?: string;
  readonly role?: string;
  readonly ariaLabel?: string;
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
    <time className={className} role={role} aria-label={ariaLabel} data-v3-call-timer="">
      {text}
    </time>
  );
});

/**
 * The call's voice room (VoiceRoom: full-bleed wave, listening wash, room notes and compacting
 * defrag), fed directly from the engine. A tap never ends the call (End does): it revives a paused
 * mic, stops a reply, retries held words, or signs in.
 */
const CallRoom = memo(function CallRoom({ engine }: { readonly engine: VoiceEngine }) {
  const { bar } = engine;
  const press = () => {
    if (bar.message === SIGNED_OUT_TEXT) return bar.onPress();
    if (bar.paused) return engine.revive();
    if (bar.held !== null || bar.message !== null) return engine.retryHeld();
    if (bar.state === "speaking") return engine.stopReply();
  };
  const label = bar.paused
    ? "Resume the mic"
    : bar.held !== null
      ? "Try the held words now"
      : bar.state === "speaking"
        ? "Stop the reply"
        : "The call's voice";
  return (
    <div className="v3-room" data-v3-room="call">
      <VoiceRoom
        variant="call"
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
  const label = useSyncExternalStore(subscribeMicLabel, micLabel, () => null);
  const speech = useSpeech();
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape minimizes the call unless Settings is open over it
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("[data-lalala-settings-panel]") !== null) return;
      setCallView("strip");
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
          className="v3-call-top-btn"
          data-cut=""
          data-v3-call-chat=""
          onClick={() => {
            setCallView("strip");
            openTab("chat");
          }}
        >
          <Icon name="message-square" />
          <span>Chat</span>
        </button>
        <button
          type="button"
          className="v3-call-top-btn"
          data-cut=""
          data-v3-call-min=""
          aria-label="Minimize the call"
          onClick={() => setCallView("strip")}
        >
          <Icon name="minimize-2" />
          <span>Hide</span>
        </button>
      </header>

      <div className="v3-who">
        <pre ref={character} className="v3-char" data-v3-char="" aria-hidden="true" />
        <span data-lalala-sr="" role="status">
          {state}
        </span>
        <CallClock startedAt={startedAt} className="v3-timer" role="timer" ariaLabel="Call time" />
      </div>

      <div className="v3-live">
        <CallRoom engine={engine} />
        <Said engine={engine} state={state} />
      </div>

      <div className="v3-ctl">
        <div>
          <button
            type="button"
            className="v3-settings"
            data-cut=""
            data-v3-call-settings=""
            aria-label="Settings"
            onClick={() => openVoiceSettings("")}
          >
            <Icon name="settings" />
          </button>
          <span>Settings</span>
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
