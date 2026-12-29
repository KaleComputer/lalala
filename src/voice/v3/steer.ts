// The hand under a queued message: puts it into the running turn through the harness (T3's own
// promote-to-steer). Kept here, not in the bubble, so a row that scrolls out of view keeps its state.
import { useSyncExternalStore } from "react";

import { voiceLog } from "../voiceLog";

type Steer = "steering" | "failed";
/** T3's row for a steered message may come a moment after its answer: no second hand until then. */
const SETTLE_MS = 1_500;

const states = new Map<string, Steer>();
const listeners = new Set<() => void>();
const set = (messageId: string, state: Steer | null) => {
  if (state === null) states.delete(messageId);
  else states.set(messageId, state);
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useSteer(messageId: string | null): Steer | null {
  const read = () => (messageId === null ? null : (states.get(messageId) ?? null));
  return useSyncExternalStore(subscribe, read, read);
}

export async function steerNow(messageId: string): Promise<void> {
  if (states.get(messageId) === "steering") return;
  set(messageId, "steering");
  try {
    const harness = globalThis.__lalalaAdapters?.harness;
    if (!harness?.steer) throw new Error("Not paired with T3 Code yet");
    await harness.steer(messageId);
    voiceLog("user", "steer", { messageId, ok: true });
    setTimeout(() => set(messageId, null), SETTLE_MS);
  } catch (error) {
    voiceLog("user", "steer", { messageId, ok: false, error: error instanceof Error ? error.message : String(error) });
    set(messageId, "failed");
  }
}
