// The call, v3: full screen (a centred waveform, his voice as embers, single-sentence caption, and two controls: End and
// Mute). No mark, no clock, no Settings and no model readouts in it (Tim, 8 Dec): the top bar over it has Settings and the
// pill with the call's time. Loaded on the first call with the speech code, never with the chat.
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { onAir, subscribeOnAir, wordSpans } from "../../onAir";
import { SIGNED_OUT_TEXT } from "../../voiceErrors";
import type { VoiceEngine } from "../../voiceEngine";
import { VoiceRoom } from "../../VoiceRoom";
import { Icon } from "../Icon";
import { setCallView } from "../stores";
import { type CallState, callState } from "../callFormat";
import { startHearViz } from "./hearViz";
import "./call.css";

export { callClock, callState, routeOf, shortMicName } from "../callFormat";
export type { CallState } from "../callFormat";

/**
 * The call's voice room (VoiceRoom: the centred wave, listening wash, his embers (hearViz), room notes and compacting
 * defrag), fed directly from the engine. A tap never ends the call (End does): it revives a paused
 * mic, stops a reply, retries held words, or signs in.
 */
const CallRoom = memo(function CallRoom({ engine }: { readonly engine: VoiceEngine }) {
  const { bar } = engine;
  const hearRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef(engine);
  engineRef.current = engine;
  const vizRef = useRef<ReturnType<typeof startHearViz> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- his voice's overlay draws outside React, from the engine's audio each frame
  useEffect(() => {
    const canvas = hearRef.current;
    if (canvas === null) return;
    const viz = startHearViz(canvas, () => ({
      hearing: engineRef.current.bar.state === "hearing" && !engineRef.current.muted,
      analysis: engineRef.current.bar.analysis?.() ?? null,
    }));
    vizRef.current = viz;
    return () => {
      vizRef.current = null;
      viz.stop();
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the overlay sleeps between turns; a state change wakes it
  useEffect(() => {
    vizRef.current?.wake();
  }, [bar.state, engine.muted]);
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
      <canvas ref={hearRef} className="v3-hear" data-v3-hear="" aria-hidden="true" />
    </div>
  );
});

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
}: {
  readonly engine: VoiceEngine;
}) {
  const state = callState(engine);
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
      {/* The app's top bar lies over this room (lalala's mark, Settings, and the button back to the chat). */}
      <div className="v3-incall-top" aria-hidden="true" />

      <span data-lalala-sr="" role="status">
        {state}
      </span>

      <div className="v3-live">
        {/* The wave alone is centred; the caption hangs below it and grows down, never moving it (Tim, 9 Dec). */}
        <div className="v3-stage" data-v3-stage="">
          <CallRoom engine={engine} />
          <Said engine={engine} state={state} />
        </div>
      </div>

      <div className="v3-ctl">
        <button
          type="button"
          className="v3-end"
          data-cut=""
          data-v3-call-end=""
          aria-label="End the call"
          title="End the call"
          onClick={engine.endCall}
        >
          {/* The hang-up handset, like iPhone and ChatGPT: a phone laid on its side, never crossed out (Tim, 11 Dec). */}
          <Icon name="phone" />
        </button>
        <button
          type="button"
          className="v3-mute"
          data-cut=""
          data-v3-call-mute=""
          data-on={engine.muted ? "" : undefined}
          aria-pressed={engine.muted}
          aria-label={engine.muted ? "Unmute" : "Mute"}
          title={engine.muted ? "Unmute" : "Mute"}
          onClick={() => engine.bar.onMute?.()}
        >
          {/* A plain mic while he is heard; crossed out only when he is muted (Tim, 11 Dec). */}
          <Icon name={engine.muted ? "mic-off" : "mic"} />
        </button>
      </div>

    </section>
  );
}
