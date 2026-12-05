import { markPixel } from "../extras/asciiLogo";

/** The flat mark as one SVG path of pixel runs (crisp at any size, no canvas). */
const MARK_PATH = (() => {
  let path = "";
  for (let y = 0; y < 32; y += 1) {
    let x = 0;
    while (x < 32) {
      if (!markPixel(x, y)) {
        x += 1;
        continue;
      }
      const from = x;
      while (x < 32 && markPixel(x, y)) x += 1;
      path += `M${from} ${y}h${x - from}v1h${from - x}z`;
    }
  }
  return path;
})();

/** lalala's mark, in the current colour. */
export function Mark({ size = 22 }: { readonly size?: number }) {
  return (
    <svg
      className="v3-mark"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      <path d={MARK_PATH} fill="currentColor" />
    </svg>
  );
}
