// Whether the settings sheet is open, and at which section ("" for the top): anything can open it
// (the site's call button opens it at Connection, v3's "…" menu), even before the sheet's code
// (VoiceSettings.tsx) has loaded.
import { useSyncExternalStore } from "react";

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
/** Opens the settings sheet on the page with this title ("": a phone's list, a desktop's last page). */
export const openVoiceSettings = (section = "") => setOpenAt(section);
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
