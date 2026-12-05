// Full-screen picture viewer, loaded only when a thumbnail is tapped.
import { useEffect, useState } from "react";

import type { ChatAttachmentRef } from "../../t3/contracts";
import { Icon } from "./Icon";
import { chatThumbUrl } from "./imageCache";
import "./lightbox.css";

export default function Lightbox({
  attachment,
  onClose,
}: {
  readonly attachment: ChatAttachmentRef;
  readonly onClose: () => void;
}) {
  const thumb = chatThumbUrl(attachment.url);
  const [src, setSrc] = useState(thumb);

  // Start immediately with the cached thumbnail, then upgrade to full resolution once decoded.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- preloads full-resolution image outside React
  useEffect(() => {
    setSrc(thumb);
    if (thumb === attachment.url) return;
    let cancelled = false;
    const full = new Image();
    full.decoding = "async";
    full.src = attachment.url;
    const ready = () => {
      if (!cancelled) setSrc(attachment.url);
    };
    if (typeof full.decode === "function") full.decode().then(ready, ready);
    else {
      full.onload = ready;
      full.onerror = ready;
    }
    return () => {
      cancelled = true;
    };
  }, [attachment.url, thumb]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape closes it (a document listener)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="v3-lightbox" role="dialog" aria-label="Picture" data-v3-lightbox="" onClick={onClose}>
      <img src={src} alt="" decoding="async" fetchPriority="high" />
      <button type="button" aria-label="Close" title="Close" data-cut="" onClick={onClose}>
        <Icon name="x" />
      </button>
    </div>
  );
}
