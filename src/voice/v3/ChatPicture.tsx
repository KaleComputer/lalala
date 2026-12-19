import { useEffect, useState } from "react";

import { IMAGE_RETRY_MS, retryImageUrl } from "../mediaRoute";
import { voiceLog } from "../voiceLog";

/**
 * A picture in the chat (a reply's markdown image, or one the brain sent by command) that tries
 * again when it fails to load, instead of staying a broken "?" for good. On 19 Dec the journal
 * picture (2400 × 3745, 1 MB) reached Tim's iPhone just as the tab reloaded: the new page never
 * asked the server again and showed a broken picture an hour later. A failed picture waits 1, 3,
 * 10, then 30 s between tries, and tries again whenever the page comes back into view.
 */
export function ChatPicture({ src, alt, title }: { src: string; alt: string; title?: string }) {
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
    <a className="v3-md-pic" href={src} target="_blank" rel="noopener noreferrer" draggable={false} data-v3-link="">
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
    </a>
  );
}
