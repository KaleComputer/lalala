// The voice room's states without React or the DOM (Node's tests load it): what the room says over the
// wave (its note) for the voice's state, Presence's frame state for each, the ASCII display's motion
// behind each note and the models' download fill. VoiceRoom draws them; the device bar (VoiceBar) and
// v3's call screen and strip all show the one room.
import type { CallWaveLevels, CallWaveSpectrum } from "./presence/callwave";
import {
  errorTag,
  type ErrorTag,
  HELD_TEXT,
  OFFLINE_TEXT,
  SIGNED_OUT_TEXT,
  UNREACHABLE_TEXT,
} from "./voiceErrors";

export type VoiceBarState =
  | "off"
  | "connecting"
  | "listening"
  | "hearing"
  | "transcribing"
  | "thinking"
  | "speaking"
  | "error";

/** One speech model loading; `total` 0 while its size is unknown (the room shows it without numbers). */
export type VoiceBarModel = {
  readonly name: string;
  readonly loaded: number;
  readonly total: number;
  readonly done: boolean;
};

export type VoiceBarAnalysis = {
  readonly levels: CallWaveLevels;
  readonly spectrum: CallWaveSpectrum | null;
};

/** The user's words waiting in the outbox (voiceOutbox): how many, how many still as sound, the latest's start. */
export type VoiceBarHeld = {
  readonly words: number;
  readonly recordings: number;
  readonly latest: string;
};

export type Note =
  | { readonly kind: "error"; readonly error: ErrorTag; readonly held: VoiceBarHeld | null }
  | { readonly kind: "reconnecting" }
  | { readonly kind: "holding"; readonly offline: boolean; readonly held: VoiceBarHeld | null }
  | { readonly kind: "models"; readonly models: ReadonlyArray<VoiceBarModel> }
  | { readonly kind: "paused" }
  | { readonly kind: "tap" }
  | { readonly kind: "topic"; readonly ms: number }
  | { readonly kind: "connecting"; readonly text: string }
  | { readonly kind: "loading" };

/** What the room's note reads from the voice. */
export type RoomNoteInput = {
  readonly state: VoiceBarState;
  readonly message: string | null;
  readonly live?: boolean;
  readonly reconnecting?: boolean;
  readonly models?: ReadonlyArray<VoiceBarModel> | null;
  readonly paused?: boolean;
  readonly tapToStart?: boolean;
  readonly held?: VoiceBarHeld | null;
};

/**
 * Nothing floats over the bar (the user, 9 Nov): what it has to say sits in the room, over the wave. An
 * UPDATE (`topicMs` > 0, the update sound's length) shows while nothing more pressing does.
 */
export function roomNote(props: RoomNoteInput, topicMs: number): Note | null {
  return props.reconnecting
    ? { kind: "reconnecting" }
    : props.state === "error"
      ? props.message === UNREACHABLE_TEXT
        ? { kind: "reconnecting" }
        : props.message === OFFLINE_TEXT || props.message === HELD_TEXT
          ? { kind: "holding", offline: props.message === OFFLINE_TEXT, held: props.held ?? null }
          : {
              kind: "error",
              error: errorTag(props.message ?? "", props.live ?? false),
              held: props.message === SIGNED_OUT_TEXT ? (props.held ?? null) : null,
            }
      : props.models
        ? props.models.length > 0
          ? { kind: "models", models: props.models }
          : { kind: "loading" }
        : props.paused
          ? { kind: "paused" }
          : props.tapToStart
            ? { kind: "tap" }
            : topicMs > 0
              ? { kind: "topic", ms: topicMs }
              : props.state === "connecting"
                ? { kind: "connecting", text: "Connecting" }
                : null;
}

// Our states in Presence's terms (frame.js `state({ line, voice })`): the user talking is listening.
export const PRESENCE_STATE: Record<VoiceBarState, { line: string; voice: string }> = {
  off: { line: "idle", voice: "idle" },
  connecting: { line: "connecting", voice: "connecting" },
  listening: { line: "listening", voice: "listening" },
  hearing: { line: "listening", voice: "listening" },
  transcribing: { line: "thinking", voice: "thinking" },
  thinking: { line: "thinking", voice: "thinking" },
  speaking: { line: "speaking", voice: "speaking" },
  error: { line: "error", voice: "error" },
};

/** Presence's frame state: an error during a call is its reconnecting (no signal, the call's clock runs on). */
export const presenceState = (state: VoiceBarState, live: boolean | undefined) =>
  state === "error" && live ? { line: "error", voice: "reconnecting" } : PRESENCE_STATE[state];

/** The ASCII display's motion behind each info state's plate (the user, 15 Nov: one system, a motion each). */
export const INFO_MOTION: Partial<Record<Note["kind"], "wave" | "scan" | "pulse">> = {
  connecting: "wave",
  loading: "scan",
  models: "scan",
  reconnecting: "pulse",
  holding: "pulse",
};

/** All the models' bytes so far against all their sizes, for the connecting line's fill; null while unknown. */
export function downloadFill(models: ReadonlyArray<VoiceBarModel> | null | undefined) {
  let loaded = 0;
  let total = 0;
  for (const model of models ?? []) {
    loaded += model.loaded;
    total += model.total;
  }
  return total > 0 ? loaded / total : null;
}
