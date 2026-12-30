import { keepHmrAcrossDisconnects, pingViteServer } from "./hmrReconnect";
import { type HmrHotLike, installHmrCallGuard } from "./liveUpdate";
import { isCallLive, markUpdateReady } from "./phoneUpdate";

const logLater = (type: string, data: Record<string, unknown>) =>
  void import("./voiceLog").then(({ voiceLog }) => voiceLog("system", type, data));

declare global {
  /** A speech model is still downloading or loading (set by browserSpeech/browser.ts once it loads). */
  var __lalalaSpeechLoading: (() => boolean) | undefined;
}

/**
 * The call runs whenever VoiceHost reports a live call, a speech model is still downloading or
 * loading, or any mounted device bar is out of standby ("off") / marked live.
 */
function callActive(): boolean {
  // The speech code registers its loading state once it is loaded (browserSpeech/browser.ts).
  if (isCallLive() || globalThis.__lalalaSpeechLoading?.() === true) return true;
  for (const bar of document.querySelectorAll<HTMLElement>("[data-lalala-presence]")) {
    if (bar.hasAttribute("data-lalala-live") || (bar.dataset.voiceState ?? "off") !== "off") {
      return true;
    }
  }
  return false;
}

/** A card is on the whole screen (its own modal dialog). */
const cardOnFullScreen = () => document.querySelector("[data-lalala-card] dialog[open]") !== null;

/** When he last touched anything, and when a card was last on the whole screen. */
let actedAt = 0;
let fullAt = -Infinity;
if (typeof window !== "undefined") {
  const act = () => {
    actedAt = performance.now();
    if (cardOnFullScreen()) fullAt = actedAt;
  };
  for (const name of ["pointerdown", "keydown", "wheel", "touchmove"]) {
    window.addEventListener(name, act, { capture: true, passive: true });
  }
}
/** After full screen the reload waits for a pause: closing it is no sign that he is done. */
const PAUSE_MS = 20_000;
const FULL_MS = 10 * 60_000;

/** The fields he typed in on this page, also after he left them. */
const typedIn = new Set<Element>();
if (typeof window !== "undefined") {
  window.addEventListener(
    "input",
    (event) => {
      if (event.isTrusted && event.target instanceof Element) typedIn.add(event.target);
    },
    { capture: true, passive: true },
  );
}
const textOf = (field: Element | null): string =>
  (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
    ? field.value
    : field instanceof HTMLElement && field.isContentEditable
      ? (field.textContent ?? "")
      : ""
  ).trim();

const holds = (value: unknown, text: string): boolean =>
  typeof value === "string"
    ? value.trim() === text
    : typeof value === "object" && value !== null && Object.values(value).some((part) => holds(part, text));

/** What a card keeps of itself (extras/cardState.ts) is still there after a reload: these very words, in this card. */
function keptByCard(field: Element, text: string): boolean {
  // The card's id, after its canvas's on every canvas but the main one.
  const card = field.closest("[data-lalala-card]")?.getAttribute("data-lalala-card")?.split("/").at(-1);
  if (card === undefined) return false;
  try {
    return holds(JSON.parse(localStorage.getItem(`lalala:card:${card}`) ?? "null"), text);
  } catch {
    return false;
  }
}

/** A field still holds words he typed that a reload would lose. The chat's composer keeps its own draft. */
function unsentNote(): boolean {
  for (const field of typedIn) {
    const text = field.isConnected ? textOf(field) : "";
    if (text === "") {
      typedIn.delete(field);
      continue;
    }
    if (field instanceof HTMLInputElement && !/^(text|email|url|tel|number|password)$/.test(field.type)) continue;
    if (field.closest("[data-v3-composer]") === null && !keptByCard(field, text)) return true;
  }
  return false;
}

/** Reloading is only safe with the call off, no card on the whole screen and nothing typed that would be lost. */
export function voiceIdle(): boolean {
  if (cardOnFullScreen()) return false;
  const now = performance.now();
  if (!document.hidden && now - fullAt < FULL_MS && now - actedAt < PAUSE_MS) return false;
  // The composer is focused on load; only a field with text in it means someone is typing.
  const typing = textOf(document.activeElement) !== "";
  return !callActive() && !typing && !unsentNote();
}

function clearErrorOverlays(): void {
  for (const overlay of document.querySelectorAll("vite-error-overlay")) {
    const closable = overlay as HTMLElement & { close?: () => void };
    if (typeof closable.close === "function") closable.close();
    else overlay.remove();
  }
}

async function waitForServer(socketUrl?: string): Promise<void> {
  if (!socketUrl) return;
  const url = new URL(socketUrl);
  url.search = "";
  for (;;) {
    if (await pingViteServer(url.href)) return;
    await new Promise((resolve) => window.setTimeout(resolve, 1_000));
  }
}

declare global {
  /** Where the app serves the user's cards folder (vite/cards.mjs); they hot-update like extras/. */
  var __lalalaCardsUrl: string | undefined;
}

// Dev: a hot update outside extras/ remounts the voice host and a dev server restart reloads the
// page, either one ends the call. During a call extras and CSS still apply; the rest is held for
// one reload once the call is off (Vite awaits these listeners before it applies anything).
if (import.meta.hot) {
  const hot = import.meta.hot;
  installHmrCallGuard({
    hot: hot as unknown as HmrHotLike,
    callActive,
    reading: cardOnFullScreen,
    voiceIdle,
    cardsUrl: () => globalThis.__lalalaCardsUrl,
    pathname: () => location.pathname,
    clearErrorOverlays,
    waitForServer,
    onHold: (what) => {
      logLater("update.held", { what });
      // The bar's update chip: tapping it reloads now instead of after the call.
      markUpdateReady();
    },
    onReload: (why) => {
      logLater("reload", { why });
      window.location.reload();
    },
    keepAcrossDisconnects: (guard) => keepHmrAcrossDisconnects(hot, guard),
  });
}
