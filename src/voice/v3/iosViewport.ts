// Keeps the fixed v3 shell aligned with the visual viewport when an iOS software keyboard opens.
// iOS Safari ignores `interactive-widget=resizes-content`, leaving `100dvh` at full height while
// `visualViewport.height` shrinks and `visualViewport.offsetTop` shifts. Coalesces all updates to
// one animation frame and writes only CSS variables / data attributes (zero React renders).

export type IosViewportSample = {
  readonly innerHeight: number;
  readonly visualHeight: number;
  readonly visualOffsetTop: number;
  readonly scale: number;
};

export type IosViewportState = {
  readonly keyboardOpen: boolean;
  readonly heightPx: number | null;
  readonly offsetTopPx: number;
};

/** Keyboard height threshold (px) that separates a real software keyboard from browser chrome bars. */
export const KEYBOARD_THRESHOLD_PX = 100;

/** Pure calculation of v3 shell height/offset from a visualViewport sample. */
export function computeIosViewportState(sample: IosViewportSample): IosViewportState {
  if (!Number.isFinite(sample.innerHeight) || !Number.isFinite(sample.visualHeight) || sample.visualHeight <= 0) {
    return { keyboardOpen: false, heightPx: null, offsetTopPx: 0 };
  }
  // Never fight user pinch-zoom.
  if (Number.isFinite(sample.scale) && sample.scale > 1.02) {
    return { keyboardOpen: false, heightPx: null, offsetTopPx: 0 };
  }
  const delta = sample.innerHeight - sample.visualHeight;
  if (delta <= KEYBOARD_THRESHOLD_PX) {
    return { keyboardOpen: false, heightPx: null, offsetTopPx: 0 };
  }
  const heightPx = Math.max(180, Math.round(sample.visualHeight));
  const offsetTopPx = Number.isFinite(sample.visualOffsetTop) && sample.visualOffsetTop > 0.5 ? Math.round(sample.visualOffsetTop) : 0;
  return { keyboardOpen: true, heightPx, offsetTopPx };
}

/**
 * Binds `window.visualViewport` resize/scroll listeners to `root` (`[data-v3]`), setting `--v3-vh`,
 * `data-kbd-open`, and GPU-composited `translate3d` offset only while a software keyboard is open.
 * Returns the cleanup function.
 */
export function bindIosViewport(root: HTMLElement): () => void {
  const vv = window.visualViewport;
  if (!vv) return () => {};

  let raf = 0;
  let lastOpen = false;
  let lastHeight: number | null = null;
  let lastOffset = 0;

  const apply = () => {
    raf = 0;
    const next = computeIosViewportState({
      innerHeight: window.innerHeight,
      visualHeight: vv.height,
      visualOffsetTop: vv.offsetTop,
      scale: vv.scale,
    });

    if (next.keyboardOpen) {
      if (next.heightPx !== lastHeight) {
        lastHeight = next.heightPx;
        root.style.setProperty("--v3-vh", `${next.heightPx}px`);
      }
      if (next.offsetTopPx !== lastOffset) {
        lastOffset = next.offsetTopPx;
        root.style.transform = next.offsetTopPx > 0 ? `translate3d(0, ${next.offsetTopPx}px, 0)` : "";
      }
      if (!lastOpen) {
        lastOpen = true;
        root.toggleAttribute("data-kbd-open", true);
      }
      return;
    }

    if (lastOpen || lastHeight !== null || lastOffset !== 0) {
      lastOpen = false;
      lastHeight = null;
      lastOffset = 0;
      root.style.removeProperty("--v3-vh");
      root.style.transform = "";
      root.toggleAttribute("data-kbd-open", false);
      // iOS Safari can leave the layout viewport slightly scrolled after dismissing the keyboard.
      if (window.scrollY !== 0 || window.scrollX !== 0) {
        window.scrollTo(0, 0);
      }
    }
  };

  const schedule = () => {
    if (raf !== 0) return;
    raf = window.requestAnimationFrame(apply);
  };

  vv.addEventListener("resize", schedule, { passive: true });
  vv.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("orientationchange", schedule, { passive: true });
  apply();

  return () => {
    if (raf !== 0) window.cancelAnimationFrame(raf);
    vv.removeEventListener("resize", schedule);
    vv.removeEventListener("scroll", schedule);
    window.removeEventListener("orientationchange", schedule);
    root.style.removeProperty("--v3-vh");
    root.style.transform = "";
    root.toggleAttribute("data-kbd-open", false);
  };
}
