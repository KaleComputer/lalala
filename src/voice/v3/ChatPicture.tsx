import { createContext, useContext, useEffect, useState } from "react";

import { IMAGE_RETRY_MS, retryImageUrl } from "../mediaRoute";
import { voiceLog } from "../voiceLog";
import type { LightboxPictures } from "./Lightbox";

/** Opens pictures in the chat's full view (Lightbox.tsx); Chat.tsx provides it. */
export const OpenPicturesContext = createContext<(pictures: LightboxPictures) => void>(() => {});

/** The message's pictures as they show now, opened at the tapped one: the others are a flip away. */
function messagePictures(tapped: HTMLElement): LightboxPictures {
  const message = tapped.closest("[data-v3-message]") ?? tapped;
  const images = [...message.querySelectorAll<HTMLImageElement>("[data-v3-md-img]")];
  return {
    pictures: images.map((img, at) => {
      const url = img.getAttribute("src") ?? "";
      return { id: `${at}:${url}`, type: "image", name: img.alt, mimeType: "image/*", sizeBytes: 0, url };
    }),
    index: Math.max(0, images.findIndex((img) => tapped.contains(img))),
  };
}

/**
 * A picture in the chat (a reply's markdown image, or one the brain sent by command) that tries
 * again when it fails to load, instead of staying a broken "?" for good. On 19 Dec the journal
 * picture (2400 × 3745, 1 MB) reached Tim's iPhone just as the tab reloaded: the new page never
 * asked the server again and showed a broken picture an hour later. A failed picture waits 1, 3,
 * 10, then 30 s between tries, and tries again whenever the page comes back into view. A tap opens
 * it in the chat's full view, to zoom and move around, never in a new tab (Tim, 27 Dec).
 */
export function ChatPicture({ src, alt, title }: { src: string; alt: string; title?: string }) {
  const openPictures = useContext(OpenPicturesContext);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setAttempt(0);
    setFailed(false);
  }, [src]);

  useEffect(() => {
    if (!failed) return;
    const retry = () => {
      setFailed(false);
      setAttempt((value) => value + 1);
    };
    const wait = IMAGE_RETRY_MS[Math.min(attempt, IMAGE_RETRY_MS.length - 1)]!;
    const timer = attempt < IMAGE_RETRY_MS.length ? window.setTimeout(retry, wait) : undefined;
    const onVisible = () => {
      if (document.visibilityState === "visible") retry();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [failed, attempt]);

  const current = retryImageUrl(src, attempt);
  return (
    <button
      type="button"
      className="v3-md-pic"
      aria-label={`Open the picture: ${alt}`}
      data-v3-md-pic=""
      onClick={(event) => {
        // A picture inside a link opens itself, not the link.
        event.preventDefault();
        openPictures(messagePictures(event.currentTarget));
      }}
    >
      <img
        key={current}
        src={current}
        alt={alt}
        title={title}
        loading="lazy"
        decoding="async"
        draggable={false}
        data-v3-md-img=""
        onLoad={() => {
          if (attempt > 0) voiceLog("system", "chat.picture.loaded", { attempt });
        }}
        onError={() => {
          voiceLog("system", "chat.picture.error", { attempt, file: src.split("%2F").pop()?.split("/").pop() ?? "" });
          setFailed(true);
        }}
      />
    </button>
  );
}
