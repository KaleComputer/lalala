// The call's character, drawn as text: Character A, the brand mark in 3D (the page loader's maths in
// extras/asciiLogo.ts), held still at its resting angle. It never turns (Tim, 8 Dec): one frame per
// state, torn up on an error, no frame loop. Plain DOM, no React: one text node per state.
import { LOGO, logoText } from "../../extras/asciiLogo";

export type CharacterMode = "spin" | "rest" | "glitch";

export type Driver = {
  /** The mode it reads changed: draw its one frame again. */
  readonly wake: () => void;
  readonly stop: () => void;
};

/** A fixed tear, so an error's frame is one still picture too. */
const GLITCH_SEED = 7;

/** Character A in `target`: the mark at rest, redrawn only when its mode changes (clean or torn). */
export function runCharacter(target: HTMLElement, mode: () => CharacterMode): Driver {
  let stopped = false;
  let drawn: CharacterMode | null = null;
  const draw = () => {
    if (stopped) return;
    const now = mode();
    if (now === drawn) return;
    const torn = now === "glitch";
    if (drawn === null || torn !== (drawn === "glitch")) {
      target.textContent = logoText(LOGO.rest, torn ? GLITCH_SEED : null);
    }
    drawn = now;
    target.dataset.mode = now;
  };
  draw();
  return {
    wake: draw,
    stop() {
      stopped = true;
    },
  };
}
