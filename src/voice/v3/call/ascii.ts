// The call's character, drawn as text: Character A, the brand mark turning in 3D (the page loader's
// maths in extras/asciiLogo.ts). It draws at 25 frames a second at most and stops while the page is
// hidden; reduced motion draws still frames. Plain DOM, no React: one text node per frame. (The
// voice itself is the device bar's room, VoiceRoom.)
import { LOGO, logoText } from "../../extras/asciiLogo";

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
