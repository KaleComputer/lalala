// lalala.talk's host (src/main.tsx): lalala v3, the same app as the local one (src/app/main.tsx),
// with the browser's adapters: layout and settings in this browser, the chat and the call through
// the visitor's own T3 Code, paired from the tab (Settings → Connection). No server routes.
// First: the adapters must be in place before the bridge and the stores load.
import "./adapters";
import "../storageMigration";
// The look (`data-lala-look` on <html>) before the first paint, so v3 is dressed in it at once.
import "../voice/extras/look";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { StreamerFilter } from "../voice/streamerMode";
import { ErrorBoundary } from "../voice/v3/ErrorBoundary";
import { V3App } from "../voice/v3/V3App";
import { openVoiceSettings } from "../voice/settingsOpen";
import { setVoiceOpen } from "../voice/voiceOpen";
import { pairWithT3Desktop } from "./t3Desktop";

// The old /connect page sends visitors here (/?connect): the settings open at Connection.
if (new URLSearchParams(location.search).has("connect")) {
  history.replaceState(null, "", "/");
  openVoiceSettings("Connection");
}

// Running as T3 Code's own window (View → Use Custom Frontend…): paired with it already.
void pairWithT3Desktop();

// The voice is always there (the canvas's cards read this).
setVoiceOpen(true);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary what="lalala" full>
      <V3App />
      <StreamerFilter />
    </ErrorBoundary>
  </StrictMode>,
);
