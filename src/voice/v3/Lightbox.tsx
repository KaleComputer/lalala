// Full-screen picture viewer, loaded only when a thumbnail is tapped. Several pictures (one
// message's, or the composer's) flip with the arrows, the arrow keys or a swipe.
import { useEffect, useRef, useState } from "react";

import type { ChatAttachmentRef } from "../../t3/contracts";
import { Icon } from "./Icon";
import { chatThumbUrl } from "./imageCache";
import "./lightbox.css";

export type LightboxPictures = {
  readonly pictures: ReadonlyArray<ChatAttachmentRef>;
  readonly index: number;
};

export default function Lightbox({
  pictures,
  index: start,
  onClose,
}: LightboxPictures & { readonly onClose: () => void }) {
  const [index, setIndex] = useState(() => Math.min(Math.max(0, start), pictures.length - 1));
  const attachment = pictures[index] ?? pictures[0];
  const url = attachment?.url ?? "";
  const thumb = chatThumbUrl(url);
  const [src, setSrc] = useState(thumb);
  const many = pictures.length > 1;
  const flip = (step: number) => setIndex((at) => (at + step + pictures.length) % pictures.length);

  // Start immediately with the cached thumbnail, then upgrade to full resolution once decoded.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- preloads full-resolution image outside React
  useEffect(() => {
    setSrc(thumb);
    if (thumb === url) return;
    let cancelled = false;
    const full = new Image();
    full.decoding = "async";
    full.src = url;
    const ready = () => {
      if (!cancelled) setSrc(url);
    };
    if (typeof full.decode === "function") full.decode().then(ready, ready);
    else {
      full.onload = ready;
      full.onerror = ready;
    }
    return () => {
      cancelled = true;
    };
  }, [url, thumb]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape closes it, the arrow keys flip (a document listener)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } else if (pictures.length > 1 && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        event.stopPropagation();
        setIndex((at) => (at + (event.key === "ArrowLeft" ? -1 : 1) + pictures.length) % pictures.length);
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose, pictures.length]);

  // A sideways swipe on a phone flips too.
  const swipeRef = useRef<{ x: number; y: number } | null>(null);
  const swipedRef = useRef(false);

  if (attachment === undefined) return null;
  return (
    <div
      className="v3-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="Picture"
      data-v3-lightbox=""
      onClick={() => {
        if (swipedRef.current) swipedRef.current = false;
        else onClose();
      }}
      onPointerDown={(event) => {
        swipeRef.current = { x: event.clientX, y: event.clientY };
      }}
      onPointerUp={(event) => {
        const from = swipeRef.current;
        swipeRef.current = null;
        if (!many || from === null || event.pointerType === "mouse") return;
        const dx = event.clientX - from.x;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(event.clientY - from.y) * 1.5) {
          swipedRef.current = true;
          flip(dx < 0 ? 1 : -1);
        }
      }}
    >
      <img
        key={url}
        src={src}
        alt=""
        decoding="async"
        fetchPriority="high"
        draggable={false}
        onClick={(event) => {
          swipedRef.current = false;
          event.stopPropagation();
        }}
      />
      <button
        type="button"
        className="v3-lightbox-close"
        aria-label="Close"
        title="Close"
        data-cut=""
        onClick={(event) => {
          event.stopPropagation();
          onClose();
        }}
      >
        <Icon name="x" />
      </button>
      {many ? (
        <>
          <button
            type="button"
            className="v3-lightbox-flip"
            data-side="prev"
            aria-label="Previous picture"
            title="Previous picture"
            data-cut=""
            onClick={(event) => {
              event.stopPropagation();
              flip(-1);
            }}
          >
            <Icon name="arrow-left" />
          </button>
          <button
            type="button"
            className="v3-lightbox-flip"
            data-side="next"
            aria-label="Next picture"
            title="Next picture"
            data-cut=""
            onClick={(event) => {
              event.stopPropagation();
              flip(1);
            }}
          >
            <Icon name="arrow-left" />
          </button>
          <span className="v3-lightbox-count" aria-live="polite">
            {index + 1} / {pictures.length}
          </span>
        </>
      ) : null}
    </div>
  );
}
