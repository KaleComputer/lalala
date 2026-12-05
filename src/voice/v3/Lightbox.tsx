// Full-screen picture viewer, loaded only when a thumbnail is tapped.
import { useEffect } from "react";

import type { ChatAttachmentRef } from "../../t3/contracts";
import { Icon } from "./Icon";
import "./lightbox.css";

export default function Lightbox({
  attachment,
  onClose,
}: {
  readonly attachment: ChatAttachmentRef;
  readonly onClose: () => void;
}) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape closes it (a document listener)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="v3-lightbox" role="dialog" aria-label="Picture" data-v3-lightbox="" onClick={onClose}>
      <img src={attachment.url} alt="" />
      <button type="button" aria-label="Close" data-cut="" onClick={onClose}>
        <Icon name="x" />
      </button>
    </div>
  );
}
