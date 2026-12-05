// The call's character, drawn as text: Character A, the brand mark turning in true 3D (the page
// loader's maths in extras/asciiLogo.ts). Spins slowly in every state, draws at 25 frames a second
// at most, and stops while the page is hidden; reduced motion draws still frames. Plain DOM, no
// React: one text node per frame.
import { LOGO, logoText } from "../../extras/asciiLogo";

/** Slow continuous 3D turn rate while listening/resting (rad/ms, ~11.6 s per revolution). */
const IDLE_SPIN = LOGO.spin * 0.45;
/** Slightly brisker 3D turn rate while speaking, thinking, or connecting. */
const ACTIVE_SPIN = LOGO.spin * 0.75;
/** Torn glitch turn rate on error/reconnecting. */
const GLITCH_SPIN = LOGO.spin * 0.5;

export type CharacterMode = "spin" | "rest" | "glitch";

export type Driver = {
  /** Something it reads changed (a new mode, the page shown again): draw again if it stopped. */
  readonly wake: () => void;
  readonly stop: () => void;
};

const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Character A in `target`: continuously turns in true 3D across every state (slowly while listening,
 * slightly brisker while thinking/speaking, torn up on error), pausing whenever the page is hidden.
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
    const rate = now === "glitch" ? GLITCH_SPIN : now === "spin" ? ACTIVE_SPIN : IDLE_SPIN;
    angle += rate * dt;
    draw(now);
    frame = requestAnimationFrame(tick);
  };
  const wake = () => {
    if (stopped) return;
    if (reducedMotion()) {
      const now = mode();
      angle = LOGO.rest;
      target.textContent = logoText(angle, now === "glitch" ? 7 : null);
      target.dataset.mode = now;
      return;
    }
    if (frame === 0 && !document.hidden) frame = requestAnimationFrame(tick);
  };
  const onVisibility = () => {
    if (document.hidden) {
      cancelAnimationFrame(frame);
      frame = 0;
      last = 0;
    } else {
      wake();
    }
  };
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
