// Whether the settings sheet is open, and at which section ("" for the top): anything can open it
// (the site's call button opens it at Connection, v3's "…" menu), even before the sheet's code
// (VoiceSettings.tsx) has loaded.
import { useSyncExternalStore } from "react";

import { isCallLive, isUpdateReady } from "./phoneUpdate";

let openAt: string | null = null;
const openListeners = new Set<() => void>();
export const readOpen = () => openAt;
export function subscribeOpen(listener: () => void) {
  openListeners.add(listener);
  return () => openListeners.delete(listener);
}
function setOpenAt(next: string | null) {
  openAt = next;
  for (const listener of openListeners) listener();
}
const REOPEN_KEY = "lalala.settingsAfterReload";
/**
 * Opens the settings sheet on the page with this title ("": a phone's list, a desktop's last page).
 * A page older than its server (the server restarted or re-bundled its packages under it) loads the
 * sheet's code against the new packages: a second React, and the sheet never opens (Tim, 9 Dec: "I
 * can not open the settings anymore"). Outside a call that page reloads first and opens it after.
 */
export function openVoiceSettings(section = "") {
  if (isUpdateReady() && !isCallLive()) {
    try {
      sessionStorage.setItem(REOPEN_KEY, section);
      window.location.reload();
      return;
    } catch {
      // No session storage: open it in this page.
    }
  }
  setOpenAt(section);
}
// The sheet a stale page asked for before its reload.
try {
  const section = typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(REOPEN_KEY);
  if (section !== null) {
    sessionStorage.removeItem(REOPEN_KEY);
    openAt = section;
  }
} catch {
  // No session storage.
}
export const closeVoiceSettings = () => setOpenAt(null);
/** How long a fresh pairing shows Connected before the sheet closes and the call starts. */
export const CONNECTED_HOLD_MS = 1500;
/** Calls `listener` whenever the settings sheet closes. */
export const onVoiceSettingsClosed = (listener: () => void): (() => void) =>
  subscribeOpen(() => {
    if (openAt === null) listener();
  });
/** The section the sheet is open at, or null while it is closed. */
export const useSettingsOpen = () => useSyncExternalStore(subscribeOpen, readOpen, readOpen);
