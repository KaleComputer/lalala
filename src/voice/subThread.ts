// Talking with another thread than the brain (Tim, 16 Dec: "open a thread to talk with it directly
// ... using the same layout we have here for our main chat, but somehow being in the sub chat").
// While a thread is open here, the chat shows its messages in the main chat's layout, the call sends
// the user's words to it and speaks its replies, and the top bar says which thread it is, with the
// way back. It opens from the Agents tab (a tap on an agent) or the brain's `[open thread: <id>]`,
// and closes with the top bar's back button or the user saying "back to brain". Per tab: a reload
// is back with the brain.
import { useSyncExternalStore } from "react";

import type { HarnessLiveThread } from "./adapters";
import { voiceLog } from "./voiceLog";

export { isBackToBrain, takeOpenThreads } from "./subThreadTags";

/** `at`: when it opened (ms); the brain's replies from before it still play in a call. */
export type OpenThread = { readonly id: string; readonly title: string | null; readonly at: number };

let open: OpenThread | null = null;
let live: HarnessLiveThread | null = null;
let stopWatch: (() => void) | null = null;
const listeners = new Set<() => void>();
// The thread's stream may change many times a second (a streaming reply): one notice a frame.
let frame = 0;

const notify = () => {
  if (frame !== 0) cancelAnimationFrame(frame);
  frame = 0;
  for (const listener of listeners) listener();
};
const notifySoon = () => {
  if (typeof requestAnimationFrame === "undefined") return notify();
  if (frame === 0) frame = requestAnimationFrame(notify);
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The thread open instead of the brain, or null while the chat is the brain's. */
export const openThreadNow = () => open;
/** That thread as T3 gives it now (rows, title, whether a turn runs), or null until its first snapshot. */
export const openThreadLive = () => (live !== null && live.id === open?.id ? live : null);

export const useOpenThread = () => useSyncExternalStore(subscribe, openThreadNow, () => null);
export const useOpenThreadLive = () => useSyncExternalStore(subscribe, openThreadLive, () => null);
export const subscribeOpenThread = subscribe;

/** Opens `id` in the chat and the call instead of the brain (`brainId`: the brain itself closes instead). */
export function openThread(id: string, title: string | null = null, brainId: string | null = null) {
  if (id === "" || id === brainId) {
    closeThread("brain");
    return;
  }
  if (open?.id === id) return;
  stopWatch?.();
  stopWatch = null;
  live = null;
  open = { id, title, at: Date.now() };
  voiceLog("brain", "thread.open", { id, title });
  const harness = globalThis.__lalalaAdapters?.harness;
  if (harness?.watchThread) {
    stopWatch = harness.watchThread(id, (thread) => {
      if (open?.id !== id) return;
      live = thread;
      if (thread.title !== null && thread.title !== open.title) open = { ...open, title: thread.title };
      notifySoon();
    });
  } else {
    live = { id, title, active: false, rows: [], error: "Not paired with T3 Code yet" };
  }
  notify();
}

/** Back to the brain: the chat and the call are the brain's again. */
export function closeThread(via = "button") {
  if (open === null) return;
  voiceLog("brain", "thread.close", { id: open.id, via });
  stopWatch?.();
  stopWatch = null;
  open = null;
  live = null;
  notify();
}

/** Typed or spoken words into the open thread, as they are (no canvas tag, no brain rules). */
export async function sendToOpenThread(text: string, messageId?: string): Promise<void> {
  const thread = open;
  if (thread === null) throw new Error("No thread open");
  const harness = globalThis.__lalalaAdapters?.harness;
  if (!harness?.sendToThread) throw new Error("Not paired with T3 Code yet");
  await harness.sendToThread(thread.id, text, messageId);
  voiceLog("user", "thread.send", { id: thread.id, text });
}
