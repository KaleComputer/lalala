// The app's host (src/main.tsx): lalala v3, chat first (src/voice/v3). The chat is all the first
// load brings; the canvas, agents, settings and call code load only when they are first used.
import "../storageMigration";
// The look (`data-lala-look` on <html>) before the first paint, so v3 is dressed in it at once.
import "../voice/extras/look";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { installAdapters } from "../voice/adapters";
import { pairedHarness } from "../voice/adapters/harness/paired";
import { pairThisComputer } from "./pairThisComputer";
import { serverStorage } from "../voice/adapters/storage/server";
import { StreamerFilter } from "../voice/streamerMode";
import { ErrorBoundary } from "../voice/v3/ErrorBoundary";
import { V3App } from "../voice/v3/V3App";
import { setVoiceOpen } from "../voice/voiceOpen";

// Dev-only HMR call guard: never needed in production builds and never blocks first paint.
if (import.meta.hot) void import("../voice/callGuard");

// The user's own brain rules load lazily on the first send or call, never on chat's first paint.
let userRulesLoaded: Promise<unknown> | null = null;
globalThis.__lalalaLoadUserRules = () => (userRulesLoaded ??= import("./userRules"));

// The chat, the call, the agents and the brain's model go through the same harness as on
// lalala.talk: this tab, paired with T3 Code itself. Here it pairs with this computer's T3 on its
// own (./pairThisComputer.ts); Settings → Connection can pair another one. What lalala.talk does
// through T3's files and terminal stays with this computer's own server here: layout and settings,
// the brain's card files, the speech service, the away inbox and the topics.
const {
  readFile: _projectFile,
  writeFile: _writeProjectFile,
  run: _terminal,
  inbox: _inbox,
  topics: _topics,
  ...harness
} = pairedHarness;
installAdapters({
  storage: serverStorage,
  harness,
  readFile: (relativePath) =>
    fetch(`/__lalala/brain-file?path=${encodeURIComponent(relativePath)}`, { cache: "no-store" }).then(
      (response) => (response.ok ? response.text() : null),
    ),
});

// Paired with this computer's T3 Code from the first load, no Settings step.
void pairThisComputer();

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
