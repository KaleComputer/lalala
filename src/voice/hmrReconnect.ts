import type { HotPayload, Update } from "vite";

import { type DevVersion, handleHmrFullReload, missedWhileAway } from "./liveUpdate";
import { markUpdateReady } from "./phoneUpdate";
import { voiceLog } from "./voiceLog";

// Vite's client connects once, as the page loads, and never looks back. Three ways that leaves a page
// without live updates while everything else on it works:
//   - A locked phone or a restarted server drops the socket: Vite would reload the page as soon as
//     the server answers. This connects again in place instead.
//   - A restarted server asks for a new connect code, and Vite's client only knows the old one.
//   - A tab the browser brings back from its cache (Chrome reopened, 30 Dec) starts with an old code:
//     its first connect is refused, Vite gives up without an event, and the page stayed deaf for hours
//     (a finished card never appeared, `[show: …]` did nothing).
// So this page asks the server for the code and holds the socket itself, checks every few seconds that
// it still talks to the running server, and once back asks for the cards that changed meanwhile
// (vite/catchUp.mjs): they come in place, during a call and over anything typed. Changed app code
// shows the update chip and reloads once the call is off and nothing is typed (callGuard.ts).

// The parts of Vite's HMR client a reconnect drives (vite/dist/client/client.mjs, Vite 8).
interface HmrClient {
  transport: { send(payload: unknown): Promise<void>; disconnect?(): Promise<void> };
  readonly hotModulesMap: ReadonlyMap<string, unknown>;
  notifyListeners(event: string, data: unknown): Promise<void>;
  queueUpdate(update: Update): Promise<void>;
  prunePaths(paths: string[]): Promise<void>;
}

export interface HmrReconnectGuard {
  readonly callActive: () => boolean;
  readonly hold: (what: string) => void;
  readonly clearErrorOverlays: () => void;
}

/** What the server says about itself; `token` and `now` only from a server that has them. */
type ServerVersion = NonNullable<DevVersion> & { readonly token?: string; readonly now?: number; readonly react?: string | null };

const ANSWER_MS = 5_000;
/** How often a visible page checks that the server it talks to is still the one running. */
const CHECK_MS = 10_000;
const RETRY_MS = 1_000;
/** After this many tries the next ones come every CHECK_MS (a proxy that lets no socket through). */
const QUICK_TRIES = 30;
/** How long a card the brain shows waits for a reconnect before the cards are asked for without one. */
const SHOW_WAIT_MS = 8_000;
const PING_MS = 30_000;
/** A change this long before the page last knew it was connected may still have been on its way. */
const MARGIN_MS = 5_000;

/** The server's clock minus this device's. */
let clockAhead = 0;
const serverNow = () => Date.now() + clockAhead;

let seen: DevVersion = null;
const devVersion = async (): Promise<ServerVersion | null> => {
  try {
    const response = await fetch("/__lalala/dev-version", {
      cache: "no-store",
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    if (!response.ok) return null;
    const version = (await response.json()) as ServerVersion;
    if (version.now !== undefined) clockAhead = version.now - Date.now();
    return version;
  } catch {
    return null;
  }
};
const remember = () =>
  void devVersion().then((version) => {
    if (version !== null && (seen === null || seen.boot === version.boot)) seen = version;
  });

let connected = false;
/** The socket this page holds itself; null while it is still Vite's own. An older one's words no longer count. */
let live: WebSocket | null = null;
let viteTransport: HmrClient["transport"] | null = null;
let refresh: number | undefined;
let queue = Promise.resolve();
/** The connect code of the socket this page last had, null until one is known. */
let token: string | null = null;
/** Server time up to which every change is known to have reached this page; null: only since it loaded. */
let currentUntil: number | null = null;
/** The reconnect under way, for everyone who waits for it. */
let reconnecting: Promise<void> | null = null;

const reacts = () => [...(globalThis.__lalalaReacts ?? [])];
const tokenOf = (url: string) => new URL(url).searchParams.get("token");

declare global {
  /** The versions of React this page loaded (index.html); more than one, or not the server's: only a reload helps. */
  var __lalalaReacts: Set<string> | undefined;
  /** Gets the cards this page doesn't know yet; resolves once they are in, or the server didn't answer. */
  var __lalalaCatchUp: (() => Promise<void>) | undefined;
}

/** False when this Vite has no HMR client to drive; the caller keeps Vite's own reload then. */
export function keepHmrAcrossDisconnects(
  hot: NonNullable<ImportMeta["hot"]>,
  guard?: HmrReconnectGuard,
): boolean {
  const client = (hot as unknown as { hmrClient?: HmrClient }).hmrClient;
  if (!client?.transport) return false;
  viteTransport = client.transport;
  connected = true;
  hot.on("vite:ws:disconnect", ({ webSocket }) => {
    // Vite's own socket can end long after this page moved on from it.
    if (live !== null && webSocket !== live) return new Promise<never>(() => {});
    connected = false;
    token = tokenOf(webSocket.url) ?? token;
    void reconnect(client, guard);
    // Vite awaits this listener before its ping-then-reload.
    return new Promise<never>(() => {});
  });
  remember();
  // Vite says nothing when its first connect failed; only sending tells (it waits for a connect under way).
  void client.transport.send({ type: "ping" }).catch(() => {
    connected = false;
    void reconnect(client, guard);
  });
  hot.on(STILL_HERE, () => {
    for (const heard of waiting.splice(0)) heard(true);
  });
  const check = () => void stillCurrent(client, guard);
  window.setInterval(check, CHECK_MS);
  document.addEventListener("visibilitychange", check);
  globalThis.__lalalaCatchUp = () => catchUpNow(client, guard);
  return true;
}

const STILL_HERE = "lalala:still-here";
const waiting: ((heard: boolean) => void)[] = [];
/** Whether the server answers through the live connection itself (vite/devVersion.mjs). */
const answers = (client: HmrClient) =>
  new Promise<boolean>((resolve) => {
    waiting.push(resolve);
    window.setTimeout(() => resolve(false), ANSWER_MS);
    client.transport.send({ type: "custom", event: STILL_HERE, data: null }).catch(() => resolve(false));
  });

/** Finds out about a restart the socket never told of (a socket can die without a word). */
async function stillCurrent(client: HmrClient, guard?: HmrReconnectGuard): Promise<void> {
  if (document.visibilityState !== "visible" || reconnecting !== null) return;
  const asked = serverNow();
  const version = await devVersion();
  if (version === null || reconnecting !== null) return;
  if (!connected || (seen !== null && seen.boot !== version.boot)) return reconnect(client, guard);
  const heard = version.token === undefined || (await answers(client));
  if (reconnecting !== null) return;
  if (!heard) return reconnect(client, guard);
  seen ??= version;
  currentUntil = asked;
}

// What Vite's own handleMessage does, for the socket it no longer owns.
function handle(client: HmrClient, payload: HotPayload, guard?: HmrReconnectGuard): void {
  if (payload.type === "custom") {
    void client.notifyListeners(payload.event, payload.data);
    return;
  }
  if (payload.type === "update" || payload.type === "full-reload" || payload.type === "prune") {
    window.clearTimeout(refresh);
    refresh = window.setTimeout(remember, 1_000);
  }
  queue = queue.then(async () => {
    if (payload.type === "update") {
      if (guard?.callActive()) guard.clearErrorOverlays();
      await client.notifyListeners("vite:beforeUpdate", payload);
      await Promise.all(
        payload.updates.map((update) =>
          update.type === "js-update" ? client.queueUpdate(update) : swapStylesheet(update),
        ),
      );
      await client.notifyListeners("vite:afterUpdate", payload);
    } else if (payload.type === "full-reload") {
      if (payload.ifFallback) return;
      await client.notifyListeners("vite:beforeFullReload", payload);
      handleHmrFullReload({
        path: payload.path,
        pathname: location.pathname,
        callActive: guard?.callActive ?? (() => false),
        hold: guard?.hold ?? (() => markUpdateReady()),
        reload: () => window.location.reload(),
      });
    } else if (payload.type === "prune") {
      await client.notifyListeners("vite:beforePrune", payload);
      await client.prunePaths(payload.paths);
    } else if (payload.type === "error") {
      console.error("[vite]", payload.err.message);
    }
  }, console.error);
}

function swapStylesheet(update: Update): Promise<void> {
  const path = update.path.split("?")[0] ?? update.path;
  const link = Array.from(document.querySelectorAll("link")).find(
    (el) => el.href !== "" && new URL(el.href).pathname === path,
  );
  if (!link) return Promise.resolve();
  return new Promise((resolve) => {
    const next = link.cloneNode() as HTMLLinkElement;
    next.href = `${path}?t=${update.timestamp}`;
    const done = () => {
      link.remove();
      resolve();
    };
    next.addEventListener("load", done);
    next.addEventListener("error", done);
    link.after(next);
  });
}

const visible = () =>
  document.visibilityState === "visible"
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        const on = () => {
          if (document.visibilityState !== "visible") return;
          document.removeEventListener("visibilitychange", on);
          resolve();
        };
        document.addEventListener("visibilitychange", on);
      });

export const pingViteServer = (url: string) =>
  new Promise<boolean>((resolve) => {
    const socket = new WebSocket(url, "vite-ping");
    socket.addEventListener("open", () => {
      resolve(true);
      socket.close();
    });
    socket.addEventListener("error", () => resolve(false));
  });

/** Vite's socket with the running server's connect code; what the page sends goes through it from then on. */
function openSocket(client: HmrClient, code: string, guard?: HmrReconnectGuard): Promise<boolean> {
  return new Promise((resolve) => {
    const url = new URL("/", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("token", code);
    const socket = new WebSocket(url.href, "vite-hmr");
    const tooLong = window.setTimeout(() => socket.close(), ANSWER_MS);
    let ping: number | undefined;
    let opened = false;
    socket.addEventListener("open", () => {
      opened = true;
      window.clearTimeout(tooLong);
      ping = window.setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "ping" }));
      }, PING_MS);
      client.transport = {
        send: async (payload) => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
        },
      };
      const before = live;
      live = socket;
      before?.close();
      // Vite's own one, if it is still open but silent: a late word from it would apply on top.
      void viteTransport?.disconnect?.().catch(() => {});
      connected = true;
      token = code;
      void client.notifyListeners("vite:ws:connect", { webSocket: socket });
      resolve(true);
    });
    socket.addEventListener("message", ({ data }) => {
      if (socket === live) handle(client, JSON.parse(String(data)) as HotPayload, guard);
    });
    socket.addEventListener("close", () => {
      window.clearTimeout(tooLong);
      window.clearInterval(ping);
      if (opened && socket === live) {
        connected = false;
        void client.notifyListeners("vite:ws:disconnect", { webSocket: socket });
      }
      resolve(false);
    });
  });
}

function reconnect(client: HmrClient, guard?: HmrReconnectGuard): Promise<void> {
  // The socket can drop again while a reconnect finishes: go round until it holds.
  reconnecting ??= (async () => {
    do await connectAgain(client, guard);
    while (!connected);
  })().finally(() => (reconnecting = null));
  return reconnecting;
}

async function connectAgain(client: HmrClient, guard?: HmrReconnectGuard): Promise<void> {
  const neverConnected = token === null && currentUntil === null;
  const before = seen;
  const oldToken = token;
  let now: ServerVersion | null = null;
  let asked = 0;
  for (let tries = 1; ; tries += 1) {
    await visible();
    asked = serverNow();
    now = await devVersion();
    if (now !== null && now.token === undefined) {
      // A server from before it told its code: only a reload gets this page connected again.
      hold(guard, "missed while away");
      return void (connected = true);
    }
    if (now?.token !== undefined && (await openSocket(client, now.token, guard))) break;
    await new Promise((resolve) => window.setTimeout(resolve, tries < QUICK_TRIES ? RETRY_MS : CHECK_MS));
  }
  const since = (currentUntil ?? performance.timeOrigin + clockAhead) - MARGIN_MS;
  seen = now;
  const restarted = oldToken !== null && oldToken !== now.token;
  const repacked = now.react != null && reacts().some((version) => version !== now.react) && firstFor(now.boot);
  // A page whose first connect was refused still loaded its code from this server: nothing to reload.
  const missed = restarted || repacked || missedWhileAway(true, before, now);
  voiceLog("system", "hmr.reconnected", { connected: true, missed, neverConnected, restarted, repacked });
  if (missed) hold(guard, "missed while away");
  await catchUp(client, { since }, guard);
  currentUntil = asked;
}

function hold(guard: HmrReconnectGuard | undefined, what: string): void {
  if (guard) guard.hold(what);
  else markUpdateReady();
}

/** Once per server start: whatever else is wrong with a page, it never reloads over and over. */
function firstFor(boot: string): boolean {
  const key = "lalala:reloaded-for";
  try {
    if (sessionStorage.getItem(key) === boot) return false;
    sessionStorage.setItem(key, boot);
    return true;
  } catch {
    return false;
  }
}

/** The user's card files this page runs, by the address Vite's client knows them by. */
const loadedCards = (client: HmrClient) => {
  const cardsUrl = globalThis.__lalalaCardsUrl;
  return cardsUrl === undefined ? [] : [...client.hotModulesMap.keys()].filter((path) => path.startsWith(cardsUrl));
};

/** Gets the loaded cards that changed since `since` (server time), as Vite's own updates; `list`: only which cards there are. */
async function catchUp(
  client: HmrClient,
  { since, list = false }: { readonly since: number; readonly list?: boolean },
  guard?: HmrReconnectGuard,
): Promise<void> {
  // No canvas loaded yet: it gets today's cards when it is.
  const paths = loadedCards(client);
  if (paths.length === 0) return;
  try {
    const response = await fetch("/__lalala/catch-up", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paths, since, list, reacts: reacts() }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) return hold(guard, "cards missed while away");
    const { updates, reload } = (await response.json()) as { updates: Update[]; reload: boolean };
    voiceLog("system", "hmr.caught-up", { cards: updates.length, reload, list });
    if (updates.length > 0) handle(client, { type: "update", updates }, guard);
    if (reload) hold(guard, "cards missed while away");
    await queue;
  } catch (error) {
    voiceLog("system", "error", { where: "catch up", message: String(error) });
    hold(guard, "cards missed while away");
  }
}

/** For a card this page doesn't know: whatever kept it from the page, the server's list of cards has it. */
async function catchUpNow(client: HmrClient, guard?: HmrReconnectGuard): Promise<void> {
  await Promise.race([
    stillCurrent(client, guard).then(() => reconnecting),
    new Promise((resolve) => window.setTimeout(resolve, SHOW_WAIT_MS)),
  ]);
  await catchUp(client, { since: 0, list: true }, guard);
}
