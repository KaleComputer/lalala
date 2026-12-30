// v3's small stores: the bridge's state at most once a frame, the calls this device had, when the
// user last had the chat open, and which tab is open.
import { useEffect, useState, useSyncExternalStore } from "react";

import { type BridgeState, bridgeState, subscribeBridge } from "../../t3/bridge";
import { setBrainFocusOwned } from "../follow";
import { closeThread, openThread, openThreadNow } from "../subThread";
import { newOpenSeen, nextOpenThread } from "../subThreadTags";
import { voiceLog } from "../voiceLog";
import { watchBrainFocus } from "./brainFocus";
import type { CallRecord } from "./chatModel";

/**
 * The bridge's state through `select`, re-rendering at most once a frame however many rows stream
 * in (a streaming reply changes its one text node once a frame). `select` must be a stable function.
 */
export function useFrameBridge<T>(select: (state: BridgeState) => T): T {
  const [value, setValue] = useState(() => select(bridgeState()));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- batches the bridge's store (outside React) to one update a frame
  useEffect(() => {
    let frame = 0;
    const flush = () => {
      frame = 0;
      setValue(select(bridgeState()));
    };
    const stop = subscribeBridge(() => {
      if (frame === 0) frame = requestAnimationFrame(flush);
    });
    flush();
    return () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }, [select]);
  return value;
}

const read = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
};
const write = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // No storage: this tab keeps it until it closes.
  }
};

/** Something that changes and says so. */
function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// ── calls: the chat shows each finished one as a line ──
const CALLS_KEY = "lalala:v3:calls";
const CALLS_KEPT = 50;
const calls = store<ReadonlyArray<CallRecord>>(read(CALLS_KEY, []));
export const useCalls = () => useSyncExternalStore(calls.subscribe, calls.get, calls.get);
/** A call ended: its line goes into the chat (calls shorter than a few seconds never started). */
export function recordCall(startedAt: number, endedAt: number) {
  if (endedAt - startedAt < 5_000) return;
  const next = [...calls.get(), { id: String(startedAt), startedAt, endedAt }].slice(-CALLS_KEPT);
  write(CALLS_KEY, next);
  calls.set(next);
}

// ── when the user last had the chat in front of them ──
const SEEN_KEY = "lalala:v3:seen";
const SEEN_EVERY_MS = 30_000;
/** What was new is what came after this (ms); null on a first visit. */
const since = store<number | null>(read<number | null>(SEEN_KEY, null));
export const useSince = () => useSyncExternalStore(since.subscribe, since.get, since.get);
if (typeof window !== "undefined") {
  const mark = () => write(SEEN_KEY, Date.now());
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      hiddenAt = Date.now();
      mark();
    } else if (hiddenAt > 0 && Date.now() - hiddenAt > 60_000) {
      // Back after a while: what came meanwhile is new.
      since.set(hiddenAt);
    }
  });
  window.addEventListener("pagehide", mark);
  window.setInterval(() => document.visibilityState === "visible" && mark(), SEEN_EVERY_MS);
}

// ── the open tab ──
export type Tab = "chat" | "canvas" | "agents";
const fromUrl = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("tab");
const isTab = (value: unknown): value is Tab => value === "chat" || value === "canvas" || value === "agents";
// Chat is where the app opens; ?tab= opens another (a link from the brain, a test, a reload).
const tab = store<Tab>(isTab(fromUrl) ? fromUrl : "chat");
export const useTab = () => useSyncExternalStore(tab.subscribe, tab.get, tab.get);
// The open tab goes into the address (?tab=), so a reload opens the same tab. Chat is the plain address.
if (typeof window !== "undefined") {
  tab.subscribe(() => {
    const url = new URL(window.location.href);
    if (tab.get() === "chat") url.searchParams.delete("tab");
    else url.searchParams.set("tab", tab.get());
    if (url.href !== window.location.href) history.replaceState(history.state, "", url);
  });
}
export const openTab = (next: Tab) => tab.set(next);
export const currentTab = tab.get;

// ── a card to show once the canvas is up ("open on canvas" from the chat) ──
// `go`: the user asked (a card in the chat, `[show: …]`), so a card on another canvas opens that
// canvas; a brain `[focus: …]` never switches canvas, it only aims it (canvasStore's aimCard).
// `back`: a brain focus that opened the tab only to find the card: if the card turns out to be on
// another canvas, the tab and the call view it came from come back.
type PendingFocus = {
  readonly id: string;
  readonly go: boolean;
  readonly back: { readonly tab: Tab; readonly call: CallView } | null;
};
let pendingFocus: PendingFocus | null = null;
// A card asked for just before the page reloads (an update, a restarted server) is shown after it.
const SHOW_KEY = "lalala:v3:show-after-reload";
const SHOW_FRESH_MS = 12_000;
type LastShow = { readonly id: string; readonly go: boolean; readonly at: number };
let lastShow: LastShow | null = null;
if (typeof window !== "undefined") {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SHOW_KEY) ?? "null") as LastShow | null;
    sessionStorage.removeItem(SHOW_KEY);
    if (saved !== null && tab.get() === "canvas" && Date.now() - saved.at < 2 * SHOW_FRESH_MS)
      pendingFocus = { id: saved.id, go: saved.go, back: null };
  } catch {
    // No session storage: nothing to bring back.
  }
  window.addEventListener("pagehide", () => {
    if (lastShow === null || tab.get() !== "canvas" || Date.now() - lastShow.at > SHOW_FRESH_MS) return;
    try {
      sessionStorage.setItem(SHOW_KEY, JSON.stringify(lastShow));
    } catch {
      // No session storage: the reload opens the canvas where it was.
    }
  });
}
export function showCard(id: string, go = true, back: PendingFocus["back"] = null) {
  pendingFocus = { id, go, back };
  lastShow = { id, go, at: Date.now() };
  openTab("canvas");
  window.dispatchEvent(new Event("lalala:v3-focus"));
}
/** The canvas aimed a brain focus at a card on another canvas: back to where the user was. */
export function focusAimedElsewhere(back: PendingFocus["back"]) {
  if (back === null || tab.get() !== "canvas") return;
  callView.set(back.call);
  openTab(back.tab);
}
export const takePendingFocus = () => {
  const next = pendingFocus;
  pendingFocus = null;
  return next;
};
/** A focus the canvas took but didn't finish (it unmounted, or remounted in development): kept for its next mount. */
export const keepPendingFocus = (next: PendingFocus) => {
  pendingFocus ??= next;
};

// ── an agent's thread, open in the chat instead of the brain (src/voice/subThread.ts) ──
/**
 * Opens the agent's thread in the chat, in the main chat's layout: its messages, the call's words to
 * it and its replies spoken, until "back to lalala" (Tim, 16 Dec). The brain's own thread is the chat as it is.
 */
export function showAgent(id: string, title: string | null = null) {
  openThread(id, title, bridgeState().shell?.id ?? null);
  openTab("chat");
}
/** Back from an agent's thread to the brain's chat. */
export const backToBrain = () => closeThread("button");

/**
 * The brain's `[open thread: <id>]` opens that thread in the chat (v3/brainFocus.ts's rules: only
 * tags new while the page is open, never history). A full-screen call stays; its top bar says where the words go.
 */
export function followBrainOpenThread() {
  const seen = newOpenSeen();
  const check = () => {
    const next = nextOpenThread(seen, bridgeState());
    if (next === null || openThreadNow()?.id === next) return;
    voiceLog("brain", "thread.tag", { id: next, from: currentTab() });
    showAgent(next);
  };
  check();
  const stop = subscribeBridge(check);
  return () => {
    stop();
  };
}

// ── the call: full screen, or the strip above the tabs while the user looks at something else ──
export type CallView = "full" | "strip";
const callView = store<CallView>("full");
export const useCallView = () => useSyncExternalStore(callView.subscribe, callView.get, callView.get);
export const setCallView = (next: CallView) => callView.set(next);
export const currentCallView = callView.get;

/**
 * The brain's `[focus: …]` opens the Canvas tab on its card, from any tab (v3/brainFocus.ts), when
 * the card is on the open canvas. A card on another canvas changes neither the tab nor the canvas
 * (Tim, 16 Dec): that canvas is aimed at the card, in view when he opens it. `[show: …]` (he asked
 * to see it) opens its canvas too.
 */
export function followBrainFocus() {
  setBrainFocusOwned(true);
  const stop = watchBrainFocus(subscribeBridge, bridgeState, (card, go) => {
    const where = globalThis.__lalalaCanvases?.where?.(card) ?? null;
    voiceLog("brain", "focus", { card, go, from: currentTab(), call: callView.get(), canvas: where?.canvas ?? null });
    if (!go && where !== null && !where.open) {
      globalThis.__lalalaCanvases?.focus?.(card, false, false);
      return;
    }
    // Not known yet (the canvas hasn't loaded on this page): the Canvas tab opens to find it, and
    // gives way again if it is on another canvas.
    const back = !go && where === null ? { tab: currentTab(), call: callView.get() } : null;
    // A full-screen call goes to its strip, so the card is what's on screen.
    callView.set("strip");
    showCard(card, go, back);
  });
  return () => {
    stop();
    setBrainFocusOwned(false);
  };
}

// ── where the Canvas tab's Canvases button and its list go: the top bar, beside Settings ──
const canvasTabHost = store<HTMLElement | null>(null);
export const useCanvasTabHost = () =>
  useSyncExternalStore(canvasTabHost.subscribe, canvasTabHost.get, canvasTabHost.get);
export const setCanvasTabHost = (host: HTMLElement | null) => canvasTabHost.set(host);
const canvasPanelHost = store<HTMLElement | null>(null);
export const useCanvasPanelHost = () =>
  useSyncExternalStore(canvasPanelHost.subscribe, canvasPanelHost.get, canvasPanelHost.get);
export const setCanvasPanelHost = (host: HTMLElement | null) => canvasPanelHost.set(host);

// ── the message the user is replying to (the chat's message menu → Reply), until sent or dropped ──
export type ReplyTo = { readonly id: string; readonly who: "me" | "lalala"; readonly text: string };
const replyTo = store<ReplyTo | null>(null);
export const useReplyTo = () => useSyncExternalStore(replyTo.subscribe, replyTo.get, replyTo.get);
export const getReplyTo = () => replyTo.get();
export const setReplyTo = (next: ReplyTo | null) => replyTo.set(next);

const QUOTE_CHARS = 280;
/** The words with the message they reply to, as a quote before them: `> who: …` lines, a blank line. */
export function withReply(text: string, reply: ReplyTo | null): string {
  if (reply === null) return text;
  const flat = reply.text.replace(/\s+/g, " ").trim();
  const short = flat.length > QUOTE_CHARS ? `${flat.slice(0, QUOTE_CHARS - 1).trimEnd()}…` : flat;
  return `> ${reply.who}: ${short}\n\n${text}`;
}

/** A sent reply's quote and words apart again, for the chat (null quote: not a reply). */
export function splitReply(text: string): { readonly quote: string | null; readonly words: string } {
  const match = /^> ((?:me|lalala): [^\n]*)\n\n?([\s\S]*)$/.exec(text);
  return match ? { quote: match[1]!, words: match[2]! } : { quote: null, words: text };
}
