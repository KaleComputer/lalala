// The user's own voice in the call: embers (Tim, 9 Dec: "no line / waveform for the listening state,
// never. The states must be visually different so you directly see we're in a different status ...
// sparkles moving from the bottom to the top, fade in and then fade out, like the small embers that fly
// into the sky from a campfire. But very subtle."). One overlay canvas over the call's room: while he
// talks, a few small yellow embers rise from below the room's middle, sway a little, fade in, cool to amber
// and fade out. How many and how fast follow his microphone's level. The moment he stops they all fade
// within a quarter second (Tim, 9 Dec: "fade away faster so I see I'm not speaking. Also too many dots"),
// so the room shows he's quiet. No line, no ring: her reply keeps the only wave; the yellow glow under them
// (VoiceRoom's .lalala-voice) still pulses with his level.
// Calmer (Tim, 11 Dec: "this particle stuff is too annoying. It's too intense for the simple feature"):
// a handful of small, faint, slow embers at most, and no loop at all unless he is being heard: the call
// wakes it when its state changes, it sleeps again once the last ember is gone.
import type { VoiceBarAnalysis } from "../../voiceRoomState";

type Source = () => { readonly hearing: boolean; readonly analysis: VoiceBarAnalysis | null };

const QUIET_DB = -50;
const FULL_DB = -24;
const MAX = 10;
/** Embers a second: a few at a murmur, more when he is loud. */
const RATE_MIN = 1;
const RATE_MAX = 4;
/** He talks while his level is over this; held a moment so a syllable's dip doesn't count as a stop. */
const TALK_ON = 0.08;
const TALK_HOLD_MS = 180;
/** Once he stops, every ember fades out at this rate (1/s): gone in about a quarter second. */
const QUIET_FADE = 14;
const SPRITE = 24;

type Ember = {
  x: number;
  y: number;
  vy: number;
  sway: number;
  freq: number;
  phase: number;
  size: number;
  life: number;
  age: number;
  peak: number;
};

/** A soft dot, drawn once: a warm core in a yellow halo. */
function sprite(rgb: string, core: string): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = c.height = SPRITE;
  const g = c.getContext("2d")!;
  const r = SPRITE / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, `rgba(${core},1)`);
  grad.addColorStop(0.18, `rgba(${rgb},0.9)`);
  grad.addColorStop(0.45, `rgba(${rgb},0.25)`);
  grad.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, SPRITE, SPRITE);
  return c;
}

const rgbOf = (raw: string, fallback: string) => {
  const hex = /^#([0-9a-f]{6})$/i.exec(raw.trim())?.[1];
  if (!hex) return fallback;
  return `${parseInt(hex.slice(0, 2), 16)},${parseInt(hex.slice(2, 4), 16)},${parseInt(hex.slice(4, 6), 16)}`;
};

/** Starts drawing into `canvas`; returns its stop. */
export function startHearViz(
  canvas: HTMLCanvasElement,
  source: Source,
): { readonly stop: () => void; readonly wake: () => void } {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return { stop: () => {}, wake: () => {} };
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const embers: Ember[] = [];
  let hot = sprite("255,225,53", "255,248,214");
  let cool = sprite("255,150,60", "255,214,160");
  let W = 0;
  let H = 0;
  let dpr = 1;
  let level = 0;
  let owed = 0;
  let gate = 0;
  let talkedAt = -Infinity;
  let last = performance.now();
  let handle = 0;
  let stopped = false;

  const resize = () => {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    canvas.width = Math.max(1, Math.round(W * dpr));
    canvas.height = Math.max(1, Math.round(H * dpr));
    const css = getComputedStyle(canvas);
    hot = sprite(rgbOf(css.getPropertyValue("--v3-yellow"), "255,225,53"), "255,248,214");
    cool = sprite(rgbOf(css.getPropertyValue("--v3-ember"), "255,150,60"), "255,214,160");
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;

  function spawn(lv: number) {
    const spread = Math.min(W * 0.2, 240);
    embers.push({
      x: W / 2 + gauss() * spread,
      y: H - 6 - Math.random() * H * 0.18,
      vy: -(12 + 16 * lv + Math.random() * 10),
      sway: 3 + Math.random() * 6,
      freq: 0.3 + Math.random() * 0.5,
      phase: Math.random() * Math.PI * 2,
      size: 4 + Math.random() * 3 + lv * 2,
      life: 2.4 + Math.random() * 1.6,
      age: 0,
      peak: 0.2 + Math.random() * 0.18,
    });
  }

  const tick = () => {
    handle = 0;
    if (stopped || document.hidden) return;
    const now = performance.now();
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const { hearing, analysis } = source();
    const input = hearing ? (analysis?.levels.input ?? 0) : 0;
    const db = 20 * Math.log10(input / 3 + 1e-9);
    const to = hearing ? Math.min(1, Math.max(0, (db - QUIET_DB) / (FULL_DB - QUIET_DB))) : 0;
    level += (to - level) * (1 - Math.exp(-(to > level ? 10 : 6) * dt));
    if (hearing && to > TALK_ON) talkedAt = now;
    const talking = hearing && now - talkedAt < TALK_HOLD_MS;
    // All embers in at once with his voice, all out fast when he stops.
    gate += ((talking ? 1 : 0) - gate) * (1 - Math.exp(-(talking ? 20 : QUIET_FADE) * dt));
    if (!talking && gate < 0.02) embers.length = 0;

    if (!reduced && talking) {
      owed += (RATE_MIN + (RATE_MAX - RATE_MIN) * Math.pow(level, 1.4)) * dt;
      while (owed >= 1 && embers.length < MAX) {
        spawn(level);
        owed -= 1;
      }
      owed = Math.min(owed, 1);
    } else owed = 0;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = "lighter";
    for (const e of embers) {
      e.age += dt;
      e.vy *= 1 - 0.25 * dt; // the air slows them a little
      e.y += e.vy * dt;
      const t = e.age / e.life;
      const x = e.x + Math.sin(e.age * e.freq * Math.PI * 2 + e.phase) * e.sway * Math.min(1, t * 2);
      // In over the first quarter, out over the last half; no flicker.
      const env = Math.min(1, t / 0.25) * Math.min(1, (1 - t) / 0.5);
      const a = Math.max(0, env * e.peak * gate);
      const s = e.size * (1 - 0.35 * t);
      // It cools as it rises: yellow to amber.
      ctx.globalAlpha = a * (1 - t);
      ctx.drawImage(hot, x - s / 2, e.y - s / 2, s, s);
      ctx.globalAlpha = a * t;
      ctx.drawImage(cool, x - s / 2, e.y - s / 2, s, s);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    for (let i = embers.length - 1; i >= 0; i--) {
      const e = embers[i]!;
      if (e.age >= e.life || e.y < -SPRITE) embers.splice(i, 1);
    }

    // Asleep (no frame, no timer) unless he is heard or an ember is still fading; wake() starts it again.
    if (embers.length > 0 || hearing) handle = window.requestAnimationFrame(tick);
  };
  const wake = () => {
    if (stopped || handle !== 0 || document.hidden) return;
    last = performance.now();
    tick();
  };
  document.addEventListener("visibilitychange", wake);
  wake();
  return {
    stop: () => {
      stopped = true;
      document.removeEventListener("visibilitychange", wake);
      if (handle !== 0) window.cancelAnimationFrame(handle);
      handle = 0;
      ro.disconnect();
    },
    wake,
  };
}
