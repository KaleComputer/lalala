// lalala.talk's harness: the tab itself follows the brain thread on the visitor's own T3 Code
// (paired in the settings' Connection section) and sends turns to it, speaking the same events as vite/t3bridge.mjs.
import type { HarnessAdapter, HarnessLiveThread, HarnessModelSelection, HarnessThread } from "..";
import { chatUserText } from "../../chatText";
import {
  type RawDelegateThread,
  createBrowserDelegateTracker,
  isBrainDelegateThread,
  isShellThreadActive,
} from "../../agents/model";
import {
  type Inbox,
  type InboxChange,
  applyInboxChange,
  captureInbox,
  inboxTrigger,
  mergeInbox,
  parseInbox,
} from "../../inbox/capture";
import { topicsCardOn } from "../../topics/cardOn";
import {
  type TopicChange,
  type TopicReply,
  type Topics,
  applyTopicChange,
  parseTopics,
  syncTopics,
} from "../../topics/model";
import { isLocalOrigin } from "../../pairing";
import { syncedSettings } from "../../settingsStore";
import {
  ACTIVE_RUN,
  endedTurn,
  activeSinceOf,
  type RawMessage,
  type RawRun,
  type RawUsage,
  type SlimCompactionItem,
  type SlimRun,
  collectCompactionItems,
  deriveBrainContext,
  isCompactionMessage,
  slimCompactionItem,
  slimRun,
} from "./compaction";
import { rememberImageDensity, rememberImageRatio, rememberThumb } from "../../v3/imageCache";
import { readImageDensity } from "../../v3/imageDensity";
import { type BrainQueue, type QueueRun, type RawQueueMessage, queueOf, steerQueued } from "./queue";
import { type RowAttachment, agentThreadsOf, isStreaming, slimAttachments, slimProviders, wasCut } from "./rows";
import {
  ALLOW_LOCAL_NETWORK,
  type Project,
  SOCKET_CLOSED,
  T3Socket,
  localNetworkPermission,
  localNetworkProblem,
  onThisComputer,
  readBrainThread,
  readSession,
  readShell,
  t3Url,
  uuid,
} from "./t3";

const MAX_ROWS = 400;
// T3 starts immediately when idle. Leave deliveryIntent unset: "auto" overrides this
// mode and can steer the provider mid-reply, truncating the written message.
const CHAT_DISPATCH = { type: "queue_after_active" } as const;
// Words the user said go into the running turn at once (Tim, 30 Dec: queued since 28 Dec, they waited
// for it to end). "auto" is T3's own choice under its lock: steer a turn that runs, start when idle, and
// queue behind one that is only just starting or compacting (steerMessage takes it from there).
const SPOKEN_DISPATCH = { deliveryIntent: "auto", dispatchMode: { type: "start_immediately" } } as const;
/** How long spoken words that T3 queued wait for their turn to be steerable; then they stay queued. */
const SPOKEN_STEER_WAIT_MS = 60_000;
// A chat picture's thumbnail width: the phone's column (v3's chat).
const THUMB_WIDTH = 640;
// A message's words may ride only on its message (`textOmitted`): this many recent texts are kept.
const MAX_MESSAGE_TEXTS = 600;
/** The Agents tab's detail view: an agent thread's last messages. */
const AGENT_THREAD_ROWS = 80;
// A thread open in the chat instead of the brain (watchThread): its stream is opened again after this.
const RECONNECT_THREAD_MS = 2_000;
// T3's own texts for a secret card that can't be answered; anything else gets the generic line, so
// nothing T3 says back (which could quote the request) reaches the page.
const SECRET_FAILURES: Record<string, string> = {
  load_failed: "Could not load the secret request.",
  not_found: "This secret request no longer exists.",
  already_answered: "This secret request was already answered.",
  agent_stopped: "The agent that asked has stopped, so this secret can't be used.",
  store_failed: "Could not store the secret.",
  record_failed: "Saved the secret, but could not update the request.",
};
const SECRET_FAILED = "Could not answer the request. Try again.";
// T3's secret cards (`request_secret`): a thread's shell names its waiting card by this turn item id.
const SECRET_ITEM = "turn-item:secret-request:";

type SecretItem = {
  id: string;
  type?: string;
  threadId?: string;
  runId?: string | null;
  secretStatus?: string;
  label?: string;
  reason?: string;
  placeholder?: string | null;
  delivery?: string;
};
/** A secret card as the page shows it (src/t3/bridgeState.ts's SecretAsk): never a value. */
const askOf = (thread: { id: string; title?: string | null }, item: SecretItem) => ({
  threadId: thread.id,
  turnItemId: item.id,
  thread: thread.title ?? "",
  label: item.label ?? "",
  reason: item.reason ?? "",
  placeholder: item.placeholder ?? null,
  file: item.delivery === "file",
});
type Ask = ReturnType<typeof askOf>;
const STEP_TIMEOUT_MS = 10_000;
const RETRY_MS = [1_000, 2_000, 5_000, 10_000];
// How long a turn waits for a dropped link to come back before it fails.
const SEND_WAIT_MS = 15_000;

type ProviderTurn = { providerThreadId: string; tokenUsage?: RawUsage };

type Item = {
  id: string;
  type: string;
  text?: string;
  textOmitted?: boolean;
  attachments?: unknown;
  toolName?: string;
  input?: unknown;
  output?: unknown;
  streaming?: boolean;
  parentItemId?: string | null;
  messageId?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  updatedAt?: string | null;
  runId?: string | null;
  status?: string;
  title?: string | null;
  summary?: string;
  label?: string | null;
  childThreadId?: string | null;
  subagentThreadId?: string | null;
  targetThreadId?: string | null;
  source?: { kind?: string; childThreadId?: string };
  retry?: unknown;
  context?: { records?: { contextId?: string }[] };
  modelSwitch?: unknown;
};
type Thread = {
  id: string;
  projectId: string;
  title: string;
  createdAt: string;
  runtimeMode: string;
  interactionMode: string;
  activeProviderThreadId?: string | null;
  modelSelection?: HarnessModelSelection | null;
  providerInstanceId?: string | null;
};

/** A message's words: on the item, or only on its message when T3 left them off the item. */
const wordsOf = (item: Item, texts: ReadonlyMap<string, string>) =>
  item.text || (item.textOmitted && item.messageId ? (texts.get(item.messageId) ?? "") : "");

// The page only reads these fields (VoiceHost, brief.ts, v3's chat), as from the app's bridge
// (vite/t3bridge.mjs's slim, with ./rows.ts). `urlOf`: where this tab loads an attachment.
const slim = (
  visibility: string,
  item: Item,
  texts: ReadonlyMap<string, string>,
  urlOf: (id: string) => string,
) => ({
  visibility,
  item: {
    agentThreads: agentThreadsOf(item),
    // The user's own send commands are the app's (its .env); lalala.talk has none.
    sent: null,
    id: item.id,
    type: item.type,
    text:
      item.type === "assistant_message"
        ? wordsOf(item, texts)
        : // The user's own words as the chat shows them, without what the page added for the brain.
          item.type === "user_message"
          ? chatUserText(wordsOf(item, texts))
          : "",
    // The pictures and files that went with a message, loaded from the paired T3.
    attachments:
      item.type === "user_message" || item.type === "assistant_message"
        ? slimAttachments(item.attachments, urlOf)
        : [],
    streaming: isStreaming(item),
    cut: wasCut(item),
    parentItemId: item.parentItemId ?? null,
    // The user's message by its id: replies that start after it answer it, before it never play.
    messageId: item.type === "user_message" ? (item.messageId ?? null) : null,
    briefId:
      item.type === "user_message"
        ? (item.context?.records?.find((record) => record.contextId?.startsWith("lalala-brief-"))
            ?.contextId ?? null)
        : null,
    // The message that went with a new model: the brain's rules go again (brief.ts).
    modelSwitch: item.type === "user_message" && item.modelSwitch != null,
    startedAt: item.startedAt ?? null,
    updatedAt: item.updatedAt ?? item.startedAt ?? new Date(0).toISOString(),
    // The away inbox's (src/voice/inbox/capture.ts): which run, and what came in from outside.
    runId: item.runId ?? null,
    trigger: inboxTrigger(item),
    retrying: item.type === "error" && item.status === "running" && item.retry != null,
  },
});
type Row = ReturnType<typeof slim>;

// The away inbox: here in this browser, and in the brain's project so the brain (and the user's
// other browsers) read the same one. No server keeps it: it fills from the thread while a tab is open.
const INBOX_FILE = ".lalala/inbox.json";
const INBOX_WRITE_MS = 2_000;
const inboxKey = (threadId: string) => `lalala:inbox:${threadId}`;
function readLocalInbox(threadId: string): Inbox {
  try {
    return parseInbox(JSON.parse(localStorage.getItem(inboxKey(threadId)) ?? "null"));
  } catch {
    return parseInbox(null);
  }
}

// The topics (topics/model.ts): only lalala.talk's tab keeps them (the app's server keeps its own),
// here and in the brain's project so the brain reads the same list. Only while a Topics card is on.
const KEEPS_TOPICS = import.meta.env?.LALALA_HOST === "site";
const TOPICS_FILE = ".lalala/topics.json";
const topicsKey = (threadId: string) => `lalala:topics:${threadId}`;
function readLocalTopics(threadId: string): Topics {
  try {
    return parseTopics(JSON.parse(localStorage.getItem(topicsKey(threadId)) ?? "null"));
  } catch {
    return parseTopics(null);
  }
}

/** A chat picture's thumbnail: as wide as a phone's column, made here; null when it is small already. */
async function thumbnailOf(blob: Blob, url: string): Promise<Blob | null> {
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return null;
  try {
    const [full, density] = await Promise.all([createImageBitmap(blob), readImageDensity(blob)]);
    // The chat draws a picture at its own size (never wider than the column), not the thumbnail's;
    // a retina screenshot at the size it had on screen.
    rememberImageDensity(url, density);
    rememberImageRatio(url, full.width, full.height, { original: true });
    const scale = THUMB_WIDTH / full.width;
    if (scale >= 1) {
      full.close();
      return null;
    }
    const canvas = new OffscreenCanvas(THUMB_WIDTH, Math.max(1, Math.round(full.height * scale)));
    canvas.getContext("2d")?.drawImage(full, 0, 0, canvas.width, canvas.height);
    full.close();
    return await canvas.convertToBlob({ type: "image/webp", quality: 0.85 });
  } catch {
    return null;
  }
}

/** The paired T3 and its brain thread, or null until the settings' Connection section has both. */
export function browserBrain() {
  const session = readSession();
  const threadId = session && readBrainThread(session.origin);
  return session && threadId ? { session, threadId } : null;
}

export function browserHarness(): HarnessAdapter {
  const listeners = new Set<(event: unknown) => void>();
  const state = {
    connected: false,
    error: null as string | null,
    thread: null as Thread | null,
    rows: new Map<string, Row>(),
    // Recent message texts by message id (an item may carry only `textOmitted`).
    texts: new Map<string, string>(),
    runs: new Map<string, SlimRun>(),
    // The same runs as the queue needs them, and the messages of those still waiting (queue.ts).
    queueRuns: new Map<string, QueueRun>(),
    queueMessages: new Map<string, RawQueueMessage>(),
    queueLine: "",
    // The brain's context for the page's compact-on-return (src/voice/brainCompaction.ts).
    usage: null as RawUsage | null,
    claude: false,
    compactions: new Set<string>(),
    compactionItems: new Map<string, SlimCompactionItem>(),
    contextLine: "null",
    titles: new Map<string, string>(),
    environmentId: null as string | null,
    inbox: parseInbox(null),
    topics: null as Topics | null,
    // Secret cards waiting in any thread, by turn item id; the waiting card each thread's shell
    // names, by thread id; the brain's running delegates followed for their cards (T3 leaves a
    // subagent's turn items out of the shell stream), by thread id.
    asks: new Map<string, Ask>(),
    waiting: new Map<string, string>(),
    delegates: new Map<string, () => void>(),
    // The chat's older pages (T3 sends only the newest part of a long thread): where the next one
    // starts (null: nothing older), and whether one was read (the rows then reach further back
    // than the snapshot, and are never trimmed, or a gap would open under the next page).
    history: { cursor: null as string | null, paged: false, loading: null as Promise<boolean> | null },
  };
  let socket: T3Socket | null = null;
  let started = false;
  let connecting = false;
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let permission: PermissionStatus | null = null;
  let permissionFor = "";
  const waiters = new Set<() => void>();
  // The brain thread's pictures and files, fetched once from the paired T3 into this tab (a blob
  // URL: the page's cross-origin isolation would block T3's own URL in an <img>).
  const attachmentUrls = new Map<string, string>();
  const attachmentsLoading = new Set<string>();
  const urlOf = (id: string) => attachmentUrls.get(id) ?? "";
  const keepText = (id: string, text: unknown) => {
    if (typeof text !== "string") return;
    state.texts.delete(id);
    state.texts.set(id, text);
    while (state.texts.size > MAX_MESSAGE_TEXTS) state.texts.delete(state.texts.keys().next().value!);
  };
  /** Loads the row's attachments not here yet; each one in shows the row again. */
  const loadAttachments = (attachments: ReadonlyArray<RowAttachment>) => {
    for (const attachment of attachments) {
      if (attachmentUrls.has(attachment.id) || attachmentsLoading.has(attachment.id)) continue;
      attachmentsLoading.add(attachment.id);
      void fetchAttachment(attachment)
        .then((url) => {
          attachmentUrls.set(attachment.id, url);
          for (const [id, current] of state.rows) {
            if (!current.item.attachments.some((a) => a.id === attachment.id)) continue;
            const next: Row = {
              ...current,
              item: {
                ...current.item,
                attachments: current.item.attachments.map((a) => ({ ...a, url: urlOf(a.id) })),
              },
            };
            state.rows.set(id, next);
            emit({ type: "row", row: next });
          }
          emitQueue();
        })
        .catch(() => {
          // Not reachable now: the next snapshot (a reconnect) asks again.
        })
        .finally(() => attachmentsLoading.delete(attachment.id));
    }
  };
  async function fetchAttachment(attachment: RowAttachment) {
    if (brain === null) throw new Error("Not paired with T3 Code yet");
    const link = await linked();
    const minted = await link.request<{ relativeUrl: string }>("assets.createUrl", {
      resource: { _tag: "attachment", attachmentId: attachment.id, disposition: "inline" },
    });
    const response = await fetch(t3Url(brain.session.origin, minted.relativeUrl), { cache: "force-cache" });
    if (!response.ok) throw new Error(`T3 answered ${response.status}`);
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    // Its thumbnail first, so the chat draws the small copy from the start.
    const thumb =
      attachment.type === "image" || attachment.mimeType.startsWith("image/") ? await thumbnailOf(blob, url) : null;
    if (thumb !== null) rememberThumb(url, URL.createObjectURL(thumb));
    return url;
  }

  const active = () => [...state.runs.values()].some((run) => ACTIVE_RUN.has(run.status));
  const context = () => deriveBrainContext(state);
  const queue = (): BrainQueue => queueOf(state.queueRuns, state.queueMessages, urlOf);
  const waits = (messageId: string) => {
    for (const run of state.queueRuns.values()) if (run.status === "queued" && run.userMessageId === messageId) return true;
    return false;
  };
  /** What waits behind the running turn, when it changed. */
  const emitQueue = () => {
    const view = queue();
    const line = JSON.stringify(view);
    if (line === state.queueLine) return;
    state.queueLine = line;
    emit({ type: "queue", queue: view });
    for (const message of view.messages) loadAttachments(message.attachments);
  };
  const steering = new Map<string, Promise<void>>();
  // Newest report of the thread's active provider session.
  const takeUsage = (turn: ProviderTurn) => {
    if (turn.tokenUsage === undefined) return;
    if (turn.providerThreadId !== state.thread?.activeProviderThreadId) return;
    if (
      state.usage !== null &&
      Date.parse(turn.tokenUsage.updatedAt) < Date.parse(state.usage.updatedAt)
    ) {
      return;
    }
    state.usage = turn.tokenUsage;
  };
  const brain = browserBrain();
  // VoiceHost matches the bridge's workspace with its config's; the thread is the whole workspace here.
  const workspaceRoot = brain ? `t3:${brain.threadId}` : null;
  if (brain) state.inbox = readLocalInbox(brain.threadId);
  if (brain && KEEPS_TOPICS) state.topics = readLocalTopics(brain.threadId);
  const inboxView = () => ({ ...state.inbox, digest: false });
  const emit = (event: unknown) => {
    for (const listener of listeners) listener(event);
  };
  const inboxContext = {
    titleOf: (threadId: string) => state.titles.get(threadId) ?? null,
    linkOf: (threadId: string) =>
      brain && state.environmentId
        ? `${brain.session.origin}/${state.environmentId}/${encodeURIComponent(threadId)}`
        : null,
  };
  let inboxTimer: ReturnType<typeof setTimeout> | undefined;
  let inboxRead = false;
  let shellProjects: Project[] | null = null;
  const setInbox = (next: Inbox) => {
    if (next === state.inbox || brain === null) return;
    state.inbox = next;
    try {
      localStorage.setItem(inboxKey(brain.threadId), JSON.stringify(next));
    } catch {
      // No storage: the project's file still has it.
    }
    emit({ type: "inbox", inbox: inboxView() });
    clearTimeout(inboxTimer);
    inboxTimer = setTimeout(() => void writeInbox(), INBOX_WRITE_MS);
  };
  // Read-merge-write: another browser may have written since; an item stays heard once it was.
  // Only while the away inbox (Labs) is on: nothing lands in the brain's project otherwise.
  async function writeInbox() {
    if (!socket?.open || !syncedSettings().labs.awayInbox) return;
    try {
      const link = socket;
      const root = await rootOf(link);
      const file = await link.request<{ contents: string; exists?: boolean }>("projects.readFile", {
        cwd: root,
        relativePath: INBOX_FILE,
        allowMissing: true,
      });
      const there = file.exists === false ? parseInbox(null) : parseInbox(JSON.parse(file.contents));
      const merged = mergeInbox(state.inbox, there);
      await link.request("projects.writeFile", {
        cwd: root,
        relativePath: INBOX_FILE,
        contents: JSON.stringify(merged, null, 1),
      });
      if (merged.items.length !== state.inbox.items.length) setInbox(merged);
    } catch {
      // The next change writes it again.
    }
  }
  let topicsTimer: ReturnType<typeof setTimeout> | undefined;
  const setTopics = (next: Topics) => {
    if (next === state.topics || brain === null || state.topics === null) return;
    state.topics = next;
    try {
      localStorage.setItem(topicsKey(brain.threadId), JSON.stringify(next));
    } catch {
      // No storage: the project's file still has it.
    }
    emit({ type: "topics", topics: next });
    clearTimeout(topicsTimer);
    topicsTimer = setTimeout(() => void writeTopics(), INBOX_WRITE_MS);
  };
  async function writeTopics() {
    if (!socket?.open || state.topics === null || !topicsCardOn()) return;
    try {
      const link = socket;
      await link.request("projects.writeFile", {
        cwd: await rootOf(link),
        relativePath: TOPICS_FILE,
        contents: JSON.stringify(state.topics, null, 1),
      });
    } catch {
      // The next change writes it again.
    }
  }
  /** The brain's finished replies' tags and the inbox's results into the topics. */
  const takeTopics = () => {
    if (state.topics === null) return;
    const replies: TopicReply[] = [];
    for (const { item } of state.rows.values()) {
      if (item.type !== "assistant_message" || item.parentItemId !== null || item.streaming) continue;
      replies.push({ id: item.id, text: item.text, at: item.startedAt ?? item.updatedAt });
    }
    setTopics(syncTopics(state.topics, replies, state.inbox));
  };
  const emitAsks = () => emit({ type: "asks", asks: [...state.asks.values()] });
  const forgetAsks = () => {
    for (const stop of state.delegates.values()) stop();
    state.delegates.clear();
    state.waiting.clear();
    if (state.asks.size === 0) return;
    state.asks.clear();
    emitAsks();
  };
  /** One thread's shell: its waiting secret card, and a running delegate of the brain followed for its own. */
  const takeShellAsks = (thread: RawDelegateThread & { removed?: boolean }) => {
    const link = socket;
    if (link === null) return;
    followDelegateAsks(link, thread);
    const pending = thread.removed ? null : thread.pendingRuntimeRequest?.id;
    const itemId = typeof pending === "string" && pending.startsWith(SECRET_ITEM) ? pending : null;
    const was = state.waiting.get(thread.id) ?? null;
    if (was === itemId) return;
    if (itemId === null) state.waiting.delete(thread.id);
    else state.waiting.set(thread.id, itemId);
    if (was !== null && state.asks.delete(was)) emitAsks();
    if (itemId === null) return;
    link
      .request<{ item?: SecretItem }>("orchestration.getTurnItem", { threadId: thread.id, itemId })
      .then(({ item }) => {
        if (socket !== link || state.waiting.get(thread.id) !== itemId) return;
        if (item?.type !== "secret_request" || item.secretStatus !== "pending") return;
        state.asks.set(itemId, askOf(thread, item));
        emitAsks();
      })
      .catch(() => {
        // The next change to this thread's shell reads it again.
        if (state.waiting.get(thread.id) === itemId) state.waiting.delete(thread.id);
      });
  };
  const followDelegateAsks = (link: T3Socket, thread: RawDelegateThread & { removed?: boolean }) => {
    const running =
      !thread.removed && brain !== null && isBrainDelegateThread(thread, brain.threadId) && isShellThreadActive(thread);
    const followed = state.delegates.get(thread.id);
    if (!running) {
      if (followed === undefined) return;
      followed();
      state.delegates.delete(thread.id);
      let dropped = false;
      for (const [id, ask] of state.asks) {
        if (ask.threadId === thread.id && state.asks.delete(id)) dropped = true;
      }
      if (dropped) emitAsks();
      return;
    }
    if (followed !== undefined) return;
    const take = (item: SecretItem | undefined, runId?: string | null) => {
      if (item?.type !== "secret_request" || item.threadId !== thread.id) return;
      // An old card of a run that died without closing it stays pending forever: only this run's.
      const waits = item.secretStatus === "pending" && (runId == null || item.runId === runId);
      if (waits ? state.asks.has(item.id) : !state.asks.delete(item.id)) return;
      if (waits) state.asks.set(item.id, askOf(thread, item));
      emitAsks();
    };
    const sub = link.stream<{
      kind: string;
      projection?: { turnItems?: SecretItem[]; visibleTurnItems?: { item: SecretItem }[] };
      event?: { type: string; payload: SecretItem };
    }>("orchestration.subscribeThread", { threadId: thread.id, acceptBoundedSnapshot: true }, (chunk) => {
      if (state.delegates.get(thread.id) !== stop) return;
      if (chunk.kind === "snapshot") {
        const items = chunk.projection?.turnItems ?? chunk.projection?.visibleTurnItems?.map((row) => row.item) ?? [];
        for (const item of items) take(item, thread.activeRunId);
      } else if (chunk.kind === "event" && chunk.event?.type === "turn-item.updated") {
        take(chunk.event.payload);
      }
    });
    const stop = () => sub.stop();
    state.delegates.set(thread.id, stop);
    sub.done.catch(() => {}).finally(() => {
      if (state.delegates.get(thread.id) === stop) state.delegates.delete(thread.id);
    });
  };
  const tracker = createBrowserDelegateTracker<Project, RawDelegateThread>({
    brainThreadId: brain?.threadId ?? "",
    titleOf: inboxContext.titleOf,
    linkOf: inboxContext.linkOf,
    onTitle: (threadId, title) => state.titles.set(threadId, title),
    onAgents: (agents) => emit({ type: "agents", agents }),
    onShellThread: (link, thread) => {
      if (link === socket) takeShellAsks(thread);
    },
    onShellSnapshot: (snapshot) => {
      if (snapshot.projects.length > 0) shellProjects = snapshot.projects;
      if (inboxRead) takeInbox();
    },
  });
  const hello = () => ({
    type: "hello",
    connected: state.connected,
    error: state.error,
    workspaceRoot,
    shell: state.thread && { ...state.thread, active: active(), activeSince: activeSinceOf(state.runs.values()) },
    rows: [...state.rows.values()],
    older: state.history.cursor !== null,
    context: context(),
    queue: queue(),
    agents: tracker.view(),
    inbox: inboxView(),
    ...(state.topics ? { topics: state.topics } : {}),
    asks: [...state.asks.values()],
  });
  // The first capture in this browser and project finds what the thread already holds: that came
  // before the inbox, so it is heard.
  const takeInbox = (seed = false) => {
    const next = captureInbox(state.inbox, state.rows.values(), inboxContext);
    setInbox(seed ? applyInboxChange(next, { heard: "all" }) : next);
    takeTopics();
  };
  // Once per connection: server config for links/shell flags, live shell stream for running
  // delegates and titles, and the project's away-inbox file.
  async function readInboxContext(link: T3Socket) {
    let config: {
      environment?: { environmentId?: string };
      shellThreadFamilies?: boolean;
      shellOlderSettled?: boolean;
    } | null = null;
    try {
      config = await link.request<{
        environment?: { environmentId?: string };
        shellThreadFamilies?: boolean;
        shellOlderSettled?: boolean;
      }>("server.getConfig", {});
      if (socket !== link) return;
      state.environmentId = config.environment?.environmentId ?? null;
      tracker.refreshLinks();
    } catch {
      // Links and shell flags are extras: still follow the shell stream below.
    }
    if (socket !== link) return;
    tracker.startShell(link, config ?? undefined);
    try {
      if (!inboxRead) {
        const contents = await rootOf(link).then((cwd) =>
          link.request<{ contents: string; exists?: boolean }>("projects.readFile", {
            cwd,
            relativePath: INBOX_FILE,
            allowMissing: true,
          }),
        );
        if (socket !== link) return;
        const there = contents.exists === false ? null : parseInbox(JSON.parse(contents.contents));
        inboxRead = true;
        if (there) setInbox(mergeInbox(state.inbox, there));
        return takeInbox(there === null && state.inbox.items.length === 0);
      }
    } catch {
      // The project's copy is an extra: items still come in under their kind.
    }
    if (socket !== link) return;
    inboxRead = true;
    takeInbox();
  }
  const emitContext = () => {
    const line = JSON.stringify(context());
    if (line === state.contextLine) return;
    state.contextLine = line;
    emit({ type: "context", context: JSON.parse(line) });
  };

  const fail = (message: string) => {
    state.connected = false;
    state.error = message;
    emit(hello());
  };

  // Retries until T3 answers again; Chrome granting local network access, the network coming back,
  // or the tab coming back into view retries right away.
  const later = () => {
    clearTimeout(retry);
    if (!started) return;
    retry = setTimeout(connect, RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]);
    failures += 1;
  };
  const now = () => {
    if (!started || socket !== null || connecting) return;
    clearTimeout(retry);
    void connect();
  };
  // Back in view or back online: a socket that still looks open is asked whether T3 answers on it
  // (a dead one drops and reconnects); none at all connects right away.
  const check = () => {
    if (socket !== null) void socket.alive();
    else now();
  };
  const onVisible = () => {
    if (document.visibilityState === "visible") check();
  };

  async function connect() {
    if (brain === null) return fail("Not paired with T3 Code yet");
    if (connecting || socket !== null) return;
    connecting = true;
    try {
      // Only a plain-http T3 on this network needs Chrome's local network permission.
      if (isLocalOrigin(brain.session.origin)) {
        // Paired at this computer's network address: loopback from now on (t3.ts onThisComputer).
        const moved = await onThisComputer(brain.session, () => fail(ALLOW_LOCAL_NETWORK));
        if (moved !== brain.session) {
          brain.session = moved;
          if (permission) permission.onchange = null;
          permission = null;
        }
        // Chrome's permission for where T3 is: this computer, or another machine on the network.
        if (permission === null || permissionFor !== brain.session.origin) {
          permission = await localNetworkPermission(brain.session.origin);
          permissionFor = brain.session.origin;
        }
        if (permission) permission.onchange = now;
      }
      const problem = localNetworkProblem(permission);
      // Blocked in Chrome: nothing to try until the user allows it (onchange retries).
      if (permission?.state === "denied") return fail(problem!);
      if (problem) fail(problem);
      const next = new T3Socket(brain.session);
      // While Chrome's prompt may be up the request waits on it, so no timeout then.
      await next.connect(problem ? undefined : STEP_TIMEOUT_MS);
      if (!started) return next.close();
      socket = next;
      next.onClose = () => {
        socket = null;
        tracker.reset();
        forgetAsks();
        // Closed on purpose (the last listener left): no reconnect.
        if (!started) return;
        fail("Reconnecting to T3 Code…");
        later();
      };
      next
        .stream<{ kind: string; projection?: never; event?: { type: string; payload: never } }>(
          "orchestration.subscribeThread",
          { threadId: brain.threadId, acceptBoundedSnapshot: true },
          (chunk) => {
            if (chunk.kind === "snapshot" && chunk.projection) {
              const { historyCursor, hasMoreHistory } = chunk as { historyCursor?: string | null; hasMoreHistory?: boolean };
              const projection = chunk.projection as {
                thread: Thread;
                runs: RawRun[];
                messages: RawMessage[];
                providerThreads: { id: string; driver: string }[];
                providerTurns: ProviderTurn[];
                visibleTurnItems: { visibility: string; item: Item }[];
              };
              state.thread = projection.thread;
              state.runs = new Map(projection.runs.map((run) => [run.id, slimRun(run)]));
              state.queueRuns = new Map(projection.runs.map((run) => [run.id, run]));
              state.queueMessages = new Map(
                projection.messages.filter((message) => waits(message.id)).map((message) => [message.id, message]),
              );
              state.queueLine = "";
              state.compactions = new Set(
                projection.messages.filter(isCompactionMessage).map((message) => message.id),
              );
              state.compactionItems = collectCompactionItems(projection.visibleTurnItems);
              state.claude =
                projection.providerThreads.find(
                  (thread) => thread.id === projection.thread.activeProviderThreadId,
                )?.driver === "claudeAgent";
              state.usage = null;
              for (const turn of projection.providerTurns) takeUsage(turn);
              state.contextLine = JSON.stringify(context());
              state.texts = new Map();
              for (const message of projection.messages as { id: string; text?: unknown }[]) {
                keepText(message.id, message.text);
              }
              // A thread T3 can page holds every row from its snapshot on; one it can't is cut to
              // the newest MAX_ROWS.
              const cursor = hasMoreHistory === true && historyCursor ? historyCursor : null;
              const fresh = new Map(
                (cursor === null ? projection.visibleTurnItems.slice(-MAX_ROWS) : projection.visibleTurnItems).map(
                  (row) => [row.item.id, slim(row.visibility, row.item, state.texts, urlOf)] as const,
                ),
              );
              // A reconnect keeps the older pages already read while the new snapshot still reaches
              // back to them; otherwise the chat starts again from the snapshot.
              const first = fresh.keys().next().value;
              if (state.history.paged && first !== undefined && state.rows.has(first)) {
                const kept = new Map<string, Row>();
                for (const [id, row] of state.rows) {
                  if (id === first) break;
                  kept.set(id, row);
                }
                for (const [id, row] of fresh) kept.set(id, row);
                state.rows = kept;
              } else {
                state.rows = fresh;
                state.history = { cursor, paged: false, loading: null };
              }
              for (const row of state.rows.values()) loadAttachments(row.item.attachments);
              state.connected = true;
              state.error = null;
              failures = 0;
              void readInboxContext(next);
              emit(hello());
              emitQueue();
              for (const wake of waiters) wake();
              waiters.clear();
            } else if (chunk.kind === "event" && chunk.event) {
              const { type, payload } = chunk.event as {
                type: string;
                payload: Item &
                  RawRun &
                  ProviderTurn &
                  RawMessage &
                  Partial<Thread> & { threadId?: string; driver?: string };
              };
              if (type === "turn-item.updated" && payload.threadId === brain.threadId) {
                const row = slim("local", payload, state.texts, urlOf);
                state.rows.delete(row.item.id);
                state.rows.set(row.item.id, row);
                loadAttachments(row.item.attachments);
                if (!pageable()) {
                  while (state.rows.size > MAX_ROWS) state.rows.delete(state.rows.keys().next().value!);
                }
                emit({ type: "row", row });
                if (payload.type === "compaction") {
                  state.compactionItems.set(payload.id, slimCompactionItem(payload));
                  emitContext();
                }
                // Before the project's copy is in, the first capture (and its seed) waits for it.
                if (
                  inboxRead &&
                  (row.item.trigger !== null || (row.item.type === "assistant_message" && !row.item.streaming))
                ) {
                  takeInbox();
                }
              } else if (type === "run.created" || type === "run.updated") {
                const was = active();
                const wasSince = activeSinceOf(state.runs.values());
                const endedRunId = endedTurn(state.runs.get(payload.id), payload);
                state.runs.set(payload.id, slimRun(payload));
                state.queueRuns.set(payload.id, payload);
                if (!waits(payload.userMessageId)) state.queueMessages.delete(payload.userMessageId);
                const since = activeSinceOf(state.runs.values());
                if (endedRunId || active() !== was || since !== wasSince) {
                  emit({ type: "active", value: active(), since, endedRunId });
                }
                emitQueue();
                emitContext();
              } else if (type === "provider-turn.updated") {
                takeUsage(payload);
                emitContext();
              } else if (type === "provider-thread.updated") {
                if (payload.id === state.thread?.activeProviderThreadId) {
                  state.claude = payload.driver === "claudeAgent";
                  emitContext();
                }
              } else if (type === "message.updated") {
                keepText(payload.id, (payload as { text?: unknown }).text);
                if (payload.role === "user" && waits(payload.id)) {
                  state.queueMessages.set(payload.id, payload);
                  emitQueue();
                }
                if (isCompactionMessage(payload)) {
                  state.compactions.add(payload.id);
                  emitContext();
                }
              } else if (type === "thread.updated" && payload.id === brain.threadId) {
                if (state.thread) state.thread = { ...state.thread, ...payload };
              }
            }
          },
        )
        .done.catch((error: Error) => {
          if (socket !== next) return;
          // The thread's stream ended with the socket still up: start over on a fresh one.
          socket = null;
          tracker.reset();
          forgetAsks();
          next.close();
          fail(`T3: ${error.message}`);
          later();
        });
    } catch (error) {
      fail((error as Error).message);
      later();
    } finally {
      connecting = false;
    }
  }

  // Trimming the oldest rows would open a gap between the chat and T3's next older page.
  const pageable = () => state.history.cursor !== null || state.history.paged;

  /** The chat's next older page: T3's history endpoint, from where the rows held now begin. */
  function olderHistory(): Promise<boolean> {
    const cursor = state.history.cursor;
    if (brain === null || cursor === null) return Promise.resolve(false);
    if (state.history.loading !== null) return state.history.loading;
    const { session, threadId } = brain;
    let loading: Promise<boolean> | null = null;
    loading = (async () => {
      try {
        const query = new URLSearchParams({ cursor });
        const response = await fetch(
          t3Url(session.origin, `/api/orchestration/threads/${encodeURIComponent(threadId)}/history?${query}`),
          { headers: { authorization: `Bearer ${session.accessToken}`, "x-t3-orchestration-protocol": "2" } },
        );
        if (!response.ok) return false;
        const page = (await response.json()) as {
          items?: { visibility: string; item: Item }[];
          nextCursor?: string | null;
          hasMoreHistory?: boolean;
        };
        // A new snapshot came meanwhile (a reconnect starting over): this page no longer fits.
        if (state.history.cursor !== cursor) return false;
        const older: Row[] = [];
        for (const { visibility, item } of page.items ?? []) {
          if (state.rows.has(item.id)) continue;
          older.push(slim(visibility, item, state.texts, urlOf));
        }
        const next = new Map<string, Row>();
        for (const row of older) next.set(row.item.id, row);
        for (const [id, row] of state.rows) next.set(id, row);
        state.rows = next;
        state.history = {
          cursor: page.hasMoreHistory === true && page.nextCursor ? page.nextCursor : null,
          paged: true,
          loading: null,
        };
        emit({ type: "older", rows: older, older: state.history.cursor !== null });
        for (const row of older) loadAttachments(row.item.attachments);
        return true;
      } catch {
        return false;
      } finally {
        if (state.history.loading === loading) state.history.loading = null;
      }
    })();
    state.history.loading = loading;
    return loading;
  }

  /** The socket once the thread's snapshot is in, waiting a while for a dropped link to return. */
  async function linked() {
    if (socket?.open && state.connected) return socket;
    now();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, SEND_WAIT_MS);
      waiters.add(() => resolve(clearTimeout(timer)));
    });
    if (socket?.open && state.connected) return socket;
    throw new Error(state.error ?? "T3 Code is not answering");
  }

  // The brain thread's project folder on the paired machine, for its card files.
  let projectRoot: Promise<string> | null = null;
  const rootOf = (link: T3Socket) =>
    (projectRoot ??= (
      shellProjects !== null ? Promise.resolve({ projects: shellProjects }) : readShell(link)
    ).then(({ projects }) => {
      const root = projects.find((p) => p.id === state.thread?.projectId)?.workspaceRoot;
      if (root === undefined) throw new Error("The voice thread's project is gone");
      return root;
    })).catch((error: Error) => {
      projectRoot = null;
      throw error;
    });

  /** Any thread on the paired T3, once: its snapshot, then the subscription stops. */
  const threadSnapshot = (link: T3Socket, threadId: string) =>
    new Promise<{
      thread?: { title?: string };
      messages?: { id: string; text?: unknown }[];
      visibleTurnItems?: { visibility: string; item: Item }[];
    } | null>((resolve, reject) => {
      const sub = link.stream<{ kind: string; projection?: never }>(
        "orchestration.subscribeThread",
        { threadId, acceptBoundedSnapshot: true },
        (chunk) => {
          if (chunk.kind !== "snapshot") return;
          sub.stop();
          resolve(chunk.projection ?? null);
        },
      );
      sub.done.then(() => resolve(null), reject);
    });

  /** One waiting message into the running turn: a tap on its hand, or words the user said. */
  function steerMessage(messageId: string, spoken = false): Promise<void> {
    const already = steering.get(messageId);
    if (already !== undefined) return already;
    if (brain === null) return Promise.reject(new Error("Not paired with T3 Code yet"));
    const { threadId } = brain;
    const going = steerQueued(messageId, {
      runs: () => state.queueRuns.values(),
      ...(spoken
        ? {
            waitMs: SPOKEN_STEER_WAIT_MS,
            // Steering into a compaction makes T3 stop it: spoken words wait for its end instead.
            hold: () => context()?.compacting === true,
          }
        : {}),
      onThread: (id) => {
        for (const { item } of state.rows.values()) if (item.messageId === id) return true;
        return false;
      },
      async promote(command) {
        // No link at all is the same as one that drops: nothing is known yet, it is asked again.
        const link = await linked().catch(() => {
          throw new Error(SOCKET_CLOSED);
        });
        await link.dispatch({ type: "queued-message.promote-to-steer", threadId, ...command });
      },
      linkLost: (error) => (error as Error)?.message === SOCKET_CLOSED,
      newId: uuid,
    })
      .then(() => undefined)
      .finally(() => steering.delete(messageId));
    steering.set(messageId, going);
    return going;
  }

  async function readBrainNow() {
    const link = await linked();
    const config = await link.request<{
      settings?: { defaultModelSelection?: { instanceId: string; model: string } };
      providers: Parameters<typeof slimProviders>[0];
    }>("server.getConfig", {});
    return {
      modelSelection: state.thread?.modelSelection ?? null,
      defaultModelSelection: config.settings?.defaultModelSelection ?? null,
      providers: slimProviders(config.providers),
    };
  }

  return {
    config: async () => (workspaceRoot === null ? null : { workspaceRoot, model: null }),
    // The link check (voiceLink): T3 answers a ping on a live socket, after a reconnect if it dropped.
    async alive() {
      if (brain === null) return true;
      return (await linked()).alive();
    },
    origin: () => brain?.session.origin ?? null,
    olderHistory,
    async newBrainThread() {
      if (brain === null) throw new Error("Not paired with T3 Code yet");
      const link = await linked();
      const thread = state.thread;
      if (!thread) throw new Error("No brain thread yet");
      const { threadId } = await link.request<{ threadId: string }>("orchestration.launchThread", {
        commandId: uuid(),
        creationSource: "web",
        projectId: thread.projectId,
        title: thread.title,
        ...(thread.modelSelection ? { modelSelection: thread.modelSelection } : {}),
        runtimeMode: thread.runtimeMode ?? "full-access",
        interactionMode: thread.interactionMode ?? "default",
        workspaceStrategy: { type: "root" },
      });
      return threadId;
    },
    async configureBrain(modelSelection) {
      if (brain === null) throw new Error("Not paired with T3 Code yet");
      const link = await linked();
      const current = state.thread?.providerInstanceId ?? state.thread?.modelSelection?.instanceId;
      await link.dispatch({
        type: current === modelSelection.instanceId ? "thread.model-selection.set" : "provider.switch",
        threadId: brain.threadId,
        modelSelection,
      });
      if (state.thread) {
        state.thread = { ...state.thread, modelSelection, providerInstanceId: modelSelection.instanceId };
      }
      return readBrainNow();
    },
    brain: readBrainNow,
    async thread(threadId, options): Promise<HarnessThread> {
      const known = state.titles.get(threadId) ?? null;
      if (options?.titleOnly && known !== null) return { id: threadId, title: known, rows: [] };
      const projection = await threadSnapshot(await linked(), threadId);
      const texts = new Map<string, string>();
      for (const message of projection?.messages ?? []) {
        if (typeof message.text === "string") texts.set(message.id, message.text);
      }
      const rows = (projection?.visibleTurnItems ?? [])
        .filter(
          (row) =>
            row.visibility !== "synthetic" &&
            (row.item.type === "user_message" ||
              (row.item.type === "assistant_message" && row.item.parentItemId == null)),
        )
        .map((row) => slim(row.visibility, row.item, texts, () => "").item)
        .filter((item) => item.text.trim() !== "")
        .slice(-AGENT_THREAD_ROWS)
        .map((item) => ({
          id: item.id,
          role: item.type === "user_message" ? ("user" as const) : ("assistant" as const),
          text: item.text,
          at: item.startedAt ?? item.updatedAt,
          streaming: item.streaming,
        }));
      const title = projection?.thread?.title ?? known;
      if (typeof title === "string") state.titles.set(threadId, title);
      return { id: threadId, title, rows: options?.titleOnly ? [] : rows };
    },
    async sendToThread(threadId, text, messageId) {
      if (text.trim() === "") throw new Error("Nothing to send");
      const link = await linked();
      await link.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        threadId,
        messageId: messageId ?? uuid(),
        text: text.trim(),
        attachments: [],
        dispatchMode: CHAT_DISPATCH,
      });
    },
    watchThread(threadId, listener) {
      let stopped = false;
      let sub: { stop: () => void } | null = null;
      let retry = 0;
      let rows = new Map<string, Row>();
      let runs = new Map<string, SlimRun>();
      let texts = new Map<string, string>();
      let title: string | null = state.titles.get(threadId) ?? null;
      let error: string | null = null;
      const tell = () =>
        listener({
          id: threadId,
          title,
          active: [...runs.values()].some((run) => ACTIVE_RUN.has(run.status)),
          rows: [...rows.values()] as unknown as HarnessLiveThread["rows"],
          error,
        });
      const again = (why: string) => {
        sub = null;
        if (stopped) return;
        error = why;
        tell();
        retry = window.setTimeout(() => void open(), RECONNECT_THREAD_MS);
      };
      const open = async () => {
        if (stopped) return;
        let link: T3Socket;
        try {
          link = await linked();
        } catch (failure) {
          again((failure as Error).message);
          return;
        }
        if (stopped) return;
        const stream = link.stream<{ kind: string; projection?: never; event?: { type: string; payload: never } }>(
          "orchestration.subscribeThread",
          { threadId, acceptBoundedSnapshot: true },
          (chunk) => {
            if (stopped) return;
            if (chunk.kind === "snapshot" && chunk.projection) {
              const projection = chunk.projection as {
                thread?: { title?: string };
                runs?: RawRun[];
                messages?: { id: string; text?: unknown }[];
                visibleTurnItems?: { visibility: string; item: Item }[];
              };
              texts = new Map();
              for (const message of projection.messages ?? []) {
                if (typeof message.text === "string") texts.set(message.id, message.text);
              }
              runs = new Map((projection.runs ?? []).map((run) => [run.id, slimRun(run)]));
              rows = new Map(
                (projection.visibleTurnItems ?? [])
                  .slice(-MAX_ROWS)
                  .map((row) => [row.item.id, slim(row.visibility, row.item, texts, urlOf)] as const),
              );
              if (typeof projection.thread?.title === "string") {
                title = projection.thread.title;
                state.titles.set(threadId, title);
              }
              error = null;
              tell();
            } else if (chunk.kind === "event" && chunk.event) {
              const { type, payload } = chunk.event as {
                type: string;
                payload: Item & RawRun & { threadId?: string; title?: string };
              };
              if (type === "turn-item.updated" && (payload.threadId ?? threadId) === threadId) {
                const row = slim("local", payload, texts, urlOf);
                rows.delete(row.item.id);
                rows.set(row.item.id, row);
                while (rows.size > MAX_ROWS) rows.delete(rows.keys().next().value!);
                tell();
              } else if (type === "run.created" || type === "run.updated") {
                runs.set(payload.id, slimRun(payload));
                tell();
              } else if (type === "message.updated") {
                const words = (payload as { text?: unknown }).text;
                if (typeof words === "string") texts.set(payload.id, words);
              } else if (type === "thread.updated" && payload.id === threadId && typeof payload.title === "string") {
                title = payload.title;
                state.titles.set(threadId, title);
                tell();
              }
            }
          },
        );
        sub = stream;
        // The stream ends with the socket (a reconnect) or an error: it is opened again.
        stream.done.then(
          () => sub === stream && again("Reconnecting to T3 Code…"),
          (failure: Error) => sub === stream && again(`T3: ${failure.message}`),
        );
      };
      void open();
      return () => {
        stopped = true;
        window.clearTimeout(retry);
        sub?.stop();
        sub = null;
      };
    },
    upload(file, onProgress) {
      const xhr = new XMLHttpRequest();
      const mimeType = file.type || "application/octet-stream";
      const done = (async () => {
        if (brain === null) throw new Error("Not paired with T3 Code yet");
        const link = await linked();
        const minted = await link.request<{ attachmentId: string; relativeUrl: string }>(
          "attachments.createUploadUrl",
          { type: "file", name: file.name || "file", mimeType, sizeBytes: file.size },
        );
        await new Promise<void>((resolve, reject) => {
          xhr.open("POST", t3Url(brain.session.origin, minted.relativeUrl), true);
          xhr.setRequestHeader("content-type", mimeType);
          xhr.upload.addEventListener("progress", (event) => {
            if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
          });
          xhr.addEventListener("load", () =>
            xhr.status >= 200 && xhr.status < 300
              ? resolve()
              : reject(new Error(`T3 refused the upload (${xhr.status})`)),
          );
          xhr.addEventListener("error", () => reject(new Error("Upload failed")));
          xhr.addEventListener("abort", () => reject(new Error("Upload cancelled")));
          xhr.send(file);
        }).catch((error: Error) => {
          void link.request("attachments.delete", { attachmentId: minted.attachmentId }).catch(() => {});
          throw error;
        });
        return { attachmentId: minted.attachmentId };
      })();
      return { done, abort: () => xhr.abort() };
    },
    async answerSecret({ threadId, turnItemId, answer }) {
      if (answer.type === "save" && answer.secret.trim() === "") return SECRET_FAILED;
      try {
        const link = await linked();
        await link.request("secrets.answerRequest", {
          threadId,
          turnItemId,
          answer: answer.type === "decline" ? answer : { type: "save", secret: answer.secret.trim() },
        });
        return null;
      } catch (error) {
        const reason = /"reason":"([a-z_]+)"/.exec(String((error as Error)?.message))?.[1];
        return (reason && SECRET_FAILURES[reason]) || SECRET_FAILED;
      }
    },
    async readFile(relativePath) {
      const link = await linked();
      const file = await link.request<{ contents: string; truncated: boolean; exists?: boolean }>(
        "projects.readFile",
        { cwd: await rootOf(link), relativePath, allowMissing: true },
      );
      return file.exists === false || file.truncated ? null : file.contents;
    },
    async writeFile(relativePath, contents) {
      const link = await linked();
      await link.request("projects.writeFile", { cwd: await rootOf(link), relativePath, contents });
    },
    async inbox(change: InboxChange | { readonly call: true }) {
      if ("call" in change) return;
      setInbox(applyInboxChange(state.inbox, change));
      takeTopics();
    },
    async topics(change: TopicChange) {
      if (state.topics === null) throw new Error("Not paired with T3 Code yet");
      setTopics(applyTopicChange(state.topics, change));
    },
    async settle() {
      if (brain === null) throw new Error("Not paired with T3 Code yet");
      const link = await linked();
      await link.dispatch({
        type: "thread.settle",
        threadId: brain.threadId,
      });
    },
    steer(messageId) {
      return steerMessage(messageId);
    },
    async run(command) {
      if (brain === null) throw new Error("Not paired with T3 Code yet");
      const link = await linked();
      const target = { threadId: brain.threadId, terminalId: "lalala-speech" };
      await link.request("terminal.open", { ...target, cwd: await rootOf(link) });
      await link.request("terminal.write", { ...target, data: `${command}\r` });
    },
    events(listener) {
      listeners.add(listener);
      if (!started) {
        started = true;
        failures = 0;
        window.addEventListener("online", check);
        window.addEventListener("pageshow", check);
        document.addEventListener("visibilitychange", onVisible);
        void connect();
      } else listener(hello());
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        clearTimeout(retry);
        started = false;
        window.removeEventListener("online", check);
        window.removeEventListener("pageshow", check);
        document.removeEventListener("visibilitychange", onVisible);
        if (permission) permission.onchange = null;
        tracker.reset();
        forgetAsks();
        socket?.close();
        socket = null;
      };
    },
    async send(command) {
      const { threadId, message, commandId: given } = command as {
        commandId?: string;
        threadId: string;
        message: {
          messageId: string;
          text: string;
          context?: unknown;
          attachments?: { dataUrl?: string }[];
          idleCompaction?: string;
          /** Said, not typed: it goes into the running turn instead of waiting for its end. */
          spoken?: boolean;
        };
      };
      if (brain === null || threadId !== brain.threadId) throw new Error("Not the brain thread");
      // Two devices back at once both ask; one compaction is enough.
      if (message.idleCompaction !== undefined && context()?.compacting) return null;
      const uploads = (message.attachments ?? []).filter((a) => typeof a.dataUrl === "string");
      // One id for every try (the page's outbox keeps one per message), so T3 runs the turn once
      // even if an earlier try did reach it.
      const commandId = typeof given === "string" && given !== "" ? given : uuid();
      const deliver = async () => {
        const link = await linked();
        const attachments =
          uploads.length === 0
            ? []
            : (
                await link.request<{ attachments: unknown[] }>("assets.persistChatAttachments", {
                  threadId,
                  messageId: message.messageId,
                  attachments: uploads,
                })
              ).attachments;
        return link.dispatch({
          commandId,
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          threadId,
          messageId: message.messageId,
          text: message.text,
          ...(message.context === undefined ? {} : { context: message.context }),
          attachments,
          ...(message.idleCompaction === undefined ? {} : { idleCompaction: message.idleCompaction }),
          ...(message.spoken === true ? SPOKEN_DISPATCH : { dispatchMode: CHAT_DISPATCH }),
        });
      };
      // The link dropped under this turn: once it is back, send it again.
      const taken = await deliver().catch((error: Error) => {
        if (error.message !== SOCKET_CLOSED) throw error;
        return deliver();
      });
      // T3 has the words now. Only if it queued them (the turn was just starting) is there more to do;
      // a promote that fails leaves them in the queue, where they go next: nothing is lost.
      if (message.spoken === true) void steerMessage(message.messageId, true).catch(() => {});
      return taken;
    },
  };
}
