/**
 * The full picture's zoom and pan, the same as a canvas card's picture: pinch, the wheel or a trackpad
 * pinch and a double tap zoom it at that point, a drag moves a zoomed one, and it never leaves the
 * screen. At its fitted size a sideways swipe flips to the next picture. Native, non-passive
 * listeners that write the transform straight to the picture, so a gesture renders no React.
 */

type Point = { readonly x: number; readonly y: number };
type Drag =
  | { readonly kind: "one"; readonly from: Point; readonly t: Point; moved: boolean }
  | { readonly kind: "pinch"; readonly distance: number; readonly mid: Point; readonly z: number; readonly t: Point };
type SafariGestureEvent = Event & { readonly scale: number; readonly clientX: number; readonly clientY: number };

const MAX_ZOOM = 8;
const DOUBLE_TAP_ZOOM = 2;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 30;
const MOVE_PX = 8;
const SWIPE_PX = 48;

const wheelPixels = (event: WheelEvent) =>
  event.deltaMode === 1 ? event.deltaY * 16 : event.deltaMode === 2 ? event.deltaY * 400 : event.deltaY;

/** One axis: centered while the picture is smaller than the screen, else it covers it edge to edge. */
export function fitAxis(t: number, z: number, offset: number, size: number, screen: number): number {
  const scaled = z * size;
  if (scaled <= screen) return (screen - scaled) / 2 - offset;
  return Math.min(-offset, Math.max(screen - offset - scaled, t));
}

export function bindPictureZoom(
  stage: HTMLElement,
  { onClose, onSwipe }: { readonly onClose: () => void; readonly onSwipe: (step: 1 | -1) => void },
): () => void {
  let z = 1;
  let t: Point = { x: 0, y: 0 };
  let drag: Drag | null = null;
  let lastTap: { readonly at: Point; readonly time: number } | null = null;
  let tappedBeside = false;
  // False from a pinch until every finger is up: the last finger's way off the glass flips nothing.
  let swipes = true;
  let safariScale: number | null = null;
  let lastPointerType = "mouse";
  // The picture the zoom belongs to: a flip puts another <img> there, at its fitted size.
  let zoomed: HTMLImageElement | null = null;
  const pointers = new Map<number, Point>();

  const picture = (): HTMLImageElement | null => {
    const img = stage.querySelector("img");
    if (img !== zoomed) {
      zoomed = img;
      z = 1;
      t = { x: 0, y: 0 };
      lastTap = null;
      stage.removeAttribute("data-zoomed");
    }
    return img;
  };
  /** A screen point in the picture's own, untransformed box. */
  const local = (event: { readonly clientX: number; readonly clientY: number }, img: HTMLImageElement): Point => {
    const box = stage.getBoundingClientRect();
    return { x: event.clientX - box.left - img.offsetLeft, y: event.clientY - box.top - img.offsetTop };
  };
  const onPicture = (at: Point, img: HTMLImageElement) =>
    at.x >= t.x && at.y >= t.y && at.x <= t.x + z * img.offsetWidth && at.y <= t.y + z * img.offsetHeight;

  const apply = (img: HTMLImageElement) => {
    t =
      z === 1
        ? { x: 0, y: 0 }
        : {
            x: fitAxis(t.x, z, img.offsetLeft, img.offsetWidth, stage.clientWidth),
            y: fitAxis(t.y, z, img.offsetTop, img.offsetHeight, stage.clientHeight),
          };
    img.style.transform = z === 1 ? "" : `translate(${t.x}px, ${t.y}px) scale(${z})`;
    stage.toggleAttribute("data-zoomed", z > 1);
  };
  const clampZoom = (value: number) => Math.min(MAX_ZOOM, Math.max(1, value));
  const zoomAt = (at: Point, value: number, img: HTMLImageElement) => {
    const next = clampZoom(value);
    t = { x: at.x - ((at.x - t.x) * next) / z, y: at.y - ((at.y - t.y) * next) / z };
    z = next;
    apply(img);
  };
  const pair = () => {
    const [a, b] = [...pointers.values()];
    if (a === undefined || b === undefined) return null;
    return { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  };

  const down = (event: PointerEvent) => {
    event.stopPropagation();
    lastPointerType = event.pointerType;
    tappedBeside = false;
    const img = picture();
    if (img === null || (event.target as Element).closest("button")) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    try {
      stage.setPointerCapture(event.pointerId);
    } catch {
      // The pointer is already gone.
    }
    const at = local(event, img);
    pointers.set(event.pointerId, at);
    const both = pair();
    drag = both !== null ? { kind: "pinch", ...both, z, t } : { kind: "one", from: at, t, moved: false };
  };

  const move = (event: PointerEvent) => {
    event.stopPropagation();
    const img = picture();
    if (img === null || !pointers.has(event.pointerId)) return;
    const at = local(event, img);
    pointers.set(event.pointerId, at);
    if (drag?.kind === "pinch") {
      const both = pair();
      if (both === null) return;
      const next = clampZoom((drag.z * both.distance) / drag.distance);
      // The spot under the fingers' first midpoint follows their midpoint.
      t = {
        x: both.mid.x - ((drag.mid.x - drag.t.x) / drag.z) * next,
        y: both.mid.y - ((drag.mid.y - drag.t.y) / drag.z) * next,
      };
      z = next;
      apply(img);
    } else if (drag?.kind === "one") {
      const dx = at.x - drag.from.x;
      const dy = at.y - drag.from.y;
      if (!drag.moved && Math.hypot(dx, dy) < MOVE_PX) return;
      drag.moved = true;
      if (z === 1) return;
      t = { x: drag.t.x + dx, y: drag.t.y + dy };
      apply(img);
    }
  };

  const up = (event: PointerEvent) => {
    event.stopPropagation();
    const img = picture();
    if (!pointers.delete(event.pointerId) || img === null) return;
    const ended = drag;
    if (ended?.kind === "pinch") {
      // A finger left on the glass moves the picture on, and lifting it is neither a tap nor a swipe.
      const rest = [...pointers.values()][0];
      drag = rest === undefined ? null : { kind: "one", from: rest, t, moved: true };
      lastTap = null;
      swipes = rest === undefined;
      return;
    }
    drag = null;
    const swiping = swipes;
    if (pointers.size === 0) swipes = true;
    if (ended === null || event.type === "pointercancel") return;
    const at = local(event, img);
    if (ended.moved) {
      lastTap = null;
      const dx = at.x - ended.from.x;
      if (swiping && z === 1 && event.pointerType !== "mouse" && Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(at.y - ended.from.y) * 1.5)
        onSwipe(dx < 0 ? 1 : -1);
      return;
    }
    if (!onPicture(at, img)) {
      // Closed by the click that follows, so that click never lands on what is under the picture.
      tappedBeside = true;
      return;
    }
    const double =
      lastTap !== null &&
      event.timeStamp - lastTap.time < DOUBLE_TAP_MS &&
      Math.hypot(at.x - lastTap.at.x, at.y - lastTap.at.y) < DOUBLE_TAP_PX;
    lastTap = double ? null : { at, time: event.timeStamp };
    if (double) zoomAt(at, z > 1 ? 1 : DOUBLE_TAP_ZOOM, img);
  };
  const click = (event: MouseEvent) => {
    if (!tappedBeside || (event.target as Element).closest("button")) return;
    tappedBeside = false;
    onClose();
  };

  const wheel = (event: WheelEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const img = picture();
    if (img === null || (event.ctrlKey && safariScale !== null)) return;
    const delta = Math.max(-50, Math.min(50, wheelPixels(event)));
    // A trackpad pinch comes as ctrl + wheel in small steps; a mouse wheel's are larger.
    zoomAt(local(event, img), z * Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.004)), img);
  };

  // Safari: a Mac trackpad pinch is a gesture event; on a phone the pointers pinch. Never the page's zoom.
  const gestureStart = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    if (lastPointerType !== "touch") safariScale = 1;
  };
  const gestureChange = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    const img = picture();
    if (img === null || safariScale === null) return;
    const gesture = event as SafariGestureEvent;
    zoomAt(local(gesture, img), (z * gesture.scale) / safariScale, img);
    safariScale = gesture.scale;
  };
  const gestureEnd = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    safariScale = null;
  };

  // The screen turned, or the full picture came in after its thumbnail: still inside the screen.
  const refit = () => {
    const img = picture();
    if (img !== null) apply(img);
  };

  const bound = new AbortController();
  const { signal } = bound;
  stage.addEventListener("pointerdown", down, { signal });
  stage.addEventListener("pointermove", move, { signal });
  stage.addEventListener("pointerup", up, { signal });
  stage.addEventListener("pointercancel", up, { signal });
  stage.addEventListener("click", click, { signal });
  stage.addEventListener("wheel", wheel, { signal, passive: false });
  stage.addEventListener("gesturestart", gestureStart, { signal });
  stage.addEventListener("gesturechange", gestureChange, { signal });
  stage.addEventListener("gestureend", gestureEnd, { signal });
  stage.addEventListener("load", refit, { signal, capture: true });
  window.addEventListener("resize", refit, { signal });
  return () => bound.abort();
}
