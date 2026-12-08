import { useBridge } from "../t3/bridge";

/**
 * Whether the voice can reach T3 Code: what the tab's own harness says of its link to the paired
 * T3 (src/t3/bridge.ts), so the bar follows T3 coming and going. No server is asked.
 */
export type T3Link = "unknown" | "connected" | "disconnected";

export const useT3Link = (): T3Link => useBridge((state) => (state.connected ? "connected" : "disconnected"));
