/** Precomputed flat 32×32 mark as one SVG path of pixel runs (crisp at any size, no runtime scan). */
const MARK_PATH =
  "M9 0h23v1h-23zM8 1h24v1h-24zM7 2h25v1h-25zM6 3h26v1h-26zM5 4h6v1h-6zM28 4h4v1h-4zM4 5h6v1h-6zM28 5h4v1h-4zM3 6h6v1h-6zM28 6h4v1h-4zM2 7h6v1h-6zM28 7h4v1h-4zM1 8h6v1h-6zM28 8h4v1h-4zM0 9h6v1h-6zM28 9h4v1h-4zM0 10h5v1h-5zM28 10h4v1h-4zM0 11h4v1h-4zM28 11h4v1h-4zM0 12h4v1h-4zM28 12h4v1h-4zM0 13h4v1h-4zM28 13h4v1h-4zM0 14h4v1h-4zM16 14h6v1h-6zM28 14h4v1h-4zM0 15h4v1h-4zM15 15h7v1h-7zM28 15h4v1h-4zM0 16h4v1h-4zM14 16h8v1h-8zM28 16h4v1h-4zM0 17h4v1h-4zM14 17h8v1h-8zM28 17h4v1h-4zM0 18h4v1h-4zM14 18h8v1h-8zM28 18h4v1h-4zM0 19h4v1h-4zM14 19h8v1h-8zM28 19h4v1h-4zM0 20h4v1h-4zM14 20h7v1h-7zM28 20h4v1h-4zM0 21h4v1h-4zM14 21h6v1h-6zM27 21h5v1h-5zM0 22h4v1h-4zM26 22h6v1h-6zM0 23h4v1h-4zM25 23h6v1h-6zM0 24h4v1h-4zM24 24h6v1h-6zM0 25h4v1h-4zM23 25h6v1h-6zM0 26h4v1h-4zM22 26h6v1h-6zM0 27h4v1h-4zM21 27h6v1h-6zM0 28h26v1h-26zM0 29h25v1h-25zM0 30h24v1h-24zM0 31h23v1h-23z";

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
