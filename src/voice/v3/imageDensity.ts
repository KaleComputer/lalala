// How many of a picture's pixels make one CSS pixel. A Mac or iPhone retina screenshot is saved at
// twice its on-screen size and says so in its PNG pHYs chunk (144 dpi, against the web's 72), so the
// chat draws it at the size it had on screen, not doubled (Tim, 18 Dec: a 782 × 387 screenshot
// filled the whole chat width, blurry).

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const INCHES_PER_METER = 0.0254;
const CSS_DPI = 72;
/** pHYs sits before the pixels; a big colour profile ahead of it still fits in this. */
const HEADER_BYTES = 256 * 1024;

/**
 * A PNG's pixel density from its pHYs chunk: 2 for a retina screenshot (144 dpi), 3 for a 216 dpi
 * one, 1 when it is not a PNG, says nothing, or says something odd (a 300 dpi print export is not
 * drawn at a third of its size).
 */
export function pngPixelDensity(bytes: Uint8Array): number {
  if (bytes.length < 8 || PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)) return 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(bytes[offset + 4]!, bytes[offset + 5]!, bytes[offset + 6]!, bytes[offset + 7]!);
    if (type === "IDAT" || type === "IEND") return 1;
    if (type === "pHYs") {
      if (length !== 9 || offset + 17 > bytes.length) return 1;
      const x = view.getUint32(offset + 8);
      const y = view.getUint32(offset + 12);
      const unitIsMeter = bytes[offset + 16] === 1;
      if (!unitIsMeter || x === 0 || x !== y) return 1;
      const density = (x * INCHES_PER_METER) / CSS_DPI;
      const whole = Math.round(density);
      return whole >= 2 && whole <= 3 && Math.abs(density - whole) < 0.05 ? whole : 1;
    }
    offset += 12 + length;
  }
  return 1;
}

/** A picture file's pixel density (see pngPixelDensity); 1 when it cannot be read. */
export async function readImageDensity(blob: Blob): Promise<number> {
  try {
    return pngPixelDensity(new Uint8Array(await blob.slice(0, HEADER_BYTES).arrayBuffer()));
  } catch {
    return 1;
  }
}
