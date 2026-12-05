// The call's two living things, drawn as text: Character A (the brand mark turning in 3D, the page
// loader's maths in extras/asciiLogo.ts) and the voice wave (a symmetric band of # ! . - glyphs).
// Both draw at 25 frames a second at most and stop while the page is hidden; reduced motion draws
// still frames. Plain DOM, no React: each writes one text node per frame.
import { LOGO, logoText } from "../../extras/asciiLogo";
import type { VoiceBarAnalysis } from "../../VoiceBar";

const TAU = Math.PI * 2;
/** How quickly the mark settles at its still angle once lalala listens (ms to cover ~63%). */
const SETTLE_MS = 220;
/** Close enough to the still angle to stop drawing. */
const SETTLED = 0.003;

export type CharacterMode = "spin" | "rest" | "glitch";

export type Driver = {
  /** Something it reads changed (a new mode, the page shown again): draw again if it stopped. */
  readonly wake: () => void;
  readonly stop: () => void;
};

const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Character A in `target`: turns while lalala speaks, thinks or connects; eases to the still angle
 * and stops drawing while it listens; turns torn up (rows slipped sideways, glyphs corrupted) on an
 * error. `mode` is read each frame.
 */
export function runCharacter(target: HTMLElement, mode: () => CharacterMode): Driver {
  let angle = LOGO.rest;
  let frame = 0;
  let last = 0;
  let drawnAt = -Infinity;
  let seed = 1;
  let stopped = false;

  const draw = (now: CharacterMode) => {
    target.textContent = logoText(angle, now === "glitch" ? seed++ : null);
    target.dataset.mode = now;
  };
  const tick = (time: number) => {
    frame = 0;
    if (stopped || document.hidden) {
      last = 0;
      return;
    }
    if (time - drawnAt < LOGO.frameMs) {
      frame = requestAnimationFrame(tick);
      return;
    }
    const now = mode();
    const dt = last === 0 ? LOGO.frameMs : Math.min(200, time - last);
    last = time;
    drawnAt = time;
    if (now === "rest") {
      const still = LOGO.rest + TAU * Math.round((angle - LOGO.rest) / TAU);
      const left = still - angle;
      if (Math.abs(left) < SETTLED) {
        // At rest: the last frame stays, nothing draws until the mode changes.
        angle = still;
        draw(now);
        last = 0;
        return;
      }
      angle += left * Math.min(1, dt / SETTLE_MS);
    } else {
      angle += LOGO.spin * dt * (now === "glitch" ? 0.5 : 1);
    }
    draw(now);
    frame = requestAnimationFrame(tick);
  };
  const wake = () => {
    if (stopped) return;
    if (reducedMotion()) {
      // Still frames: the rest angle, torn up on an error.
      const now = mode();
      angle = LOGO.rest;
      target.textContent = logoText(angle, now === "glitch" ? 7 : null);
      target.dataset.mode = now;
      return;
    }
    if (frame === 0 && !document.hidden) frame = requestAnimationFrame(tick);
  };
  const onVisibility = () => wake();
  document.addEventListener("visibilitychange", onVisibility);
  target.textContent = logoText(angle, null);
  target.dataset.mode = mode();
  wake();
  return {
    wake,
    stop() {
      stopped = true;
      cancelAnimationFrame(frame);
      frame = 0;
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}

/** One frame of the wave: `amp[x]` is column x's half-height in rows (0 = the flat centre line). */
export function waveText(amp: ArrayLike<number>, rows: number): string {
  const half = (rows - 1) / 2;
  let text = "";
  for (let r = 0; r < rows; r++) {
    const d = Math.abs(r - half);
    for (let x = 0; x < amp.length; x++) {
      const a = amp[x]!;
      text +=
        d < 0.5 ? (a > 0.4 ? "#" : "-") : d <= a - 0.6 ? "#" : d <= a ? "!" : d <= a + 0.7 ? "." : " ";
    }
    if (r < rows - 1) text += "\n";
  }
  return text;
}

// The spectrum's bins the wave spreads over, centre to edge: voice lives below ~4 kHz.
const LOW_BIN = 2;
const HIGH_BIN = 170;
// A bin's byte (0..255, the analyser's -100..-30 dB) from the room's floor to a close voice.
const FLOOR = 0.32;
const FULL = 0.82;
const RISE = 0.6;
const FALL = 0.8;
// Not live: poll this often for the call coming back, without drawing.
const IDLE_MS = 250;

/**
 * The voice wave in `target`, `cols` × `rows` glyphs, from the call's analysis (the reply's spectrum
 * while it speaks, the microphone's otherwise): low frequencies in the middle, mirrored to both
 * edges and above and below the centre line, so it reads as one symmetric band.
 */
export function runWave(
  target: HTMLElement,
  cols: number,
  rows: number,
  read: () => VoiceBarAnalysis | null,
): Driver {
  const amp = new Float32Array(cols);
  const half = (rows - 1) / 2;
  const centre = (cols - 1) / 2;
  // Each column's bin and its taper toward the edges.
  const bins = new Uint16Array(cols);
  const taper = new Float32Array(cols);
  for (let x = 0; x < cols; x++) {
    const t = centre === 0 ? 0 : Math.abs(x - centre) / centre;
    bins[x] = Math.round(LOW_BIN + t ** 1.6 * (HIGH_BIN - LOW_BIN));
    taper[x] = Math.sin(Math.PI * (0.04 + 0.92 * (x / Math.max(1, cols - 1)))) ** 0.45;
  }
  let frame = 0;
  let idle = 0;
  let drawnAt = -Infinity;
  let flat = false;
  let stopped = false;

  const step = (analysis: VoiceBarAnalysis | null) => {
    const levels = analysis?.levels;
    const speaking = (levels?.output ?? 0) > Math.max(0.02, (levels?.input ?? 0) * 0.8);
    const spectrum = speaking ? analysis?.spectrum?.output : analysis?.spectrum?.input;
    const level = speaking ? (levels?.output ?? 0) : (levels?.input ?? 0);
    const gain = Math.min(1, 0.35 + level * 2);
    let moving = false;
    for (let x = 0; x < cols; x++) {
      let want = 0;
      if (spectrum) {
        const b = bins[x]!;
        const v = ((spectrum[b] ?? 0) + (spectrum[b + 1] ?? 0) + (spectrum[b + 2] ?? 0)) / (3 * 255);
        want = half * Math.max(0, Math.min(1, (v - FLOOR) / (FULL - FLOOR))) * gain * taper[x]!;
      }
      const was = amp[x]!;
      const next = want > was ? was + (want - was) * RISE : was * FALL;
      amp[x] = next < 0.05 ? 0 : next;
      if (amp[x]! > 0) moving = true;
    }
    return moving;
  };
  const draw = () => {
    target.textContent = waveText(amp, rows);
  };
  const tick = (time: number) => {
    frame = 0;
    if (stopped || document.hidden) return;
    if (time - drawnAt < LOGO.frameMs) {
      frame = requestAnimationFrame(tick);
      return;
    }
    drawnAt = time;
    const analysis = read();
    const moving = step(analysis);
    if (moving || !flat) draw();
    flat = !moving;
    if (analysis === null && !moving) {
      // Nothing live: check back now and then instead of every frame.
      idle = window.setTimeout(wake, IDLE_MS);
      return;
    }
    frame = requestAnimationFrame(tick);
  };
  function wake() {
    idle = 0;
    if (stopped || frame !== 0 || document.hidden) return;
    if (reducedMotion()) {
      step(read());
      draw();
      idle = window.setTimeout(wake, 1_000);
      return;
    }
    frame = requestAnimationFrame(tick);
  }
  const onVisibility = () => {
    window.clearTimeout(idle);
    wake();
  };
  document.addEventListener("visibilitychange", onVisibility);
  draw();
  wake();
  return {
    wake: onVisibility,
    stop() {
      stopped = true;
      cancelAnimationFrame(frame);
      window.clearTimeout(idle);
      frame = 0;
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
