// lalala.talk's T3 client, straight from the tab to the visitor's own T3 Code server: pairing-link exchange, a WebSocket
// ticket, and the Effect RPC JSON protocol T3's own clients speak on /ws. T3 already answers
// cross-origin bearer requests (CORS `*`), so no helper or server change is needed.

import { isLocalOrigin, readPairing } from "../../pairing";

const PROTOCOL = 2;
const SESSION_KEY = "lalala.t3.session";

export type Session = { origin: string; accessToken: string; expiresAt: number };

/**
 * A path on a T3 server. Its address may carry a path of its own (the app's server passes this
 * computer's T3 through at `/__t3`), so a T3 path is appended to it, never resolved against it.
 */
export const t3Url = (origin: string, path: string) =>
  /^https?:\/\//i.test(path) ? path : `${origin.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;

const LOOPBACK = /^(localhost|127(?:\.\d+){3}|\[::1\])$/i;
const PRIVATE = /^(10(?:\.\d+){3}|192\.168(?:\.\d+){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d+){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d+){2}|[^.]+\.local)$/i;

/**
 * Chrome's Local Network Access: an https page reaching http://loopback must say so up front,
 * or mixed-content blocking stops it before the permission prompt ever shows.
 */
function localFetch(url: string, init: RequestInit = {}) {
  const target = new URL(url);
  const extra = LOOPBACK.test(target.hostname)
    ? { targetAddressSpace: "loopback" }
    : PRIVATE.test(target.hostname)
      ? { targetAddressSpace: "local" }
      : {};
  return fetch(url, { ...init, ...extra } as RequestInit);
}

export const ALLOW_LOCAL_NETWORK =
  "Allow local network in Chrome: answer its prompt next to the address bar.";
export const LOCAL_NETWORK_BLOCKED =
  "Allow local network in Chrome: click the icon left of the address bar, open Site settings, set Local network access to Allow.";

/**
 * Chrome's permission for this page to reach T3 at `origin`, or null where none applies (a page
 * served from localhost, or a browser without it). Its `onchange` says when the user answers.
 * Chrome keeps two: this computer (`loopback-network`) and other machines on the network
 * (`local-network`); asking about the wrong one read "prompt" forever for a T3 paired at its
 * network address, so the card said to allow local network while the real failure stayed hidden
 * (9 Dec). `local-network-access` is the older single name.
 */
export async function localNetworkPermission(origin: string): Promise<PermissionStatus | null> {
  if (LOOPBACK.test(location.hostname)) return null;
  let host = "";
  try {
    host = new URL(origin).hostname;
  } catch {}
  const names = LOOPBACK.test(host)
    ? ["loopback-network", "local-network-access"]
    : ["local-network", "local-network-access"];
  for (const name of names) {
    try {
      return await navigator.permissions.query({ name } as unknown as PermissionDescriptor);
    } catch {}
  }
  return null;
}

/** What the user has to do in Chrome before this page can reach T3, or null when nothing. */
export const localNetworkProblem = (permission: PermissionStatus | null) =>
  permission?.state === "denied"
    ? LOCAL_NETWORK_BLOCKED
    : permission?.state === "prompt"
      ? ALLOW_LOCAL_NETWORK
      : null;

export function readSession(): Session | null {
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null") as Session | null;
    return session && session.expiresAt > Date.now() ? session : null;
  } catch {
    return null;
  }
}

export const forgetSession = () => {
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(THREAD_KEY);
};

const THREAD_KEY = "lalala.t3.thread";
const ADDRESS_KEY = "lalala.t3.address";

/** The T3 address (T3 Connect) this browser pairs through instead of a link's local one; kept on disconnect. */
export function readSavedAddress() {
  try {
    return localStorage.getItem(ADDRESS_KEY) ?? "";
  } catch {
    return "";
  }
}
export const saveAddress = (address: string) =>
  address === "" ? localStorage.removeItem(ADDRESS_KEY) : localStorage.setItem(ADDRESS_KEY, address);

/** Nothing answered at `origin` (the pairing code is still unused); `blocked` when Chrome's local network permission stopped it. */
export class Unreachable extends Error {
  readonly origin: string;
  readonly blocked: boolean;
  constructor(origin: string, problem: string | null) {
    super(problem ?? unreachable(origin));
    this.origin = origin;
    this.blocked = problem !== null;
  }
}

/** What to say when nothing answers at `origin`. */
const unreachable = (origin: string) =>
  isLocalOrigin(origin)
    ? `Could not reach ${origin}. Is T3 Code running?`
    : `Could not reach ${origin}. Check the address, and that T3 Code is running with T3 Connect on.`;

/** The thread this browser talks to (the app's brain thread), for the paired T3 at `origin`. */
export function readBrainThread(origin: string): string | null {
  try {
    const stored = JSON.parse(localStorage.getItem(THREAD_KEY) ?? "null") as { origin?: string; threadId?: string } | null;
    return stored?.origin === origin && typeof stored.threadId === "string" ? stored.threadId : null;
  } catch {
    return null;
  }
}

export const saveBrainThread = (origin: string, threadId: string) =>
  localStorage.setItem(THREAD_KEY, JSON.stringify({ origin, threadId }));

/** Trades a T3 pairing code or link for a bearer session, at `via` instead of the link's own address when given. */
export async function pairWithLink(input: string, via?: string): Promise<Session> {
  const pairing = readPairing(input);
  const origin = via ?? pairing.origin;
  const { token } = pairing;
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
    subject_token: token,
    subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
    requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
    client_label: "lalala.talk",
    client_device_type: "desktop",
  });
  const permission = isLocalOrigin(origin) ? await localNetworkPermission(origin) : null;
  let response: Response;
  try {
    response = await localFetch(t3Url(origin, "/oauth/token"), {
      method: "POST",
      body,
      // A LAN address that isn't there hangs for a minute; Chrome's permission prompt waits on the user.
      ...(permission?.state === "prompt" ? {} : { signal: AbortSignal.timeout(10_000) }),
    });
  } catch {
    const local = isLocalOrigin(origin) ? await localNetworkPermission(origin) : null;
    throw new Unreachable(origin, localNetworkProblem(local));
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok || typeof result.access_token !== "string") {
    throw new Error(
      result.error === "invalid_grant" || response.status === 401
        ? "That pairing link was already used or expired. Make a new one in T3 Code."
        : `T3 answered ${response.status} ${result.error ?? ""}.`,
    );
  }
  const session = {
    origin,
    accessToken: result.access_token as string,
    expiresAt: Date.now() + Number(result.expires_in) * 1000,
  };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return await onThisComputer(session);
}

const LOOPBACK_ASKED_KEY = "lalala.t3.loopbackAsked";

/**
 * A T3 paired at its network address (`http://192.168.…:3773`, `http://name.local:3773`) that runs on
 * this computer is reached on loopback instead, and the pairing remembers that. Chrome marks an
 * https page that opens a plain `ws://` socket to a network address "Not secure" (ran mixed
 * content); loopback counts as secure, and it keeps working when the computer's network address
 * changes or T3 stops listening on the network (9 Dec: paired, then "not secure", then gone after
 * a reload). Proof it is the same T3: its websocket-ticket endpoint takes this pairing's token.
 * Chrome asks once for "this computer" access; denied (or asked before and never allowed), the
 * network address stays.
 */
export async function onThisComputer(session: Session, onAsk?: () => void): Promise<Session> {
  let url: URL;
  try {
    url = new URL(session.origin);
  } catch {
    return session;
  }
  if (url.protocol !== "http:" || !PRIVATE.test(url.hostname) || url.pathname.replace(/\/+$/, "") !== "") return session;
  const loopback = `http://127.0.0.1:${url.port || "80"}`;
  const permission = await localNetworkPermission(loopback);
  if (permission?.state === "denied") return session;
  const prompt = permission?.state === "prompt";
  if (prompt) {
    if (localStorage.getItem(LOOPBACK_ASKED_KEY) === session.origin) return session;
    localStorage.setItem(LOOPBACK_ASKED_KEY, session.origin);
    onAsk?.();
  }
  try {
    const response = await localFetch(t3Url(loopback, "/api/auth/websocket-ticket/rpc"), {
      method: "POST",
      headers: { authorization: `Bearer ${session.accessToken}` },
      // While Chrome's prompt is up the request waits on the user.
      ...(prompt ? {} : { signal: AbortSignal.timeout(3_000) }),
    });
    if (!response.ok) return session;
  } catch {
    return session;
  }
  const moved = { ...session, origin: loopback };
  localStorage.setItem(SESSION_KEY, JSON.stringify(moved));
  const threadId = readBrainThread(session.origin);
  if (threadId !== null) saveBrainThread(loopback, threadId);
  localStorage.removeItem(LOOPBACK_ASKED_KEY);
  return moved;
}

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onChunk?: (value: never) => void;
};

/** How often the socket pings T3 (its RPC server answers every Ping with a Pong). */
export const PING_EVERY_MS = 10_000;
/** A ping unanswered this long means the socket is dead even if the browser still calls it open. */
export const PONG_TIMEOUT_MS = 6_000;

/** One RPC socket. `request` resolves with the Exit's value; `stream` calls back per chunk. */
export class T3Socket {
  #ws: WebSocket | null = null;
  #nextId = 1;
  #pending = new Map<string, Pending>();
  #ping: ReturnType<typeof setInterval> | undefined;
  // A phone on mobile data (or NetBird after a network switch, or a tab iOS froze) can keep a socket
  // "open" that carries nothing: every request on it waited forever, so held words never went and
  // nothing reconnected (9 Dec). Every message from T3 counts as heard; a ping that goes unanswered
  // drops the socket, and onClose reconnects.
  #heardAt = 0;
  #pingAt = 0;
  #tickAt = 0;
  #dropped = false;
  #heard = new Set<(heard: boolean) => void>();
  onClose = () => {};

  readonly session: Session;

  constructor(session: Session) {
    this.session = session;
  }

  /**
   * Opens the socket. `timeoutMs` bounds each step, so a T3 that never answers fails instead of
   * hanging; leave it out while Chrome's local network prompt may be up, which holds the request.
   */
  async connect(timeoutMs?: number) {
    let ticketResponse: Response;
    try {
      ticketResponse = await localFetch(t3Url(this.session.origin, "/api/auth/websocket-ticket/rpc"), {
        method: "POST",
        headers: { authorization: `Bearer ${this.session.accessToken}` },
        ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
      });
    } catch {
      const { origin } = this.session;
      throw new Error(
        (isLocalOrigin(origin) ? localNetworkProblem(await localNetworkPermission(origin)) : null) ??
          unreachable(origin),
      );
    }
    if (ticketResponse.status === 401) throw new Error("T3 no longer accepts this pairing: pair again in the settings.");
    if (!ticketResponse.ok) throw new Error(`T3 answered ${ticketResponse.status}.`);
    const { ticket } = await ticketResponse.json();
    const url = new URL(t3Url(this.session.origin.replace(/^http/, "ws"), "/ws"));
    url.searchParams.set("orchestrationProtocol", String(PROTOCOL));
    url.searchParams.set("wsTicket", ticket);
    const ws = new WebSocket(url);
    this.#ws = ws;
    await new Promise((resolve, reject) => {
      const timer = timeoutMs
        ? setTimeout(() => {
            ws.close();
            reject(new Error("T3 Code did not answer."));
          }, timeoutMs)
        : undefined;
      ws.addEventListener("open", () => resolve(clearTimeout(timer)), { once: true });
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("The T3 socket failed to open."));
        },
        { once: true },
      );
    });
    ws.addEventListener("message", (event) => this.#onMessage(String(event.data)));
    ws.addEventListener("close", () => this.#drop());
    this.#heardAt = this.#tickAt = Date.now();
    this.#ping = setInterval(() => this.#tick(), PING_EVERY_MS);
  }

  /**
   * Whether T3 still answers on this socket: a Ping, and any message back within `timeoutMs`.
   * A socket that stays quiet is dropped (onClose runs, so the harness reconnects).
   */
  async alive(timeoutMs = PONG_TIMEOUT_MS): Promise<boolean> {
    if (!this.open) return false;
    const since = Date.now();
    const heard = await new Promise<boolean>((resolve) => {
      const done = (answered: boolean) => {
        clearTimeout(timer);
        this.#heard.delete(done);
        resolve(answered);
      };
      const timer = setTimeout(() => {
        this.#heard.delete(done);
        resolve(this.#heardAt > since);
      }, timeoutMs);
      this.#heard.add(done);
      this.#sendPing();
    });
    if (!heard) this.#drop();
    return heard && this.open;
  }

  #sendPing() {
    // The oldest ping still unanswered is the one that counts.
    if (this.#pingAt <= this.#heardAt) this.#pingAt = Date.now();
    this.#send({ _tag: "Ping" });
  }

  #tick() {
    const now = Date.now();
    // Back from a frozen tab (iOS stops timers in the background): ask again before judging.
    const resumed = now - this.#tickAt > PING_EVERY_MS * 2;
    this.#tickAt = now;
    if (resumed) {
      // Whatever went unanswered before the freeze doesn't count: this ping is the one judged.
      this.#pingAt = now;
      this.#send({ _tag: "Ping" });
      return;
    }
    if (this.#pingAt > this.#heardAt && now - this.#pingAt >= PONG_TIMEOUT_MS) {
      this.#drop();
      return;
    }
    this.#sendPing();
  }

  /** Gone (closed by T3, the network or a silent link): every waiting request fails once, onClose runs once. */
  #drop() {
    if (this.#dropped) return;
    this.#dropped = true;
    clearInterval(this.#ping);
    for (const pending of this.#pending.values()) pending.reject(new Error(SOCKET_CLOSED));
    this.#pending.clear();
    for (const done of this.#heard) done(false);
    this.#heard.clear();
    const onClose = this.onClose;
    this.onClose = () => {};
    try {
      this.#ws?.close();
    } catch {
      // Closing a socket that never opened: nothing to do.
    }
    onClose();
  }

  /** Whether requests can go out now (false from the moment it starts closing). */
  get open() {
    return !this.#dropped && this.#ws?.readyState === WebSocket.OPEN;
  }

  close() {
    this.onClose = () => {};
    this.#drop();
  }

  #send(message: unknown) {
    if (this.open) this.#ws!.send(JSON.stringify(message));
  }

  #onMessage(raw: string) {
    this.#heardAt = Date.now();
    for (const done of this.#heard) done(true);
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    const pending = this.#pending.get(String(message.requestId));
    if (message._tag === "Chunk" && pending) {
      for (const value of message.values) pending.onChunk?.(value as never);
      this.#send({ _tag: "Ack", requestId: message.requestId });
    } else if (message._tag === "Exit" && pending) {
      this.#pending.delete(String(message.requestId));
      if (message.exit._tag === "Success") pending.resolve(message.exit.value);
      else pending.reject(new Error(describeCause(message.exit.cause)));
    }
  }

  #call<T>(tag: string, payload: unknown, onChunk?: (value: T) => void) {
    const id = String(this.#nextId++);
    const done = new Promise<unknown>((resolve, reject) => {
      if (!this.open) return reject(new Error(SOCKET_CLOSED));
      this.#pending.set(id, { resolve, reject, onChunk: onChunk as Pending["onChunk"] });
      this.#send({ _tag: "Request", id, tag, payload, headers: [] });
    });
    return { id, done };
  }

  request<T>(tag: string, payload: unknown) {
    return this.#call(tag, payload).done as Promise<T>;
  }

  /** Streams chunks until `stop()`. */
  stream<T>(tag: string, payload: unknown, onChunk: (value: T) => void) {
    const { id, done } = this.#call(tag, payload, onChunk);
    done.catch(() => {});
    return {
      done,
      stop: () => {
        this.#pending.delete(id);
        this.#send({ _tag: "Interrupt", requestId: id, interruptors: [] });
      },
    };
  }

  dispatch(command: Record<string, unknown>) {
    return this.request("orchestration.dispatchCommand", { commandId: uuid(), ...command });
  }
}

export const SOCKET_CLOSED = "T3 socket closed";

function describeCause(cause: unknown) {
  const first = Array.isArray(cause) ? cause[0] : undefined;
  if (first?._tag === "Fail") return first.error?.message ?? JSON.stringify(first.error);
  if (first?._tag === "Die") return String(first.defect?.message ?? first.defect);
  return "interrupted";
}

export const uuid = () => crypto.randomUUID();

export type ModelSelection = { instanceId: string; model: string };
export type Project = {
  id: string;
  title: string;
  workspaceRoot: string;
  defaultModelSelection: ModelSelection | null;
  archivedAt?: string | null;
};
export type ThreadShell = {
  id: string;
  projectId: string;
  title: string;
  updatedAt?: string;
  modelSelection?: ModelSelection | null;
};
/** A model and its own options (effort, fast mode…), as T3 describes them. */
export type ProviderModel = { slug: string; name: string; options: never[] };
export type Provider = { instanceId: string; name: string; models: ProviderModel[] };

/** Every project and thread, once. */
export function readShell(socket: T3Socket) {
  return new Promise<{ projects: Project[]; threads: ThreadShell[] }>((resolve, reject) => {
    const sub = socket.stream<{ kind: string; snapshot?: never }>(
      "orchestration.subscribeShell",
      {},
      (chunk) => {
        if (chunk.kind !== "snapshot") return;
        sub.stop();
        resolve(chunk.snapshot as never);
      },
    );
    sub.done.catch(reject);
  });
}

/** Projects, threads and models once, for the picker. */
export async function readWorkspace(socket: T3Socket) {
  const snapshot = await readShell(socket);
  const config = await socket.request<{
    environment?: { label?: string; serverVersion?: string };
    settings?: { defaultModelSelection?: ModelSelection };
    providers: {
      instanceId: string;
      displayName?: string;
      driver: string;
      enabled: boolean;
      installed: boolean;
      models: { slug: string; name: string; capabilities?: { optionDescriptors?: never[] } }[];
    }[];
  }>("server.getConfig", {});
  const providers: Provider[] = config.providers
    .filter((p) => p.enabled && p.installed && p.models.length > 0)
    .map((p) => ({
      instanceId: p.instanceId,
      name: p.displayName ?? p.driver,
      models: p.models.map((m) => ({
        slug: m.slug,
        name: m.name,
        options: m.capabilities?.optionDescriptors ?? [],
      })),
    }));
  return {
    label: config.environment?.label ?? "T3 Code",
    version: config.environment?.serverVersion ?? null,
    projects: snapshot.projects,
    threads: [...snapshot.threads].sort((a, b) =>
      String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")),
    ),
    providers,
    defaultModel: config.settings?.defaultModelSelection ?? null,
  };
}

/** How long T3 takes to answer one small request, in ms: the check that the link works. */
export async function pingServer(socket: T3Socket) {
  const startedAt = performance.now();
  await socket.request("server.getConfig", {});
  return Math.round(performance.now() - startedAt);
}

export const LALALA_PROJECT = "lalala";
export const VOICE_THREAD_TITLE = "voice (lalala.talk)";

/**
 * lalala's own project, `~/lalala` on the paired machine (T3 expands `~` and makes the folder),
 * found by its title or made once; an archived one comes back.
 */
export async function ensureLalalaProject(socket: T3Socket, projects: Project[], name = LALALA_PROJECT) {
  const own = projects.filter((p) => p.title === name);
  const live = own.find((p) => !p.archivedAt);
  if (live) return { project: live, created: false };
  const archived = own[0];
  const project = archived
    ? await socket.request<Project>("projects.mutate", {
        type: "project.update",
        commandId: uuid(),
        projectId: archived.id,
        archived: false,
      })
    : await socket.request<Project>("projects.mutate", {
        type: "project.create",
        commandId: uuid(),
        projectId: uuid(),
        title: name,
        workspaceRoot: `~/${name}`,
        createWorkspaceRootIfMissing: true,
      });
  return { project, created: !archived };
}

export async function launchVoiceThread(
  socket: T3Socket,
  projectId: string,
  modelSelection: ModelSelection,
) {
  const result = await socket.request<{ threadId: string }>("orchestration.launchThread", {
    commandId: uuid(),
    creationSource: "web",
    projectId,
    title: VOICE_THREAD_TITLE,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    workspaceStrategy: { type: "root" },
  });
  return result.threadId;
}

