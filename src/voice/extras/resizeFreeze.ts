/**
 * A card being resized keeps its content's layout until the corner is let go (CanvasSurface).
 *
 * Reflowing a big card on every pointer move redraws all of it every frame. On a Mac whose GPU is
 * already busy (the speech models hold over a gigabyte of it) Chrome runs out of tile memory and
 * shows frames with the card's pixels missing: a light card flashed between its own white and the
 * dark canvas the whole time it was resized (Tim, 18 Dec, the 4000 px "Since we talked" card).
 *
 * So the card's frame follows the pointer, but its body keeps the size it had when the drag began:
 * nothing inside lays out or redraws again until the release, which reflows it once. The frame
 * clips the body on the right and bottom (shrinking, canvasSurface.css), and the strip a growing
 * frame uncovers takes the content's own background, so a light card stays light.
 */
export function freezeContent(card: HTMLElement): () => void {
  const body = card.querySelector<HTMLElement>(":scope > [data-lalala-card-body]");
  if (body === null) return () => {};
  const { offsetWidth: w, offsetHeight: h, offsetTop: top } = body;
  if (w === 0 || h === 0) return () => {};
  const fill = contentFill(body);
  const restore = [
    frozen(body, { flex: "none", width: `${w}px`, height: `${h}px` }),
    // Under the header the frame keeps its own colour.
    fill ? frozen(card, { backgroundImage: `linear-gradient(transparent ${top}px, ${fill} ${top}px)` }) : null,
  ];
  card.toggleAttribute("data-lalala-card-resizing", true);
  return () => {
    card.removeAttribute("data-lalala-card-resizing");
    for (const undo of restore) undo?.();
  };
}

type Styles = Partial<Record<"flex" | "width" | "height" | "backgroundImage", string>>;

/** Sets inline styles; the returned undo puts back only those still as set (anything set meanwhile stays). */
function frozen(element: HTMLElement, styles: Styles): () => void {
  const keys = Object.keys(styles) as (keyof Styles)[];
  const before = Object.fromEntries(keys.map((key) => [key, element.style[key]])) as Styles;
  Object.assign(element.style, styles);
  // As the browser wrote them back (a gradient's colours come back normalised).
  const set = Object.fromEntries(keys.map((key) => [key, element.style[key]])) as Styles;
  return () => {
    for (const key of keys) if (element.style[key] === set[key]) element.style[key] = before[key] ?? "";
  };
}

/** The content's own opaque background, when its first box fills the card's body (a "page" card). */
function contentFill(body: HTMLElement): string | null {
  let element = body.firstElementChild;
  for (let depth = 0; element instanceof HTMLElement && depth < 4; depth += 1) {
    if (element.offsetWidth < body.clientWidth * 0.8) return null;
    const color = getComputedStyle(element).backgroundColor;
    if (isOpaque(color)) return color;
    element = element.firstElementChild;
  }
  return null;
}

/** A computed colour: `rgb(…)` is opaque, `rgba(…, a)` and `…(… / a)` only at full alpha. */
export const isOpaque = (color: string) => {
  if (color === "" || color === "transparent") return false;
  const alpha = color.includes("/")
    ? /\/\s*([\d.]+%?)\s*\)$/.exec(color)?.[1]
    : color.startsWith("rgba(")
      ? /,\s*([\d.]+%?)\s*\)$/.exec(color)?.[1]
      : "1";
  if (alpha === undefined) return false;
  return alpha.endsWith("%") ? Number.parseFloat(alpha) >= 100 : Number(alpha) >= 1;
};
