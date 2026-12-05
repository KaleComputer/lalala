// The call's words and numbers, without React or the DOM (so Node's tests load it): its state in one
// word, the mark's mode for it, the clock, and the audio route the route button names.
import { HELD_TEXT, OFFLINE_TEXT } from "../voiceErrors";
import type { VoiceEngine } from "../voiceEngine";
import type { CharacterMode } from "./call/ascii";
import type { IconName } from "./Icon";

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
  | "OFFLINE"
  | "HOLDING"
  | "ERROR";

export function callState(engine: VoiceEngine): CallState {
  const { bar } = engine;
  if (bar.state === "error")
    return bar.reconnecting
      ? "RECONNECTING"
      : bar.message === OFFLINE_TEXT
        ? "OFFLINE"
        : bar.message === HELD_TEXT
          ? "HOLDING"
          : "ERROR";
  if (bar.paused) return "PAUSED";
  if (engine.starting || bar.state === "connecting" || engine.phase === "off") return "CONNECTING";
  if (bar.state === "speaking") return "SPEAKING";
  if (bar.state === "thinking" || bar.state === "transcribing") return "THINKING";
  if (engine.muted) return "MUTED";
  return bar.state === "hearing" ? "HEARING" : "LISTENING";
}

export const characterMode = (state: CallState): CharacterMode =>
  state === "ERROR" || state === "RECONNECTING" || state === "OFFLINE"
    ? "glitch"
    : state === "SPEAKING" || state === "THINKING" || state === "CONNECTING"
      ? "spin"
      : "rest";

const pad = (value: number) => String(value).padStart(2, "0");
export const callClock = (ms: number) =>
  `${pad(Math.floor(Math.max(0, ms) / 60_000))}:${pad(Math.floor(Math.max(0, ms) / 1000) % 60)}`;

// ── the audio route ──

export type Route = { readonly icon: IconName; readonly name: string };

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
