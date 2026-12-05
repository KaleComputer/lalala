// The app's host (src/main.tsx): lalala v3, chat first (src/voice/v3). The chat is all the first
// load brings; the canvas, the settings and the call's speech code load when they are first used.
import "../storageMigration";
import "../voice/callGuard";
// The look (`data-lala-look` on <html>) before the first paint, so v3 is dressed in it at once.
import "../voice/extras/look";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { installAdapters } from "../voice/adapters";
import { serverStorage } from "../voice/adapters/storage/server";
import { StreamerFilter } from "../voice/streamerMode";
import { V3App } from "../voice/v3/V3App";
import { setVoiceOpen } from "../voice/voiceOpen";

// The user's own brain rules, appended to the brief (brief.ts); a glob, so a missing file is fine.
globalThis.__lalalaUserRules = Object.values(
  import.meta.glob<string>("../voice/brain.user.md", { query: "?raw", import: "default", eager: true }),
)[0];
// Their every-turn rules, at the end of each message (brief.ts's turnRulesTag); missing is fine too.
globalThis.__lalalaTurnRules = Object.values(
  import.meta.glob<string>("../voice/brain.turn.md", { query: "?raw", import: "default", eager: true }),
)[0];

// The app keeps layout and settings on its server; lalala.talk installs the browser adapters.
installAdapters({
  storage: serverStorage,
  readFile: (relativePath) =>
    fetch(`/__lalala/brain-file?path=${encodeURIComponent(relativePath)}`, { cache: "no-store" }).then(
      (response) => (response.ok ? response.text() : null),
    ),
});

// The voice is always there (the canvas's cards read this).
setVoiceOpen(true);

// The brain's bridge to the page's ui-sdk controls (the canvas's cards, the settings), once the chat
// is up: the chat has none of its own, and the Canvas and Settings load it before theirs mount.
const loadUiBridge = () => void import("../voice/uiBridge");
if (typeof requestIdleCallback === "function") requestIdleCallback(loadUiBridge, { timeout: 3_000 });
else window.setTimeout(loadUiBridge, 1_000);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <V3App />
    <StreamerFilter />
  </StrictMode>,
);
