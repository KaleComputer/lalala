// The settings sheet (the "…" menu's Settings, Models and connections, the model chip), loaded on its
// first open: the canvas's settings, with every look's tokens so it is dressed before the canvas loads.
// The brain's bridge before any control mounts, so it registers every one.
import "../uiBridge";
import "../../index.css";
import "../extras/looks/looks";
import { useState } from "react";

import { VoiceSettings } from "../VoiceSettings";

export default function SettingsSheet() {
  // The sheet hangs its own tab button here; v3 opens it from the menu, so the host stays hidden.
  const [host, setHost] = useState<HTMLSpanElement | null>(null);
  return (
    <span ref={setHost} hidden data-v3-settings-host="">
      {host !== null ? <VoiceSettings tabHost={host} /> : null}
    </span>
  );
}
