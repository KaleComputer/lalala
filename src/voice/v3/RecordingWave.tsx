import { useEffect, useRef } from "react";

// One bar per this long; the strip scrolls smoothly a bar's step in that time, newest on the right.
const BAR_MS = 70;
const BAR_W = 2;
const BAR_GAP = 2;

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * The composer's recording: a red dot, the time so far and the mic's own waveform (its loudness every
 * BAR_MS, scrolling left), drawn on one canvas by one requestAnimationFrame loop that runs only while
 * `live` (the dot, the clock and the bars freeze while the words are written down). No React renders
 * per frame: the clock is written straight into its span. A tap anywhere on it is `onTap` (done).
 */
export function RecordingWave(props: {
  readonly level: (() => number) | null;
  readonly live: boolean;
  readonly label: string;
  readonly onTap: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const barsRef = useRef<number[]>([]);
  const startedRef = useRef(performance.now());
  const { level, live } = props;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the canvas's animation frame loop while recording
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || !live || level === null) return;
    let width = 0;
    let height = 0;
    let dpr = 1;
    const size = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    };
    size();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(size) : null;
    ro?.observe(canvas);
    const color = getComputedStyle(canvas).color;
    const bars = barsRef.current;
    const step = BAR_W + BAR_GAP;
    let peak = 0;
    let barAt = performance.now();
    let shownSecond = -1;
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      peak = Math.max(peak, level());
      while (now - barAt >= BAR_MS) {
        // Speech sits around 0.02-0.2 RMS: a square root spreads it over the strip's height.
        bars.push(Math.min(1, Math.sqrt(peak) * 1.8));
        peak = 0;
        barAt += BAR_MS;
      }
      const keep = Math.ceil(width / step) + 2;
      if (bars.length > keep) bars.splice(0, bars.length - keep);
      const second = Math.floor((now - startedRef.current) / 1000);
      if (second !== shownSecond && timeRef.current) {
        shownSecond = second;
        timeRef.current.textContent = clock(now - startedRef.current);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = color;
      const mid = height / 2;
      const shift = ((now - barAt) / BAR_MS) * step;
      for (let i = bars.length - 1, x = width - BAR_W - shift; i >= 0 && x > -BAR_W; i -= 1, x -= step) {
        const h = Math.max(2, bars[i]! * (height - 4));
        // Older bars fade toward the left edge, so the strip reads as time passing.
        ctx.globalAlpha = Math.min(1, 0.25 + (x / width) * 0.9);
        ctx.fillRect(x, mid - h / 2, BAR_W, h);
      }
      ctx.globalAlpha = 1;
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      ro?.disconnect();
    };
  }, [level, live]);

  return (
    <button
      type="button"
      className="v3-rec"
      data-v3-rec=""
      data-live={live ? "" : undefined}
      aria-label={props.label}
      title={props.label}
      onClick={props.onTap}
    >
      <i className="v3-rec-dot" aria-hidden="true" />
      <span ref={timeRef} className="v3-rec-time">
        0:00
      </span>
      <canvas ref={canvasRef} className="v3-rec-wave" aria-hidden="true" />
    </button>
  );
}
