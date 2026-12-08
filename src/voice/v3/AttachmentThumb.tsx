import { useEffect, useState } from "react";

// The composer's picture preview is 52 px. Handing Chrome a full-size screenshot for it makes it
// resample the picture again on every repaint while you type, alternating smooth and sharp
// filtering, so the preview seems to fade in and out. A thumbnail made once at the shown size
// (times the screen's density) is drawn the same way every time.
const SIZE = 52;

export function AttachmentThumb({ file, url }: { readonly file: File; readonly url: string }) {
  const [thumb, setThumb] = useState<string | null>(null);
  useEffect(() => {
    if (typeof createImageBitmap !== "function") return;
    let cancelled = false;
    let made: string | null = null;
    void (async () => {
      try {
        const full = await createImageBitmap(file);
        const side = Math.round(SIZE * Math.min(3, window.devicePixelRatio || 1));
        // Cover-crop to a square, like the preview's object-fit.
        const crop = Math.min(full.width, full.height);
        const canvas = document.createElement("canvas");
        canvas.width = side;
        canvas.height = side;
        const context = canvas.getContext("2d");
        if (!context) return full.close();
        context.imageSmoothingQuality = "high";
        context.drawImage(full, (full.width - crop) / 2, (full.height - crop) / 2, crop, crop, 0, 0, side, side);
        full.close();
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
        if (!blob || cancelled) return;
        made = URL.createObjectURL(blob);
        setThumb(made);
      } catch {}
    })();
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [file]);
  return <img src={thumb ?? url} alt="" width={SIZE} height={SIZE} decoding="async" />;
}
