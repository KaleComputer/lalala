// The settings sheet (v3's top bar Settings), loaded on its first open: the canvas's settings with
// the pages both hosts share (src/voice/SettingsPages.tsx), with every look's tokens so it is
// dressed before the canvas loads.
// The brain's bridge before any control mounts, so it registers every one.
import "../uiBridge";
import "../../index.css";
import "../extras/looks/looks";
import { useState } from "react";

import { SharedSettings } from "../SettingsPages";

export default function SettingsSheet() {
  // The sheet hangs its own tab button here; v3 opens it from its top bar, so the host stays hidden.
  const [host, setHost] = useState<HTMLSpanElement | null>(null);
  return (
    <span ref={setHost} hidden data-v3-settings-host="">
      {host !== null ? <SharedSettings tabHost={host} /> : null}
    </span>
  );
}
