import { REQUEST_TIMEOUT_MS } from "./voiceErrors";

/**
 * lalala's session log: events go to `/__lalala/log` (vite/sessionLog.ts) within 250 ms, text
 * only. Each event is serialised alone, batches are plain fetches retried on failure (keepalive and
 * beacons only when the page hides: iOS sent nothing else), `who`: user, voice, brain, system.
 */
export type VoiceLogWho = "user" | "voice" | "brain" | "system";

const page = Math.random().toString(36).slice(2, 10);
/** This page's id in the log: every event carries it. */
export const logPage = page;
let heard: ((type: string) => void) | null = null;
/** One listener hears each event's type as it is logged (the memory trail's last actions). */
export const hearVoiceLog = (listener: (type: string) => void) => {
  heard = listener;
};
const FLUSH_MS = 250;
const MAX_BATCH = 20;
const MAX_QUEUE = 2_000;
let session: string | null = null;
let queue: string[] = [];
let timer: number | null = null;
let failures = 0;

function send(lines: string[], hidden: boolean): void {
  const body = `[${lines.join(",")}]`;
  if (
    hidden &&
    navigator.sendBeacon?.("/__lalala/log", new Blob([body], { type: "text/plain" }))
  ) {
    return;
  }
  void fetch("/__lalala/log", {
    method: "POST",
    // text/plain: a simple request, nothing for the browser to preflight or refuse.
    headers: { "content-type": "text/plain" },
    body,
    keepalive: hidden && body.length < 60_000,
    cache: "no-store",
    // One stuck on a dead connection holds the rest back; it fails and goes back in the queue.
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
    .then((response) => {
      if (!response.ok) throw new Error(`log ${response.status}`);
      failures = 0;
    })
    .catch(() => {
      // Put them back in front and try again a little later (the phone may be between networks).
      failures += 1;
      queue = [...lines, ...queue].slice(-MAX_QUEUE);
      schedule(Math.min(30_000, 500 * 2 ** failures));
    });
}

function flush(hidden = false): void {
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
  while (queue.length > 0) {
    send(queue.splice(0, MAX_BATCH), hidden);
  }
}

function schedule(ms: number): void {
  timer ??= window.setTimeout(() => {
    timer = null;
    flush();
  }, ms);
}

function serialise(event: Record<string, unknown>): string {
  try {
    return JSON.stringify(event);
  } catch (error) {
    return JSON.stringify({
      t: event.t,
      page,
      session,
      who: "system",
      type: "log.unserialisable",
      of: String(event.type),
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

export function voiceLog(who: VoiceLogWho, type: string, data: Record<string, unknown> = {}): void {
  // No server keeps a log behind the browser storage adapter (lalala.talk).
  if (globalThis.__lalalaAdapters?.storage.shared === false) return void heard?.(type);
  try {
    queue.push(serialise({ t: new Date().toISOString(), page, session, who, type, ...data }));
    if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
    if (failures === 0) schedule(FLUSH_MS);
    heard?.(type);
  } catch {
    // Logging never breaks a call.
  }
}

/** A call starts (mic on): later events carry its id until it ends. */
export function startVoiceLogSession(data: Record<string, unknown> = {}): void {
  session = `${new Date().toISOString().slice(11, 19).replaceAll(":", "")}-${Math.random().toString(36).slice(2, 6)}`;
  voiceLog("system", "session.start", data);
  flush();
}

export function endVoiceLogSession(reason: string): void {
  voiceLog("system", "session.end", { reason });
  flush();
  session = null;
}

if (typeof window !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    voiceLog("system", "page.visibility", { state: document.visibilityState });
    if (document.visibilityState === "hidden") flush(true);
  });
  window.addEventListener("pagehide", () => {
    voiceLog("system", "page.hide");
    flush(true);
  });
  voiceLog("system", "page.load", {
    ua: navigator.userAgent.slice(0, 160),
    touch: window.matchMedia("(pointer: coarse)").matches,
  });
  watchLoadEvent();
}

/**
 * The browser's own `load`: until it fires the tab's loading bar stays up (src/main.tsx). Logged
 * when it does (`ms` since the navigation began), and, if it hasn't after 15 s, with what is still
 * in flight, so a tab stuck "loading" says what holds it.
 */
function watchLoadEvent(): void {
  // `load`'s own time (0 while it is still running), from the navigation's start.
  const since = () =>
    Math.round(
      (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.loadEventStart ||
        performance.now(),
    );
  if (document.readyState === "complete") return voiceLog("system", "page.loaded", { ms: since() });
  const stuck = window.setTimeout(() => {
    const unfinished = (selector: string, done: (el: Element) => boolean) =>
      [...document.querySelectorAll(selector)]
        .filter((el) => !done(el))
        .slice(0, 5)
        .map((el) => (el.getAttribute("src") ?? el.getAttribute("href") ?? "").slice(0, 120));
    voiceLog("system", "page.load.stuck", {
      readyState: document.readyState,
      visible: document.visibilityState,
      images: unfinished("img[src]", (el) => (el as HTMLImageElement).complete),
      frames: document.querySelectorAll("iframe").length,
      links: unfinished("link[rel=stylesheet]", (el) => (el as HTMLLinkElement).sheet !== null),
      videos: unfinished("video[src]", (el) => (el as HTMLVideoElement).readyState > 0),
      resources: performance.getEntriesByType("resource").length,
    });
  }, 15_000);
  window.addEventListener(
    "load",
    () => {
      window.clearTimeout(stuck);
      voiceLog("system", "page.loaded", { ms: since() });
    },
    { once: true },
  );
}
