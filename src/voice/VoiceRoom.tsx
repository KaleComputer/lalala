// The voice's room: Presence's call frame (presence/, frame.js) with its wave (callwave.js) and the
// user's listening wash, the room's notes over the wave (errors, reconnecting, holding, offline, models
// loading, paused, tap to start, UPDATE, connecting) and the compacting defrag. One implementation, the
// device bar's: VoiceBar puts its tabs around it, v3's call screen and strip show it as it is.
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { observeResize } from "~/lib/observeResize";

import { createCallWave } from "./presence/callwave";
import { createFrame, type PresenceFrame } from "./presence/frame";
import { BAR_HTML } from "./presence/markup";
import { CompactingDefrag } from "./extras/CompactingDefrag";
import { TOPIC_EVENT, TOPIC_SOUND_FALLBACK_MS } from "./player";
import { HELD_TEXT, OFFLINE_TEXT } from "./voiceErrors";
import { showSweep, startSweepClock } from "./voiceSounds";
import {
  downloadFill,
  INFO_MOTION,
  type Note,
  presenceState,
  PRESENCE_STATE,
  roomNote,
  type VoiceBarAnalysis,
  type VoiceBarHeld,
  type VoiceBarModel,
  type VoiceBarState,
} from "./voiceRoomState";
import "./presence/presence.css";
import "./voiceBar.css";

export {
  downloadFill,
  INFO_MOTION,
  PRESENCE_STATE,
  roomNote,
  type Note,
  type VoiceBarAnalysis,
  type VoiceBarHeld,
  type VoiceBarModel,
  type VoiceBarState,
} from "./voiceRoomState";

// Nothing moving out of a call: the wave polls instead of drawing every frame (Presence's REST_MS).
const REST_MS = 100;
// the user's voice fills the listening wash (its .lalala-voice layer): his frame level in dB from the room's
// quiet to a close voice, quick to rise, slow to fall, written only when it moves, as opacity and
// transform on that layer (composite-only).
const VOICE_QUIET_DB = -50;
const VOICE_FULL_DB = -24;
const VOICE_RISE = 14;
const VOICE_FALL = 2.5;
const VOICE_STEP = 0.01;
// Below this the room counts as quiet: no wash.
const VOICE_FLOOR = 0.05;
const VOICE_STILL = 0.6;
const VOICE_HOLD_MS = 300;

/** The room's DOM once Presence's markup is in: what a host (the bar's tabs) builds around. */
export type VoiceRoomParts = {
  readonly root: HTMLDivElement;
  readonly bar: HTMLElement;
  readonly frame: HTMLElement;
  readonly canvas: HTMLCanvasElement;
};

export type VoiceRoomProps = {
  readonly state: VoiceBarState;
  readonly message: string | null;
  readonly disabled: boolean;
  readonly label: string;
  readonly onPress: () => void;
  /** This frame's audio for the wave; null while voice is off. */
  readonly analysis?: () => VoiceBarAnalysis | null;
  /** Bump to show Presence's "stopped" look (a reply cut off by the user). */
  readonly stoppedAt?: number;
  /** A call is on. */
  readonly live?: boolean;
  /** The brain compacting its thread: the wave area shows a defrag paced by the estimate. */
  readonly compacting?: {
    readonly active: boolean;
    readonly startedAt: number | null;
    readonly estimateMs: number;
  };
  /** Speech models downloading: a row each in the room; empty while they load from disk; null once ready. */
  readonly models?: ReadonlyArray<VoiceBarModel> | null;
  /** In a call, the link to T3 dropped and comes back on its own. */
  readonly reconnecting?: boolean;
  /** The platform took the mic away mid-call; a tap on the room takes it back. */
  readonly paused?: boolean;
  /** Auto start waits for a tap. */
  readonly tapToStart?: boolean;
  /** The user's words waiting in the outbox. */
  readonly held?: VoiceBarHeld | null;
  /** A copy on the canvas's states card: its UPDATE comes from here, and it leaves the call's shared sweep alone. */
  readonly preview?: { readonly topicAt: number };
  /** Out of a call with T3 Code unreachable (the bar's CONNECT TO T3 CODE). */
  readonly offline?: boolean;
  /** Where the room sits: the device bar, v3's call screen or its strip (v3's CSS sizes the last two). */
  readonly variant?: "bar" | "call" | "strip";
  /** Builds the host's parts into the markup before Presence's frame starts; may return its cleanup. */
  readonly prepare?: (parts: VoiceRoomParts) => (() => void) | void;
  /** Rendered after the room (the bar's portals into its parts). */
  readonly children?: ReactNode;
};

/** The motion and the plate's span in the wave canvas's CSS px (the display leaves a gap there). */
function infoOf(mode: "wave" | "scan" | "pulse" | null, canvas: HTMLCanvasElement, frame: Element) {
  if (mode === null) return null;
  const plate = frame.querySelector("[data-lalala-note] > b");
  if (plate === null) return { mode, hole: null };
  const box = canvas.getBoundingClientRect();
  // A scaled copy (the states card) measures in screen px; the canvas draws in its own CSS px.
  const scale = box.width / Math.max(1, canvas.clientWidth);
  const at = plate.getBoundingClientRect();
  return {
    mode,
    hole: [(at.left - box.left) / scale, (at.right - box.left) / scale] as const,
  };
}

/**
 * Presence's call frame, driven by the voice's state and audio: the wave, the wash, the room's note and
 * the compacting defrag. The room is one tap target (`onPress`).
 */
export function VoiceRoom(props: VoiceRoomProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<PresenceFrame | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const infoRef = useRef<ReturnType<typeof infoOf>>(null);
  const wakeRef = useRef<(() => void) | null>(null);
  const [frameEl, setFrameEl] = useState<HTMLElement | null>(null);
  const [room, setRoom] = useState<HTMLElement | null>(null);
  // An update starts playing: UPDATE wipes over the room for a moment, the wave running on beneath it.
  // How long it shows (the update sound's length, ms); 0 when it doesn't.
  const [topicMs, setTopicMs] = useState(0);

  const note = roomNote(props, topicMs);
  const press = useEffectEvent(() => props.onPress());
  const prepare = useEffectEvent((parts: VoiceRoomParts) => props.prepare?.(parts));
  const readAnalysis = useEffectEvent(() => props.analysis?.() ?? null);
  const hearing = useEffectEvent(() => props.state === "hearing");
  const speaking = useEffectEvent(() => props.state === "speaking");
  const isCall = props.variant === "call";
  const isStrip = props.variant === "strip";
  const compacting = useEffectEvent(() => props.compacting?.active === true);
  const fill = useEffectEvent(() => downloadFill(props.models));
  const loading = useEffectEvent(() => props.models !== null && props.models !== undefined);
  const motion = note === null ? undefined : INFO_MOTION[note.kind];
  const noteKey =
    note === null
      ? ""
      : note.kind === "connecting"
        ? `${note.kind}:${note.text}`
        : note.kind === "error"
          ? `${note.kind}:${note.error.tag}:${note.held?.words ?? 0}`
          : note.kind === "holding"
            ? `${note.kind}:${note.offline}:${note.held?.words ?? 0}:${note.held?.latest ?? ""}`
            : note.kind;
  const previewed = props.preview !== undefined;
  const previewing = useEffectEvent(() => previewed);
  const topicAt = props.preview?.topicAt;

  // Measure the note plate's hole only when the note or frame size changes — never inside the 60fps rAF loop.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the DOM plate's geometry once per note/resize
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (frameEl === null || canvas === null || motion === undefined) {
      infoRef.current = null;
      return;
    }
    const measure = () => {
      infoRef.current = infoOf(motion, canvas, frameEl);
    };
    measure();
    const plate = frameEl.querySelector<HTMLElement>("[data-lalala-note] > b");
    const targets: Element[] = plate ? [canvas, plate] : [canvas];
    return observeResize(targets, measure);
  }, [frameEl, motion, noteKey]);

  // The phone sizes follow the page's width in its own CSS px, which a viewport media query misses
  // under CSS zoom (a 360 px page in a 1080 px window). Before paint, so a phone never sees desktop sizes.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the page's layout width, which React does not own
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (root === null) return;
    // The bar's own document: the states card renders it into a frame of its own width.
    const page = root.ownerDocument.documentElement;
    const measure = () => root.toggleAttribute("data-lalala-compact", page.offsetWidth < 640);
    measure();
    return observeResize([page], measure);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts Presence's own DOM-driven frame and wave once; they live outside React
  useEffect(() => {
    const root = rootRef.current;
    if (root === null) return;
    root.innerHTML = BAR_HTML;
    const bar = root.querySelector<HTMLElement>("[data-bar]");
    const frameNode = root.querySelector<HTMLElement>("[data-frame]");
    const canvas = root.querySelector<HTMLCanvasElement>("[data-light]");
    if (bar === null || frameNode === null || canvas === null) return;
    canvasRef.current = canvas;
    const unprepare = prepare({ root, bar, frame: frameNode, canvas });
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const frame = createFrame({ bar, frame: frameNode, reduced });
    frameRef.current = frame;
    if (!previewing()) startSweepClock(reduced);
    const hiddenFor = { look: "", site: "", loading: false, hidden: false };
    const light = createCallWave(canvas, {
      reduced,
      lightweight: isStrip,
      fullBleed: isCall,
      wash: root.querySelector("[data-wash]"),
      // A look may hide the wave for some states (voiceBar.css decides; the cyberpunk look while connecting
      // and with no signal), and the compacting defrag covers it: then the wave draws nothing at all. Read once
      // per state, not every frame.
      state: () => {
        // The site's look can change mid-state too.
        const site = document.documentElement.dataset.lalaLook ?? "";
        // Models loading show the connecting ASCII line filling (voiceBar.css), which a look may otherwise hide.
        if (
          frame.look !== hiddenFor.look ||
          site !== hiddenFor.site ||
          loading() !== hiddenFor.loading
        ) {
          hiddenFor.look = frame.look;
          hiddenFor.site = site;
          hiddenFor.loading = loading();
          hiddenFor.hidden = getComputedStyle(canvas).visibility === "hidden";
        }
        return {
          look: frame.look,
          audio: frame.audio,
          hearing: hearing(),
          reading: false,
          open: compacting() || hiddenFor.hidden,
        };
      },
      // The glyph is hidden: no level bars to move.
      bars: () => null,
    });

    const talk = root.querySelector<HTMLButtonElement>("[data-talk]");
    const onTalk = () => press();
    talk?.addEventListener("click", onTalk);
    setFrameEl(frameNode);
    setRoom(root.querySelector<HTMLElement>(".bar-line"));

    const voiceEl = document.createElement("i");
    voiceEl.className = "lalala-voice";
    // Inside Presence's wash: his voice glows within the room's resting light (the user, 9 Nov).
    root.querySelector("[data-wash]")?.append(voiceEl);
    let voice = 0;
    let voiceSet = 0;
    let voiceAt = performance.now();
    let heardAt = -Infinity;
    let stopped = false;
    let handle = 0;
    let handleIsRaf = false;
    const cancelPending = () => {
      if (handle === 0) return;
      if (handleIsRaf) window.cancelAnimationFrame(handle);
      else window.clearTimeout(handle);
      handle = 0;
      handleIsRaf = false;
    };
    const tick = () => {
      handle = 0;
      handleIsRaf = false;
      if (stopped || document.hidden) return;
      const isSpeaking = speaking();
      const isHearing = hearing();
      // The minimized strip sits behind typing in Chat: skip audio FFT reads unless voice is active.
      const analysis = isStrip && !isSpeaking && !isHearing ? null : readAnalysis();
      light.setFill(fill());
      light.setInfo(infoRef.current);
      light.frame(analysis?.levels ?? {}, analysis?.spectrum ?? null);
      const now = performance.now();
      const dt = Math.min(0.05, (now - voiceAt) / 1000);
      voiceAt = now;
      const db = 20 * Math.log10((analysis?.levels.input ?? 0) / 3 + 1e-9);
      if (isHearing) heardAt = now;
      // Reduced motion: a still wash while the user talks, held a moment so a flickering voice doesn't blink it.
      const to = reduced
        ? now - heardAt < VOICE_HOLD_MS
          ? VOICE_STILL
          : 0
        : isHearing
          ? Math.min(1, Math.max(0, (db - VOICE_QUIET_DB) / (VOICE_FULL_DB - VOICE_QUIET_DB)))
          : 0;
      voice = reduced
        ? to
        : voice + (to - voice) * (1 - Math.exp(-(to > voice ? VOICE_RISE : VOICE_FALL) * dt));
      const shown = voice < VOICE_FLOOR ? 0 : voice;
      if (Math.abs(shown - voiceSet) >= VOICE_STEP || (shown === 0) !== (voiceSet === 0)) {
        voiceSet = shown;
        voiceEl.style.opacity = shown.toFixed(3);
        voiceEl.style.transform = `scale(${(0.45 + 0.7 * shown).toFixed(3)}, ${(0.75 + 0.4 * shown).toFixed(3)})`;
      }
      // Nothing visible moves (out of a call at rest, quiet listening with settled wash, or wave hidden):
      // poll instead of drawing every frame; state transitions wake immediately.
      const still =
        !light.fading &&
        ((light.resting && !isHearing && voiceSet === 0) ||
          ((hiddenFor.hidden || compacting()) && !isHearing && voiceSet === 0));
      if (still) {
        handleIsRaf = false;
        handle = window.setTimeout(tick, REST_MS);
      } else if (isStrip) {
        // Cap the minimized strip's redraw cadence so chat typing keeps full 60fps headroom on mobile.
        handleIsRaf = false;
        handle = window.setTimeout(tick, isSpeaking ? 33 : 50);
      } else {
        handleIsRaf = true;
        handle = window.requestAnimationFrame(tick);
      }
    };
    wakeRef.current = () => {
      if (stopped || document.hidden) return;
      cancelPending();
      handleIsRaf = true;
      handle = window.requestAnimationFrame(tick);
    };
    const onVisibility = () => {
      if (document.hidden) cancelPending();
      else wakeRef.current?.();
    };
    document.addEventListener("visibilitychange", onVisibility);
    tick();
    return () => {
      stopped = true;
      wakeRef.current = null;
      document.removeEventListener("visibilitychange", onVisibility);
      cancelPending();
      talk?.removeEventListener("click", onTalk);
      light.dispose();
      frame.dispose();
      if (!previewing()) showSweep(false);
      frameRef.current = null;
      canvasRef.current = null;
      infoRef.current = null;
      root.replaceChildren();
      setFrameEl(null);
      setRoom(null);
      unprepare?.();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells Presence's frame (DOM, outside React) what voice is doing
  useEffect(() => {
    frameRef.current?.state(presenceState(props.state, props.live));
    wakeRef.current?.();
    if (!previewed) showSweep(PRESENCE_STATE[props.state].line === "thinking");
    const talk = rootRef.current?.querySelector<HTMLButtonElement>("[data-talk]");
    if (talk) {
      talk.setAttribute("aria-label", props.label);
      talk.disabled = props.disabled;
    }
  }, [props.state, props.live, props.label, props.disabled, previewed]);

  // A cut-off from before this room mounted (v3's strip opening after one) is not shown again.
  const stoppedBefore = useRef(props.stoppedAt);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Presence's stopped look when the user cuts a reply off
  useEffect(() => {
    if (props.stoppedAt && props.stoppedAt !== stoppedBefore.current) frameRef.current?.stopped();
  }, [props.stoppedAt]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the player (outside React) announces a new topic as it starts playing; a preview's comes from its card
  useEffect(() => {
    let timer = 0;
    const show = (event?: Event) => {
      window.clearTimeout(timer);
      const detail = event instanceof CustomEvent ? event.detail : undefined;
      const ms = typeof detail === "number" && detail > 0 ? detail : TOPIC_SOUND_FALLBACK_MS;
      setTopicMs(ms);
      timer = window.setTimeout(() => setTopicMs(0), ms);
    };
    if (topicAt === undefined) document.addEventListener(TOPIC_EVENT, show);
    else if (topicAt > 0) show();
    return () => {
      document.removeEventListener(TOPIC_EVENT, show);
      window.clearTimeout(timer);
      setTopicMs(0);
    };
  }, [topicAt]);

  return (
    <>
      <div
        ref={rootRef}
        data-lalala-presence=""
        data-lalala-room={props.variant ?? "bar"}
        // PhoneBuildReload reads this: no reload unless voice is off.
        data-voice-state={props.state}
        // The call's tabs (input, mic) are live by this, not by Presence's timer.
        data-lalala-live={props.live ? "" : undefined}
        data-lalala-off={props.offline ? "" : undefined}
      />
      {/* A look may show connecting and thinking only as a word drawn in CSS; readers hear it here. */}
      <span data-lalala-sr="" role="status">
        {props.state === "connecting"
          ? "Connecting"
          : props.state === "thinking" || props.state === "transcribing"
            ? "Thinking"
            : ""}
      </span>
      {frameEl !== null && note !== null
        ? createPortal(<RoomNote note={note} compacting={props.compacting?.active === true} />, frameEl)
        : null}
      {room !== null && props.compacting
        ? createPortal(<CompactingDefrag {...props.compacting} />, room)
        : null}
      {props.children}
    </>
  );
}

const mb = (bytes: number) => Math.round(bytes / 1e6);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Held words, plainly: how many, how many still as recordings, and the start of the latest (beside an error's
 * hint there is room for the count only: the room is one bar row high).
 */
function HeldLine({ held, hint }: { readonly held: VoiceBarHeld; readonly hint?: string | null }) {
  const latest = held.latest.trim();
  return (
    <>
      <small>
        {hint ? `${hint} · ` : ""}Holding {plural(held.words, "message", "messages")}
        {held.recordings > 0 ? ` · ${plural(held.recordings, "recording", "recordings")}` : ""}
      </small>
      {latest === "" || hint !== undefined ? null : <q data-lalala-held="">{latest}</q>}
    </>
  );
}

const heldSaid = (held: VoiceBarHeld) =>
  `Holding ${plural(held.words, "message", "messages")}${
    held.recordings > 0
      ? `, ${plural(held.recordings, "recording", "recordings")} to transcribe once speech is back`
      : ""
  }; nothing is lost.`;

/**
 * What the bar has to say, in its room (on the frame, over the wave): a small tag in the room's centre
 * beside Presence's glitch (an error's few words, RECONNECTING, OFFLINE · HOLDING YOUR WORDS) or its ASCII line (CONNECTING), the models loading (a line each on the connecting ASCII line,
 * which fills from the left with their bytes: the user's pick, 6 Nov), the paused mic, UPDATE.
 */
export function RoomNote({ note, compacting }: { readonly note: Note; readonly compacting: boolean }) {
  return (
    <div data-lalala-note={note.kind} role="status">
      {note.kind === "error" ? (
        <b data-lalala-tag="" aria-label={`${note.error.said}${note.held ? ` ${heldSaid(note.held)}` : ""}`}>
          <span>{note.error.tag}</span>
          {note.held ? (
            <HeldLine held={note.held} hint={note.error.hint} />
          ) : note.error.hint === null ? null : (
            <small>{note.error.hint}</small>
          )}
        </b>
      ) : note.kind === "reconnecting" ? (
        <b data-lalala-tag="" aria-label="Lost the connection. Reconnecting.">
          <span>Reconnecting</span>
        </b>
      ) : note.kind === "holding" ? (
        <b
          data-lalala-tag=""
          aria-label={`${note.offline ? OFFLINE_TEXT : HELD_TEXT}${note.held ? ` ${heldSaid(note.held)}` : ""}`}
        >
          <span>{note.offline ? "Offline" : "Words held"}</span>
          {note.held ? <HeldLine held={note.held} /> : <small>Holding your words</small>}
        </b>
      ) : note.kind === "paused" ? (
        <b
          data-lalala-plate=""
          aria-label="Mic paused: another app took the audio. Tap to resume."
        >
          Tap to resume mic
        </b>
      ) : note.kind === "tap" ? (
        <b data-lalala-plate="">Tap anywhere to start the call</b>
      ) : note.kind === "loading" ? (
        // The models set up from this device (a download shows its bytes instead): one white plate.
        <b data-lalala-plate="white">
          VOICE LOADING
        </b>
      ) : note.kind === "connecting" ? (
        // The status line under the bar already reads "Connecting" out. A white plate like VOICE LOADING.
        <b data-lalala-plate="white" aria-hidden="true">
          {note.text.toUpperCase()}
        </b>
      ) : note.kind === "topic" ? (
        <b style={{ "--lalala-topic-ms": `${note.ms}ms` } as CSSProperties}>Update</b>
      ) : (
        <ol aria-label="Loading speech models">
          {note.models.map((model, index) => (
            <li key={model.name} data-done={model.done ? "" : undefined}>
              <span>
                {note.models.length > 1 ? `${index + 1} of ${note.models.length} · ` : ""}
                {model.name}
              </span>
              <span>
                {model.done
                  ? `✓ ${model.total > 0 ? `${mb(model.total)} MB` : "ready"}`
                  : model.total > 0 && model.loaded < model.total
                    ? `${mb(model.loaded)} / ${mb(model.total)} MB`
                    : "loading…"}
              </span>
            </li>
          ))}
        </ol>
      )}
      {/* The rows take the room; a compaction meanwhile is this small tag at its right end. */}
      {note.kind === "models" && compacting ? (
        <b data-lalala-compacting="" data-cut="">
          Compacting
        </b>
      ) : null}
    </div>
  );
}
