// The call's character, drawn as text: Character A, the brand mark rendered once from the ASCII
// projector (extras/asciiLogo.ts) and spun continuously on the compositor via CSS transform, paused
// when the page is hidden. Only error/glitch states mutate text glyphs at a low cadence; reduced
// motion keeps still frames. Plain DOM, no React.
import { logoText } from "../../extras/asciiLogo";

/** Slight 3D turn for the base ASCII frame so bevel shading reads clearly as CSS rotates it. */
const BASE_ANGLE = 0.2;
/** Cadence (ms) for tearing glyphs during error/glitch states. */
const GLITCH_MS = 85;

let cachedBase: string | null = null;
const baseFrame = () => (cachedBase ??= logoText(BASE_ANGLE, null));

export type CharacterMode = "spin" | "rest" | "glitch";

export type Driver = {
  /** Something it reads changed (a new mode, the page shown again): sync state and glitch loop. */
  readonly wake: () => void;
  readonly stop: () => void;
};

const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Character A in `target`: draws the static ASCII mark once while CSS handles the continuous
 * compositor spin across every state, pausing when the tab is hidden (`data-hidden`). Tears up
 * glyphs only in `glitch` mode.
 */
export function runCharacter(target: HTMLElement, mode: () => CharacterMode): Driver {
  let timer = 0;
  let seed = 1;
  let stopped = false;

  const clearTimer = () => {
    if (timer === 0) return;
    window.clearInterval(timer);
    timer = 0;
  };

  const sync = () => {
    if (stopped) return;
    const hidden = document.hidden;
    target.toggleAttribute("data-hidden", hidden);
    const now = mode();
    target.dataset.mode = now;

    if (now !== "glitch") {
      clearTimer();
      const base = baseFrame();
      if (target.textContent !== base) target.textContent = base;
      return;
    }

    if (reducedMotion()) {
      clearTimer();
      target.textContent = logoText(BASE_ANGLE, 7);
      return;
    }

    if (hidden) {
      clearTimer();
      return;
    }

    if (timer === 0) {
      target.textContent = logoText(BASE_ANGLE, seed++);
      timer = window.setInterval(() => {
        if (stopped || document.hidden || mode() !== "glitch") {
          clearTimer();
          return;
        }
        target.textContent = logoText(BASE_ANGLE, seed++);
      }, GLITCH_MS);
    }
  };

  const onVisibility = () => sync();
  document.addEventListener("visibilitychange", onVisibility);
  sync();
  return {
    wake: sync,
    stop() {
      stopped = true;
      clearTimer();
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
