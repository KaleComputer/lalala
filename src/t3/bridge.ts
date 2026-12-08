// The standalone's stand-in for T3's client state (apps/web/src/state): the brain thread's shell
// and visible turn items, fed by the tab's harness (the paired T3 Code's own socket).
import { useSyncExternalStore } from "react";
import type { AgentRun } from "../voice/agents/model";
import {
  type BridgeEvent,
  type BridgeState,
  INITIAL_BRIDGE_STATE,
  reduceBridgeState,
  type SecretAsk,
} from "./bridgeState";

export type { AgentRun, BridgeEvent, BridgeState, SecretAsk };
export { INITIAL_BRIDGE_STATE, reduceBridgeState };

export const ENVIRONMENT_ID = "standalone";
export const PROJECT_ID = "standalone-project";

let state: BridgeState = INITIAL_BRIDGE_STATE;
const listeners = new Set<() => void>();
const set = (next: BridgeState) => {
  if (next === state) return;
  state = next;
  for (const listener of listeners) listener();
};

function onEvent(event: BridgeEvent) {
  set(reduceBridgeState(state, event));
}
/** One bridge event into the page's state, as the harness adapter delivers it. */
export const applyBridgeEvent = onEvent;

let started = false;
function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  // The tab follows T3 itself, in the app and on lalala.talk alike: the harness adapter
  // (src/voice/adapters/harness/paired.ts) speaks the same events.
  globalThis.__lalalaAdapters?.harness?.events((event) => onEvent(event as never));
}

// Started by the first listener, not on import: in a split build this module can run before the
// host has installed its adapters, and would then miss the harness.
const subscribe = (listener: () => void) => {
  start();
  listeners.add(listener);
  return () => listeners.delete(listener);
};

declare global {
  /** Read/subscribe handle for extras/AgentMonitorCard (extras/ may not import from src/t3). */
  var __lalalaAgents:
    | {
        readonly get: () => ReadonlyArray<AgentRun>;
        readonly subscribe: (listener: () => void) => () => void;
      }
    | undefined;
}
if (typeof window !== "undefined") {
  globalThis.__lalalaAgents = {
    get: () => state.agents,
    subscribe,
  };
}

/** Hears every change of the bridge's state (v3 batches them to one render a frame). */
export const subscribeBridge = subscribe;

export function useBridge<T>(select: (state: BridgeState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

export const bridgeState = () => state;
