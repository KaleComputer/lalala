// lalala's stand-in for T3's client state: one socket to T3's public API that follows the
// brain thread (bounded snapshot, then its events) and sends the user's turns the way the web composer
// does (`message.dispatch`, attachments persisted first). The page gets it over SSE.
import { execFile } from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const THUMB_WIDTHS = new Set([320, 640, 1200]);
const RESIZABLE_IMAGE = /^image\/(png|jpeg|jpg|webp|heic|heif)$/i;
const ATTACHMENT_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const ATTACHMENT_CACHE_MAX_ITEMS = 128;
const ATTACHMENT_CACHE_ITEM_CAP = 8 * 1024 * 1024;
const THUMB_MIN_BYTES = 64 * 1024;

import { stateDir } from "./stateDir.mjs";
import { createDigest } from "./inboxDigest.mjs";
import {
  ACTIVE_RUN,
  activeSinceOf,
  collectCompactionItems,
  deriveBrainContext,
  isCompactionMessage,
  slimCompactionItem,
  slimRun,
} from "../src/voice/adapters/harness/compaction.ts";
import {
  EMPTY_INBOX,
  applyInboxChange,
  captureInbox,
  inboxTrigger,
  parseInbox,
  parseInboxChange,
} from "../src/voice/inbox/capture.ts";
import {
  isBrainDelegateThread,
  isShellThreadActive,
  isTopLevelThread,
  projectTopLevelThreadShell,
  shellThreadFromUpdate,
  sortAgents,
} from "../src/voice/agents/model.ts";
import {
  T3Socket,
  canPairLocal,
  forgetSession,
  pair,
  pairWithCode,
  pairWithLink,
  sessionInfo,
  t3Origin,
  uuid,
} from "./t3client.mjs";
import { chatUserText } from "../src/voice/chatText.ts";
import { sentMessage } from "../src/voice/sentCommand.ts";

const PREFIX = "/__lalala/t3";
const MAX_ROWS = 400;
const SEND_WAITS_FOR_T3_MS = 5_000;
// A data event, not an SSE comment, so the page (src/t3/bridge.ts) can tell a live stream from one a
// restart left open behind the phone's front door, which never ends it.
const PING_EVERY_MS = 10_000;
// T3's per-file attachment cap (PROVIDER_SEND_TURN_MAX_FILE_BYTES); the mint refuses anything larger.
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
// T3's secret cards (`request_secret`): a thread's shell names its waiting card by this turn item id.
const SECRET_ITEM = "turn-item:secret-request:";
// T3's own texts for a card that can't be answered. Anything else gets the generic line, so nothing
// T3 or the socket says back (which could quote the request) reaches the page or a log.
const SECRET_FAILURES = {
  load_failed: "Could not load the secret request.",
  not_found: "This secret request no longer exists.",
  already_answered: "This secret request was already answered.",
  agent_stopped: "The agent that asked has stopped, so this secret can't be used.",
  store_failed: "Could not store the secret.",
  record_failed: "Saved the secret, but could not update the request.",
};
const SECRET_FAILED = "Could not answer the request. Try again.";
// The context id of the brain's rules on a user message (src/voice/brief.ts), so every device
// sees they went once.
const briefIdOf = (item) =>
  item.type === "user_message"
    ? (item.context?.records?.find((record) => record.contextId?.startsWith("lalala-brief-"))
        ?.contextId ?? null)
    : null;
// A message's words may ride only on its message (`textOmitted`): this many recent texts are kept.
const MAX_MESSAGE_TEXTS = 600;
/** The Agents tab's detail view: an agent thread's last messages. */
const AGENT_THREAD_ROWS = 80;
const ATTACHMENT_ID = /^[a-z0-9_-]{1,128}$/i;
/** The page's own route for one of the brain thread's attachments (v3's chat pictures and files). */
const attachmentUrl = (id) => `${PREFIX}/attachment/${encodeURIComponent(id)}`;
const slimAttachments = (attachments) =>
  (Array.isArray(attachments) ? attachments : [])
    .filter((attachment) => typeof attachment?.id === "string" && ATTACHMENT_ID.test(attachment.id))
    .map((attachment) => ({
      id: attachment.id,
      type: attachment.type === "image" ? "image" : "file",
      name: typeof attachment.name === "string" ? attachment.name : "file",
      mimeType: typeof attachment.mimeType === "string" ? attachment.mimeType : "application/octet-stream",
      sizeBytes: typeof attachment.sizeBytes === "number" ? attachment.sizeBytes : 0,
      url: attachmentUrl(attachment.id),
    }));
const PROJECT_NAME = "lalala";
const BRAIN_TITLE = "brain";
// The agent threads a brain tool call started or messaged (delegate_task's child, t3_thread_send's
// target): v3's chat links the reply of that run to them.
const AGENT_TOOL = /(?:^|__)(delegate_task|t3_thread_send)$/;
const parsedOutput = (output) => {
  if (typeof output !== "string") return output ?? null;
  try {
    return JSON.parse(output);
  } catch {
    return null;
  }
};
// A delegate's name for the chat's link: its title, else the first line of its task.
function delegateTitle(input) {
  if (typeof input.title === "string" && input.title.trim() !== "") return input.title.trim();
  const line = typeof input.task === "string" ? (input.task.trim().split("\n")[0] ?? "").trim() : "";
  if (line === "") return null;
  return line.length > 70 ? `${line.slice(0, 69).trimEnd()}…` : line;
}
function agentThreadsOf(item) {
  if (item.type !== "dynamic_tool" || item.status === "failed") return null;
  const tool = AGENT_TOOL.exec(typeof item.toolName === "string" ? item.toolName : "")?.[1];
  if (tool === undefined) return null;
  const input = item.input ?? {};
  const delegated = tool === "delegate_task";
  const id = delegated ? parsedOutput(item.output)?.childThreadId : (input.threadId ?? parsedOutput(item.output)?.threadId);
  if (typeof id !== "string" || id === "") return null;
  // A thread on a linked machine (another environment) can't be read from here: the page skips it.
  const environmentId = delegated ? input.target?.environmentId : input.environmentId;
  return [
    {
      id,
      title: delegated ? delegateTitle(input) : null,
      environmentId: typeof environmentId === "string" && environmentId !== "" ? environmentId : null,
    },
  ];
}

// The user's own send commands (LALALA_SENT_COMMANDS in .env): what the brain sent with one shows
// in v3's chat (src/voice/sentCommand.ts), never spoken.
const sentCommands = () =>
  (process.env.LALALA_SENT_COMMANDS ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
const sentOf = (item) =>
  item.type === "command_execution" && item.status !== "failed" ? sentMessage(item.input, sentCommands()) : null;

// The page only reads these fields (VoiceHost, brief.ts, v3's chat); everything else stays on the
// server. `texts`: recent message texts by message id, for an item whose words ride on its message.
const slim = (visibility, item, texts) => ({
  visibility,
  item: {
    agentThreads: agentThreadsOf(item),
    sent: sentOf(item),
    id: item.id,
    type: item.type,
    text:
      item.type === "assistant_message"
        ? item.text || (item.textOmitted ? (texts?.get(item.messageId) ?? "") : "")
        : // The user's own words as the chat shows them, without what the page added for the brain.
          item.type === "user_message"
          ? chatUserText(item.text || (item.textOmitted ? (texts?.get(item.messageId) ?? "") : ""))
          : "",
    // The pictures and files that went with a message, as the page's own attachment route.
    attachments:
      item.type === "user_message" || item.type === "assistant_message"
        ? slimAttachments(item.attachments)
        : [],
    streaming: item.streaming === true,
    parentItemId: item.parentItemId ?? null,
    // The user's message by its id: replies that start after it answer it (topicHold).
    messageId: item.type === "user_message" ? (item.messageId ?? null) : null,
    briefId: briefIdOf(item),
    // The message that went with a new model: the brain's rules go again (src/voice/brief.ts).
    modelSwitch: item.type === "user_message" && item.modelSwitch != null,
    startedAt: item.startedAt ?? null,
    updatedAt: item.updatedAt ?? item.startedAt ?? new Date(0).toISOString(),
    // The away inbox's (src/voice/inbox/capture.ts): which run, and what came in from outside.
    runId: item.runId ?? null,
    trigger: inboxTrigger(item),
  },
});

// The settings page's model lists: enabled, installed providers and each model's own options.
const slimProviders = (providers) =>
  providers
    .filter((provider) => provider.enabled && provider.installed && provider.models.length > 0)
    .map((provider) => ({
      instanceId: provider.instanceId,
      name: provider.displayName ?? provider.driver,
      models: provider.models.map((model) => ({
        slug: model.slug,
        name: model.name,
        options: model.capabilities?.optionDescriptors ?? [],
      })),
    }));

// The voice settings every device shares (the page's voiceSettings.ts); the newest write wins.
const settingsFile = () =>
  process.env.LALALA_SETTINGS_FILE?.trim() || NodePath.join(stateDir(), "settings.json");
const readSettings = () => {
  try {
    return JSON.parse(NodeFS.readFileSync(settingsFile(), "utf8"));
  } catch {
    return { at: 0 };
  }
};
function saveSettings(next) {
  const current = readSettings();
  if (typeof next !== "object" || next === null || !(Number(next.at) > Number(current.at || 0))) {
    return current;
  }
  const file = settingsFile();
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(`${file}.tmp`, JSON.stringify(next));
  NodeFS.renameSync(`${file}.tmp`, file);
  return next;
}

// The away inbox (Labs, src/voice/inbox/capture.ts), kept here so it fills while no page is open.
const inboxFile = () => NodePath.join(stateDir(), "inbox.json");
const readInbox = () => {
  try {
    return parseInbox(JSON.parse(NodeFS.readFileSync(inboxFile(), "utf8")));
  } catch {
    return EMPTY_INBOX;
  }
};
function saveInbox(inbox) {
  const file = inboxFile();
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(`${file}.tmp`, JSON.stringify(inbox, null, 1));
  NodeFS.renameSync(`${file}.tmp`, file);
}
const labsOn = (name) => readSettings()?.labs?.[name] === true;

// Without LALALA_THREAD_ID, the brain thread this checkout made (or found) for the paired T3.
const brainFile = () => NodePath.join(stateDir(), "brain.json");
function readStoredBrain() {
  try {
    const stored = JSON.parse(NodeFS.readFileSync(brainFile(), "utf8"));
    return stored.origin === t3Origin() && typeof stored.threadId === "string" ? stored.threadId : null;
  } catch {
    return null;
  }
}
/**
 * The fresh brain thread a Reset chat started in place of LALALA_THREAD_ID's, or null: the reset
 * outlives a restart, while a new LALALA_THREAD_ID wins again.
 */
function readResetBrain(configuredThreadId) {
  if (!configuredThreadId) return null;
  try {
    const stored = JSON.parse(NodeFS.readFileSync(brainFile(), "utf8"));
    return stored.replaces === configuredThreadId && typeof stored.threadId === "string"
      ? stored.threadId
      : null;
  } catch {
    return null;
  }
}
function storeBrain(threadId, replaces = null) {
  NodeFS.mkdirSync(stateDir(), { recursive: true });
  NodeFS.writeFileSync(brainFile(), JSON.stringify({ origin: t3Origin(), threadId, replaces }));
}

export function t3BridgePlugin({ threadId: configuredThreadId, workspaceRoot }) {
  const state = {
    threadId: readResetBrain(configuredThreadId) ?? (configuredThreadId || null),
    notice: null,
    thread: null,
    rows: new Map(),
    // Recent message texts by message id (an item may carry only `textOmitted`).
    texts: new Map(),
    runs: new Map(),
    // The brain's context for the page's compact-on-return (src/voice/brainCompaction.ts).
    usage: null,
    claude: false,
    compactions: new Set(),
    compactionItems: new Map(),
    contextLine: "null",
    connected: false,
    error: null,
    server: null,
    // Secret cards waiting in any thread, by turn item id: what the bar's card shows. Never a value.
    asks: new Map(),
    // The waiting card each thread's shell names, by thread id.
    waiting: new Map(),
    // The brain's running delegates, each followed on its own socket for secret asks, by thread id.
    delegates: new Map(),
    // Live and recently updated top-level (first-level) T3 threads, by thread id.
    agents: new Map(),
    agentsLine: "[]",
    // Every thread's title from the shell, for where an inbox item came from.
    titles: new Map(),
    environmentId: null,
    inbox: readInbox(),
  };
  const listeners = new Set();
  // Pairing waits on these for the next hello, so it can answer with the outcome.
  const helloWaiters = new Set();
  let socket = null;
  let timer = null;
  let generation = 0;

  const active = () => [...state.runs.values()].some((run) => ACTIVE_RUN.has(run.status));
  // When the brain's oldest running turn began its work (ms; null when idle): v3's chat times it.
  const activeSince = () => activeSinceOf(state.runs.values());
  const context = () => deriveBrainContext(state);
  const compacting = () => context()?.compacting === true;
  // Newest report of the thread's active provider session.
  const takeUsage = (turn) => {
    if (turn.tokenUsage === undefined) return;
    if (turn.providerThreadId !== state.thread?.activeProviderThreadId) return;
    if (state.usage !== null && Date.parse(turn.tokenUsage.updatedAt) < Date.parse(state.usage.updatedAt)) {
      return;
    }
    state.usage = turn.tokenUsage;
  };
  const shell = () =>
    state.thread && {
      id: state.thread.id,
      projectId: state.thread.projectId,
      title: state.thread.title,
      createdAt: state.thread.createdAt,
      runtimeMode: state.thread.runtimeMode,
      interactionMode: state.thread.interactionMode,
      active: active(),
      activeSince: activeSince(),
      // This T3's own environment: v3's chat links only agent threads that live in it.
      environmentId: state.environmentId ?? null,
    };
  const agentsView = () => sortAgents(state.agents.values());
  const broadcastAgents = () => {
    const agents = agentsView();
    const line = JSON.stringify(agents);
    if (line === state.agentsLine) return;
    state.agentsLine = line;
    broadcast({ type: "agents", agents });
  };
  const hello = () => ({
    type: "hello",
    connected: state.connected,
    error: state.error,
    workspaceRoot,
    shell: shell(),
    rows: [...state.rows.values()],
    context: context(),
    asks: [...state.asks.values()],
    agents: agentsView(),
    inbox: inboxView(),
  });
  const broadcastContext = () => {
    const line = JSON.stringify(context());
    if (line === state.contextLine) return;
    state.contextLine = line;
    broadcast({ type: "context", context: JSON.parse(line) });
  };
  const broadcast = (event) => {
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of listeners) res.write(line);
    if (event.type === "hello") {
      for (const resolve of helloWaiters) resolve();
      helloWaiters.clear();
    }
  };
  const schedule = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(connect, ms);
  };

  const digest = createDigest({
    on: () => labsOn("awayDigest"),
    inbox: () => state.inbox,
    sent: (at) => setInbox({ ...state.inbox, digestAt: at }),
  });
  const inboxView = () => ({ ...state.inbox, digest: digest.configured });
  function setInbox(next) {
    if (next === state.inbox) return;
    state.inbox = next;
    saveInbox(next);
    broadcast({ type: "inbox", inbox: inboxView() });
    digest.changed();
  }
  const inboxContext = {
    titleOf: (threadId) => state.titles.get(threadId) ?? null,
    linkOf: (threadId) =>
      state.environmentId ? `${t3Origin()}/${state.environmentId}/${encodeURIComponent(threadId)}` : null,
  };
  // The first capture finds what the thread already holds: that came before the inbox, so it is heard.
  let seeded = NodeFS.existsSync(inboxFile());
  const takeInbox = () => {
    const next = captureInbox(state.inbox, state.rows.values(), inboxContext);
    setInbox(seeded ? next : applyInboxChange(next, { heard: "all" }));
    seeded = true;
  };
  // Only rows that can change the inbox: a result, or a reply in a run a result woke.
  const touchesInbox = (row) =>
    row.item.trigger != null || (row.item.type === "assistant_message" && !row.item.streaming);

  function upsert(row) {
    state.rows.delete(row.item.id);
    state.rows.set(row.item.id, row);
    while (state.rows.size > MAX_ROWS) state.rows.delete(state.rows.keys().next().value);
    broadcast({ type: "row", row });
    if (touchesInbox(row)) takeInbox();
  }

  async function connect() {
    timer = null;
    const gen = ++generation;
    try {
      const next = new T3Socket();
      await next.connect();
      if (gen !== generation) return next.close();
      socket = next;
      next.onClose = () => {
        if (socket !== next) return;
        socket = null;
        state.connected = false;
        forgetAsks();
        broadcast(hello());
        schedule(2_000);
      };
      if (!state.threadId) state.threadId = readStoredBrain() ?? (await ensureBrain(next));
      if (gen !== generation) return;
      void readServer(next)
        .then((config) => followSecretAsks(next, config))
        .catch(() => {});
      void next
        .stream(
          "orchestration.subscribeThread",
          { threadId: state.threadId, acceptBoundedSnapshot: true },
          (chunk) => {
            if (chunk.kind === "snapshot") {
              const projection = chunk.projection;
              state.thread = projection.thread;
              state.runs = new Map(projection.runs.map((run) => [run.id, slimRun(run)]));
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
              state.texts = new Map(
                (projection.messages ?? [])
                  .slice(-MAX_MESSAGE_TEXTS)
                  .filter((message) => typeof message?.text === "string")
                  .map((message) => [message.id, message.text]),
              );
              state.rows = new Map(
                projection.visibleTurnItems
                  .slice(-MAX_ROWS)
                  .map((row) => [row.item.id, slim(row.visibility, row.item, state.texts)]),
              );
              state.connected = true;
              state.error = null;
              takeInbox();
              broadcast(hello());
            } else if (chunk.kind === "event") {
              const { type, payload } = chunk.event;
              if (type === "turn-item.updated" && payload.threadId === state.threadId) {
                upsert(slim("local", payload, state.texts));
                if (payload.type === "compaction") {
                  state.compactionItems.set(payload.id, slimCompactionItem(payload));
                  broadcastContext();
                }
              } else if (type === "run.created" || type === "run.updated") {
                const was = active();
                const wasSince = activeSince();
                state.runs.set(payload.id, slimRun(payload));
                if (active() !== was || activeSince() !== wasSince) {
                  broadcast({ type: "active", value: active(), since: activeSince() });
                }
                broadcastContext();
              } else if (type === "provider-turn.updated") {
                takeUsage(payload);
                broadcastContext();
              } else if (type === "provider-thread.updated") {
                if (payload.id === state.thread?.activeProviderThreadId) {
                  state.claude = payload.driver === "claudeAgent";
                  broadcastContext();
                }
              } else if (type === "message.updated") {
                if (typeof payload?.id === "string" && typeof payload.text === "string") {
                  state.texts.delete(payload.id);
                  state.texts.set(payload.id, payload.text);
                  while (state.texts.size > MAX_MESSAGE_TEXTS) state.texts.delete(state.texts.keys().next().value);
                }
                if (isCompactionMessage(payload)) {
                  state.compactions.add(payload.id);
                  broadcastContext();
                }
              } else if (
                type === "thread.updated" ||
                type === "thread.runtime-mode-updated" ||
                type === "thread.model-selection-updated" ||
                type === "thread.provider-switched"
              ) {
                if (payload && typeof payload === "object" && payload.id === state.threadId) {
                  state.thread = { ...state.thread, ...payload };
                }
              }
            }
          },
        )
        .catch((error) => {
          if (gen !== generation) return;
          // The stored brain thread is gone (deleted in T3): make or find another on the next connect
          // (or go back to LALALA_THREAD_ID's, when it was a reset's).
          if (
            state.threadId !== (configuredThreadId || null) &&
            /not found|does not exist|unknown thread/i.test(error.message)
          ) {
            NodeFS.rmSync(brainFile(), { force: true });
            state.threadId = configuredThreadId || null;
          }
          state.error = `T3: ${error.message}`;
          broadcast(hello());
          next.close();
        });
    } catch (error) {
      if (gen !== generation) return;
      state.connected = false;
      state.error = `T3: ${error.message}`;
      broadcast(hello());
      schedule(5_000);
    }
  }

  /**
   * The brain thread for this folder: its T3 project (made once, named "lalala") and the newest
   * "brain" thread there, or a new one on the project's or T3's default model.
   */
  async function ensureBrain(via) {
    const { projects, threads } = await via.snapshot("orchestration.subscribeShell", {});
    const config = await readServer(via);
    const mine = projects.filter((p) => p.workspaceRoot === workspaceRoot);
    let project = mine.find((p) => !p.archivedAt) ?? mine[0];
    if (project?.archivedAt) {
      project = await via.request("projects.mutate", {
        type: "project.update",
        commandId: uuid(),
        projectId: project.id,
        archived: false,
      });
    } else if (!project) {
      state.notice = `Created a "${PROJECT_NAME}" project for this folder in T3 Code, for your voice thread.`;
      project = await via.request("projects.mutate", {
        type: "project.create",
        commandId: uuid(),
        projectId: uuid(),
        title: PROJECT_NAME,
        workspaceRoot,
      });
    }
    const existing = threads
      .filter((t) => t.projectId === project.id && t.title === BRAIN_TITLE && !t.archivedAt)
      .sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")))[0];
    let threadId = existing?.id;
    if (!threadId) {
      const provider = slimProviders(config.providers)[0];
      const modelSelection =
        project.defaultModelSelection ??
        config.settings?.defaultModelSelection ??
        (provider && { instanceId: provider.instanceId, model: provider.models[0].slug });
      if (!modelSelection) throw new Error("T3 Code has no model to start the brain thread with");
      ({ threadId } = await via.request("orchestration.launchThread", {
        commandId: uuid(),
        creationSource: "web",
        projectId: project.id,
        title: BRAIN_TITLE,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
      }));
    }
    storeBrain(threadId);
    return threadId;
  }

  const broadcastAsks = () => broadcast({ type: "asks", asks: [...state.asks.values()] });

  const askOf = (thread, item) => ({
    threadId: thread.id,
    turnItemId: item.id,
    thread: thread.title ?? "",
    label: item.label,
    reason: item.reason ?? "",
    placeholder: item.placeholder ?? null,
    file: item.delivery === "file",
  });
  function forgetAsks() {
    state.asks.clear();
    state.waiting.clear();
    state.agents.clear();
    state.agentsLine = "[]";
    const delegates = [...state.delegates.values()];
    state.delegates.clear();
    for (const child of delegates) child.close();
  }

  function trackTopLevelThread(via, thread, broadcastNow) {
    if (via !== socket) return;
    if (thread.removed === true || thread.archivedAt != null || thread.deletedAt != null) {
      state.agents.delete(thread.id);
    } else if (isTopLevelThread(thread)) {
      const projected = projectTopLevelThreadShell(
        state.agents.get(thread.id),
        thread,
        inboxContext.linkOf(thread.id),
      );
      if (projected) state.agents.set(thread.id, projected);
      else state.agents.delete(thread.id);
    } else if (state.agents.has(thread.id)) {
      state.agents.delete(thread.id);
    }
    if (broadcastNow) broadcastAgents();
  }

  // One thread's shell: projects top-level threads into `state.agents`, follows brain subagents
  // for secret asks, and reads any waiting secret card on this thread.
  async function takeShell(via, thread, { broadcast = true } = {}) {
    if (typeof thread.title === "string") state.titles.set(thread.id, thread.title);
    trackTopLevelThread(via, thread, broadcast);
    followDelegateAsks(via, thread);
    const pending = thread.pendingRuntimeRequest?.id;
    const itemId = typeof pending === "string" && pending.startsWith(SECRET_ITEM) ? pending : null;
    const was = state.waiting.get(thread.id) ?? null;
    if (was === itemId) return;
    if (itemId === null) state.waiting.delete(thread.id);
    else state.waiting.set(thread.id, itemId);
    if (was !== null && state.asks.delete(was)) broadcastAsks();
    if (itemId === null) return;
    try {
      const { item } = await via.request("orchestration.getTurnItem", {
        threadId: thread.id,
        itemId,
      });
      if (via !== socket || state.waiting.get(thread.id) !== itemId) return;
      if (item?.type !== "secret_request" || item.secretStatus !== "pending") return;
      state.asks.set(itemId, askOf(thread, item));
      broadcastAsks();
    } catch {
      // The next change to this thread's shell reads it again.
      if (state.waiting.get(thread.id) === itemId) state.waiting.delete(thread.id);
    }
  }

  // T3 leaves a subagent's turn items out of the shell stream, so a delegate's secret card never
  // shows on its shell while it runs. Each running delegate of the brain is followed on a socket
  // of its own strictly for `secret_request` cards (top-level threads come straight from the shell).
  function followDelegateAsks(via, thread) {
    const isDelegate = isBrainDelegateThread(thread, state.threadId);
    const running = via === socket && isDelegate && isShellThreadActive(thread);
    const followed = state.delegates.get(thread.id);
    if (!running) {
      if (followed === undefined) return;
      state.delegates.delete(thread.id);
      followed.close();
      let dropped = false;
      for (const [id, ask] of state.asks) {
        if (ask.threadId === thread.id && state.asks.delete(id)) dropped = true;
      }
      if (dropped) broadcastAsks();
      return;
    }
    if (followed !== undefined) return;
    const child = new T3Socket();
    state.delegates.set(thread.id, child);
    const current = () => state.delegates.get(thread.id) === child;
    const take = (item, runId) => {
      if (item?.type !== "secret_request" || item.threadId !== thread.id) return;
      // An old card of a run that died without closing it stays pending forever: only this run's.
      const waits = item.secretStatus === "pending" && (runId === undefined || item.runId === runId);
      if (waits ? state.asks.has(item.id) : !state.asks.delete(item.id)) return;
      if (waits) state.asks.set(item.id, askOf(thread, item));
      broadcastAsks();
    };
    child.onClose = () => {
      if (current()) state.delegates.delete(thread.id);
    };
    child
      .connect()
      .then(() => {
        if (!current()) return child.close();
        return child.stream(
          "orchestration.subscribeThread",
          { threadId: thread.id, acceptBoundedSnapshot: true },
          (chunk) => {
            if (!current()) return;
            if (chunk.kind === "snapshot") {
              const proj = chunk.projection;
              if (proj.thread && typeof proj.thread.title === "string") {
                state.titles.set(thread.id, proj.thread.title);
              }
              const items = proj.turnItems ?? proj.visibleTurnItems?.map((row) => row.item) ?? [];
              for (const item of items) take(item, thread.activeRunId);
            } else if (chunk.kind === "event") {
              const { type, payload } = chunk.event;
              if (type === "turn-item.updated") {
                take(payload);
              } else if (type === "thread.updated" && typeof payload?.title === "string") {
                state.titles.set(thread.id, payload.title);
              }
            }
          },
        );
      })
      .catch(() => child.close());
  }

  // Every thread's shell, so active top-level threads and secret asks in any thread show. Later
  // snapshots only refresh projects and carry no threads, so a thread missing from one means nothing.
  function followSecretAsks(via, config) {
    const families = config?.shellThreadFamilies === true;
    return via.stream(
      "orchestration.subscribeShell",
      {
        ...(families ? { omitIdleSubagents: true } : {}),
        ...(families && config.shellOlderSettled === true ? { omitOlderSettled: true } : {}),
      },
      (chunk) => {
        if (chunk.kind === "snapshot") {
          for (const thread of chunk.snapshot.threads) {
            void takeShell(via, thread, { broadcast: false });
          }
          broadcastAgents();
        } else if (chunk.kind === "thread.updated") {
          void takeShell(via, shellThreadFromUpdate(chunk.location, chunk.thread), {
            broadcast: true,
          });
        } else if (chunk.kind === "thread.removed") {
          void takeShell(
            via,
            {
              id: chunk.threadId,
              removed: true,
              activeRunId: null,
              status: null,
              pendingBackgroundTasks: [],
              pendingRuntimeRequest: null,
            },
            { broadcast: true },
          );
        }
      },
    );
  }

  /** Hands the user's answer to T3's own `secrets.answerRequest`. Returns what to tell him, or null. */
  async function answerSecret(input) {
    const ask = state.asks.get(String(input?.turnItemId ?? ""));
    if (ask === undefined) return SECRET_FAILURES.not_found;
    const decline = input.answer?.type === "decline";
    const secret = decline ? "" : String(input.answer?.secret ?? "").trim();
    if ((!decline && secret === "") || socket === null) return SECRET_FAILED;
    try {
      await socket.request("secrets.answerRequest", {
        threadId: ask.threadId,
        turnItemId: ask.turnItemId,
        answer: decline ? { type: "decline" } : { type: "save", secret },
      });
    } catch (error) {
      const reason = /"reason":"([a-z_]+)"/.exec(String(error?.message))?.[1];
      return SECRET_FAILURES[reason] ?? SECRET_FAILED;
    }
    if (state.asks.delete(ask.turnItemId)) broadcastAsks();
    return null;
  }

  async function readServer(via) {
    const config = await via.request("server.getConfig", {});
    state.server = {
      label: config.environment?.label ?? "T3 Code",
      version: config.environment?.serverVersion ?? "?",
    };
    const environmentId = config.environment?.environmentId ?? null;
    if (environmentId !== state.environmentId) {
      state.environmentId = environmentId;
      if (state.thread) broadcast(hello());
    }
    return config;
  }

  // Drops the current socket and connects again now, with whatever session is stored.
  function reconnect() {
    const old = socket;
    socket = null;
    state.connected = false;
    state.server = null;
    state.thread = null;
    forgetAsks();
    broadcastAsks();
    broadcastAgents();
    old?.close();
    schedule(0);
  }

  const connection = () => {
    const session = sessionInfo();
    return {
      harness: "T3 Code",
      paired: session !== null,
      connected: state.connected,
      error: state.error,
      origin: session?.origin ?? null,
      canPairLocal: canPairLocal(),
      server: state.server,
      session: session && { expiresAt: session.expiresAt, renews: session.renews },
      brainThread: state.threadId ? { id: state.threadId, title: state.thread?.title ?? null } : null,
      notice: state.notice,
    };
  };

  async function pairAndConnect(body) {
    if (typeof body?.link === "string") await pairWithLink(body.link);
    else if (typeof body?.code === "string") await pairWithCode(body.code);
    else if (body?.local === true) await pair();
    else throw new Error("Give a pairing link or code");
    const settled = new Promise((resolve) => {
      helloWaiters.add(resolve);
      setTimeout(resolve, 8_000);
    });
    reconnect();
    await settled;
    return connection();
  }

  function disconnect() {
    forgetSession();
    clearTimeout(timer);
    generation++;
    const old = socket;
    socket = null;
    old?.close();
    state.connected = false;
    state.server = null;
    state.error = "T3: Not paired yet";
    broadcast(hello());
    return connection();
  }

  async function testConnection() {
    if (!socket) throw new Error(state.error ?? "Not connected to T3 Code");
    const startedAt = performance.now();
    await readServer(socket);
    return { ok: true, ms: Math.round(performance.now() - startedAt), server: state.server };
  }

  // A send right after a restart (this server's or T3's) waits a moment for the socket.
  async function connectedSocket() {
    for (let waited = 0; socket === null && waited < SEND_WAITS_FOR_T3_MS; waited += 250) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!socket) throw new Error(state.error ?? "Not connected to T3 Code");
    if (!state.threadId) throw new Error("No brain thread yet: pair with T3 Code in the settings");
    return socket;
  }

  async function send({ commandId, threadId, message, runtimeMode, interactionMode }) {
    const via = await connectedSocket();
    if (threadId !== state.threadId) throw new Error("Not the brain thread");
    // Two devices back at once both ask; one compaction is enough.
    if (message.idleCompaction !== undefined && compacting()) return null;
    const uploads = (message.attachments ?? []).filter((a) => typeof a.dataUrl === "string");
    const attachments =
      uploads.length === 0
        ? []
        : (
            await via.request("assets.persistChatAttachments", {
              threadId,
              messageId: message.messageId,
              attachments: uploads,
            })
          ).attachments;
    void runtimeMode;
    void interactionMode;
    return via.request("orchestration.dispatchCommand", {
      type: "message.dispatch",
      // The page's outbox keeps one id per message, so T3 takes a resend after a lost answer once.
      commandId: typeof commandId === "string" && commandId !== "" ? commandId : uuid(),
      createdBy: "user",
      creationSource: "web",
      threadId,
      messageId: message.messageId,
      text: message.text,
      ...(message.context === undefined ? {} : { context: message.context }),
      attachments,
      ...(message.idleCompaction === undefined ? {} : { idleCompaction: message.idleCompaction }),
      deliveryIntent: "auto",
      dispatchMode: { type: "start_immediately" },
    });
  }

  // An agent's own thread for the Agents tab's detail view: its messages, newest last. Only threads
  // the Agents tab lists (top-level threads); a message goes to any of them but the brain's (the chat).
  // Also the threads the brain's own tool calls started or messaged (its chat links to them).
  const brainNamed = (id) => {
    for (const row of state.rows.values()) {
      const named = row.item.agentThreads?.find((thread) => thread.id === id);
      if (named && (named.environmentId === null || named.environmentId === state.environmentId)) return true;
    }
    return false;
  };
  function agentThreadId(id, { send = false } = {}) {
    if (typeof id !== "string" || !(state.agents.has(id) || brainNamed(id)) || (send && id === state.threadId)) {
      throw Object.assign(new Error("Not an agent thread"), { status: 404 });
    }
    return id;
  }

  async function readAgentThread(id, { titleOnly = false } = {}) {
    const threadId = agentThreadId(id);
    const known = state.agents.get(threadId)?.title ?? state.titles.get(threadId) ?? null;
    if (titleOnly && known !== null) return { id: threadId, title: known, rows: [] };
    const via = await connectedSocket();
    const projection = await via.snapshot(
      "orchestration.subscribeThread",
      { threadId, acceptBoundedSnapshot: true },
      (chunk) => chunk.projection,
    );
    const texts = new Map(
      (projection?.messages ?? [])
        .filter((message) => typeof message?.text === "string")
        .map((message) => [message.id, message.text]),
    );
    const rows = (projection?.visibleTurnItems ?? [])
      .filter(
        (row) =>
          row.visibility !== "synthetic" &&
          (row.item.type === "user_message" ||
            (row.item.type === "assistant_message" && row.item.parentItemId == null)),
      )
      .map((row) => slim(row.visibility, row.item, texts).item)
      .filter((item) => item.text.trim() !== "")
      .slice(-AGENT_THREAD_ROWS)
      .map((item) => ({
        id: item.id,
        role: item.type === "user_message" ? "user" : "assistant",
        text: item.text,
        at: item.startedAt ?? item.updatedAt,
        streaming: item.streaming,
      }));
    const title = projection?.thread?.title ?? known;
    if (typeof title === "string") state.titles.set(threadId, title);
    return { id: threadId, title, rows: titleOnly ? [] : rows };
  }

  async function sendToAgent({ threadId: id, text }) {
    const threadId = agentThreadId(id, { send: true });
    if (typeof text !== "string" || text.trim() === "") throw new Error("Nothing to send");
    const via = await connectedSocket();
    await via.request("orchestration.dispatchCommand", {
      type: "message.dispatch",
      commandId: uuid(),
      createdBy: "user",
      creationSource: "web",
      threadId,
      messageId: uuid(),
      text: text.trim(),
      attachments: [],
      deliveryIntent: "auto",
      dispatchMode: { type: "start_immediately" },
    });
    return { ok: true };
  }

  async function readBrain() {
    if (!socket) throw new Error(state.error ?? "Not connected to T3 Code");
    const config = await readServer(socket);
    return {
      modelSelection: state.thread?.modelSelection ?? null,
      defaultModelSelection: config.settings?.defaultModelSelection ?? null,
      providers: slimProviders(config.providers),
    };
  }

  // The brain thread's model and options, the way t3_thread_configure sets them.
  async function configureBrain({ modelSelection }) {
    if (!socket) throw new Error(state.error ?? "Not connected to T3 Code");
    if (typeof modelSelection?.instanceId !== "string" || typeof modelSelection.model !== "string") {
      throw new Error("modelSelection needs instanceId and model");
    }
    const current = state.thread?.providerInstanceId ?? state.thread?.modelSelection?.instanceId;
    await socket.request("orchestration.dispatchCommand", {
      type: current === modelSelection.instanceId ? "thread.model-selection.set" : "provider.switch",
      commandId: uuid(),
      threadId: state.threadId,
      modelSelection,
    });
    state.thread = { ...state.thread, modelSelection, providerInstanceId: modelSelection.instanceId };
    return readBrain();
  }

  /**
   * Reset chat (v3's "…" menu): a fresh brain thread in the same project, on the same model, which
   * the bridge follows from now on. The old thread stays in T3 Code as it was.
   */
  async function resetBrain() {
    const via = await connectedSocket();
    const thread = state.thread;
    if (!thread) throw new Error("No brain thread yet");
    const previous = state.threadId;
    const { threadId } = await via.request("orchestration.launchThread", {
      commandId: uuid(),
      creationSource: "web",
      projectId: thread.projectId,
      title: BRAIN_TITLE,
      modelSelection: thread.modelSelection,
      runtimeMode: thread.runtimeMode ?? "full-access",
      interactionMode: thread.interactionMode ?? "default",
      workspaceStrategy: { type: "root" },
    });
    storeBrain(threadId, configuredThreadId || null);
    state.threadId = threadId;
    state.rows = new Map();
    state.texts = new Map();
    state.runs = new Map();
    state.usage = null;
    state.compactions = new Set();
    state.compactionItems = new Map();
    state.contextLine = "null";
    broadcast(hello());
    reconnect();
    return { ok: true, threadId, previous };
  }

  const attachmentCache = new Map();
  let attachmentCacheBytes = 0;
  const attachmentInFlight = new Map();

  function cacheGet(key) {
    const entry = attachmentCache.get(key);
    if (!entry) return null;
    attachmentCache.delete(key);
    attachmentCache.set(key, entry);
    return entry;
  }

  function cacheSet(key, contentType, body) {
    if (body.length > ATTACHMENT_CACHE_ITEM_CAP) return;
    const prev = attachmentCache.get(key);
    if (prev) {
      attachmentCacheBytes -= prev.body.length;
      attachmentCache.delete(key);
    }
    while (
      attachmentCache.size >= ATTACHMENT_CACHE_MAX_ITEMS ||
      attachmentCacheBytes + body.length > ATTACHMENT_CACHE_MAX_BYTES
    ) {
      const oldestKey = attachmentCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = attachmentCache.get(oldestKey);
      attachmentCacheBytes -= oldest.body.length;
      attachmentCache.delete(oldestKey);
    }
    attachmentCache.set(key, { contentType, body });
    attachmentCacheBytes += body.length;
  }

  async function resizeImageMac(bytes, maxWidth) {
    if (process.platform !== "darwin") return null;
    const dir = await NodeFS.promises.mkdtemp(NodePath.join(NodeOS.tmpdir(), "lalala-thumb-"));
    const src = NodePath.join(dir, "in");
    const dst = NodePath.join(dir, "out.jpg");
    try {
      await NodeFS.promises.writeFile(src, bytes);
      await execFileAsync("/usr/bin/sips", [
        "-Z",
        String(maxWidth),
        "-s",
        "format",
        "jpeg",
        "-s",
        "formatOptions",
        "82",
        src,
        "--out",
        dst,
      ]);
      const out = await NodeFS.promises.readFile(dst);
      return out.length > 0 && out.length < bytes.length ? out : null;
    } catch {
      return null;
    } finally {
      await NodeFS.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function fetchAttachmentBuffer(id) {
    const cached = cacheGet(id);
    if (cached) return cached;
    let pending = attachmentInFlight.get(id);
    if (!pending) {
      pending = (async () => {
        const minted = await socket.request("assets.createUrl", {
          resource: { _tag: "attachment", attachmentId: id, disposition: "inline" },
        });
        const response = await fetch(new URL(minted.relativeUrl, t3Origin()));
        if (!response.ok || !response.body) {
          throw Object.assign(new Error(`T3 answered ${response.status}`), { status: 502 });
        }
        const contentType = response.headers.get("content-type") ?? "application/octet-stream";
        const declared = Number(response.headers.get("content-length") ?? "0");
        if (declared > ATTACHMENT_CACHE_ITEM_CAP) {
          return { contentType, body: null, response };
        }
        const body = Buffer.from(await response.arrayBuffer());
        cacheSet(id, contentType, body);
        return { contentType, body, response: null };
      })().finally(() => {
        attachmentInFlight.delete(id);
      });
      attachmentInFlight.set(id, pending);
    }
    return pending;
  }

  /**
   * One of the brain thread's attachments (v3's chat pictures and files): T3 signs a URL for it and
   * the bytes come through here, since the phone can't reach T3 itself. Cached in memory with fast
   * optional `?w=640` thumbnails for chat pictures so scrolling and reloads paint instantly.
   */
  async function attachment(id, req, res, width) {
    if (!socket) throw Object.assign(new Error(state.error ?? "Not connected to T3 Code"), { status: 502 });
    const known = [...state.rows.values()].some((row) =>
      (row.item.attachments ?? []).some((attachment) => attachment.id === id),
    );
    if (!ATTACHMENT_ID.test(id) || !known) throw Object.assign(new Error("unknown attachment"), { status: 404 });

    const thumbWidth = THUMB_WIDTHS.has(width) ? width : 0;
    const cacheKey = thumbWidth > 0 ? `${id}:w${thumbWidth}` : id;
    const etag = `"${cacheKey}"`;
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, {
        etag,
        "cache-control": "private, max-age=604800, immutable",
      });
      res.end();
      return;
    }

    const sendBuffered = (contentType, body) => {
      res.writeHead(200, {
        "content-type": contentType,
        "content-length": String(body.length),
        etag,
        "cache-control": "private, max-age=604800, immutable",
        "x-content-type-options": "nosniff",
      });
      res.end(body);
    };

    if (thumbWidth > 0) {
      const thumbHit = cacheGet(cacheKey);
      if (thumbHit) {
        sendBuffered(thumbHit.contentType, thumbHit.body);
        return;
      }
    }

    const loaded = await fetchAttachmentBuffer(id);
    if (loaded.body === null && loaded.response?.body) {
      res.writeHead(200, {
        "content-type": loaded.contentType,
        "cache-control": "private, max-age=604800, immutable",
        "x-content-type-options": "nosniff",
      });
      const reader = loaded.response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(value);
      }
      res.end();
      return;
    }

    if (
      thumbWidth > 0 &&
      loaded.body !== null &&
      loaded.body.length >= THUMB_MIN_BYTES &&
      RESIZABLE_IMAGE.test(loaded.contentType)
    ) {
      let thumbPromise = attachmentInFlight.get(cacheKey);
      if (!thumbPromise) {
        thumbPromise = resizeImageMac(loaded.body, thumbWidth)
          .then((resized) => {
            if (!resized) return null;
            const entry = { contentType: "image/jpeg", body: resized };
            cacheSet(cacheKey, entry.contentType, entry.body);
            return entry;
          })
          .finally(() => {
            attachmentInFlight.delete(cacheKey);
          });
        attachmentInFlight.set(cacheKey, thumbPromise);
      }
      const thumb = await thumbPromise;
      if (thumb) {
        sendBuffered(thumb.contentType, thumb.body);
        return;
      }
    }

    sendBuffered(loaded.contentType, loaded.body);
  }

  async function settleThread() {
    const via = await connectedSocket();
    await via.request("orchestration.dispatchCommand", {
      type: "thread.settle",
      commandId: uuid(),
      threadId: state.threadId,
    });
    return { ok: true, threadId: state.threadId };
  }

  const readBody = (req) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on("data", (chunk) => {
        size += chunk.length;
        // Pictures travel as data URLs (VoiceInput caps each at 10 MB).
        if (size > 64 * 1024 * 1024) {
          reject(new Error("body too large"));
          req.destroy();
        } else chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  // The paperclip's file (src/state/voiceUpload.ts): held here, then T3 mints a pending upload and
  // takes the bytes on its signed URL. The send claims it by id, like the web composer's upload.
  const tooLarge = () =>
    Object.assign(new Error(`file too large (${MAX_UPLOAD_BYTES / 1024 / 1024} MB max)`), {
      status: 413,
    });
  const readUpload = (req) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      // Past the cap the rest drains unread, so the phone still gets the 413's reason.
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size <= MAX_UPLOAD_BYTES) chunks.push(chunk);
      });
      req.on("end", () =>
        size > MAX_UPLOAD_BYTES ? reject(tooLarge()) : resolve(Buffer.concat(chunks)),
      );
      req.on("error", reject);
    });

  async function upload(req) {
    if (!socket) throw new Error(state.error ?? "Not connected to T3 Code");
    if (Number(req.headers["content-length"]) > MAX_UPLOAD_BYTES) {
      throw tooLarge();
    }
    let name = "file";
    try {
      const header = decodeURIComponent(String(req.headers["x-lalala-name"] ?? ""));
      name = header.trim().slice(0, 255) || "file";
    } catch {}
    const mimeType =
      String(req.headers["content-type"] ?? "").split(";")[0].trim().slice(0, 100) ||
      "application/octet-stream";
    const bytes = await readUpload(req);
    if (bytes.length === 0) throw Object.assign(new Error("empty file"), { status: 400 });
    const minted = await socket.request("attachments.createUploadUrl", {
      type: "file",
      name,
      mimeType,
      sizeBytes: bytes.length,
    });
    const response = await fetch(new URL(minted.relativeUrl, t3Origin()), {
      method: "POST",
      headers: { "content-type": mimeType, "content-length": String(bytes.length) },
      body: bytes,
    }).catch((cause) => {
      throw new Error(`T3 upload unreachable (${cause.message})`);
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).trim().slice(0, 200);
      const { attachmentId } = minted;
      void socket?.request("attachments.delete", { attachmentId }).catch(() => {});
      const reason = `T3 refused the upload (${response.status}${detail ? `: ${detail}` : ""})`;
      throw Object.assign(new Error(reason), { status: 502 });
    }
    return { attachmentId: minted.attachmentId };
  }

  const json = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };

  return {
    name: "lalala:t3-bridge",
    configureServer(server) {
      void connect();
      // Vite restarts in-process when this file changes; this instance's T3 sockets would live on.
      server.httpServer?.once("close", () => {
        clearTimeout(timer);
        digest.stop();
        generation++;
        const old = socket;
        socket = null;
        forgetAsks();
        old?.close();
      });
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "").split("?")[0];
        if (!path.startsWith(`${PREFIX}/`)) return next();
        if (path === `${PREFIX}/events`) {
          res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-store",
            connection: "keep-alive",
            "x-accel-buffering": "no",
          });
          res.write(`data: ${JSON.stringify(hello())}\n\n`);
          listeners.add(res);
          const keepAlive = setInterval(() => res.write('data: {"type":"ping"}\n\n'), PING_EVERY_MS);
          req.on("close", () => {
            clearInterval(keepAlive);
            listeners.delete(res);
          });
          return;
        }
        if (path === `${PREFIX}/send` && req.method === "POST") {
          readBody(req)
            .then((raw) => send(JSON.parse(raw)))
            .then(() => json(res, 200, { ok: true }))
            .catch((error) => json(res, 502, { error: error.message }));
          return;
        }
        if (path === `${PREFIX}/reset` && req.method === "POST") {
          resetBrain()
            .then((result) => json(res, 200, result))
            .catch((error) => json(res, 502, { error: error.message }));
          return;
        }
        if (path.startsWith(`${PREFIX}/attachment/`) && req.method === "GET") {
          let id = "";
          try {
            id = decodeURIComponent(path.slice(`${PREFIX}/attachment/`.length));
          } catch {}
          const query = (req.url ?? "").split("?")[1] ?? "";
          const width = Number(new URLSearchParams(query).get("w") ?? "0");
          attachment(id, req, res, width).catch((error) => {
            if (!res.headersSent) json(res, error.status ?? 502, { error: error.message });
            else res.end();
          });
          return;
        }
        if (path === `${PREFIX}/settle` && req.method === "POST") {
          settleThread()
            .then((result) => json(res, 200, result))
            .catch((error) => json(res, 502, { error: error.message }));
          return;
        }
        if (path === `${PREFIX}/upload` && req.method === "POST") {
          upload(req)
            .then((result) => json(res, 200, result))
            .catch((error) => {
              if (!res.headersSent) json(res, error.status ?? 502, { error: error.message });
            });
          return;
        }
        if (path === `${PREFIX}/secret` && req.method === "POST") {
          // The body holds a secret: it is never logged, kept or echoed, and errors are fixed texts.
          readBody(req)
            .then((raw) => answerSecret(JSON.parse(raw)))
            .then((problem) =>
              problem === null
                ? json(res, 200, { ok: true })
                : json(res, 409, { error: problem }),
            )
            .catch(() => json(res, 502, { error: SECRET_FAILED }));
          return;
        }
        if (path === `${PREFIX}/brain` && req.method === "GET") {
          readBrain()
            .then((brain) => json(res, 200, brain))
            .catch((error) => json(res, 502, { error: error.message }));
          return;
        }
        if (path === `${PREFIX}/brain` && req.method === "POST") {
          readBody(req)
            .then((raw) => configureBrain(JSON.parse(raw)))
            .then((brain) => json(res, 200, brain))
            .catch((error) => json(res, 502, { error: error.message }));
          return;
        }
        if (path === `${PREFIX}/connection` && req.method === "GET") {
          json(res, 200, connection());
          return;
        }
        if (path === `${PREFIX}/connection/test` && req.method === "POST") {
          testConnection()
            .then((result) => json(res, 200, result))
            .catch((error) => json(res, 502, { error: error.message }));
          return;
        }
        if (path === `${PREFIX}/connection/pair` && req.method === "POST") {
          readBody(req)
            .then((raw) => pairAndConnect(JSON.parse(raw || "{}")))
            .then((result) => json(res, 200, result))
            .catch((error) => json(res, 400, { error: error.message }));
          return;
        }
        if (path === `${PREFIX}/connection/disconnect` && req.method === "POST") {
          json(res, 200, disconnect());
          return;
        }
        if (path === `${PREFIX}/thread` && req.method === "GET") {
          const query = new URLSearchParams((req.url ?? "").split("?")[1] ?? "");
          readAgentThread(query.get("id"), { titleOnly: query.has("title") })
            .then((thread) => json(res, 200, thread))
            .catch((error) => json(res, error.status ?? 502, { error: error.message }));
          return;
        }
        if (path === `${PREFIX}/thread/send` && req.method === "POST") {
          readBody(req)
            .then((raw) => sendToAgent(JSON.parse(raw || "{}")))
            .then((result) => json(res, 200, result))
            .catch((error) => json(res, error.status ?? 502, { error: error.message }));
          return;
        }
        if (path === `${PREFIX}/agents` && req.method === "GET") {
          json(res, 200, agentsView());
          return;
        }
        // The away inbox: the brain reads it (`curl -s 127.0.0.1:<port>/__lalala/t3/inbox`), pages mark it.
        if (path === `${PREFIX}/inbox` && req.method === "GET") {
          json(res, 200, inboxView());
          return;
        }
        if (path === `${PREFIX}/inbox` && req.method === "POST") {
          readBody(req)
            .then((raw) => {
              // Any word from a page (a call starting, a mark) means the user is here.
              digest.callSeen();
              const change = parseInboxChange(JSON.parse(raw || "{}"));
              if (change) setInbox(applyInboxChange(state.inbox, change));
              json(res, 200, inboxView());
            })
            .catch((error) => json(res, 400, { error: error.message }));
          return;
        }
        if (path === `${PREFIX}/settings` && req.method === "GET") {
          json(res, 200, readSettings());
          return;
        }
        if (path === `${PREFIX}/settings` && req.method === "PUT") {
          readBody(req)
            .then((raw) => json(res, 200, saveSettings(JSON.parse(raw))))
            .catch((error) => json(res, 400, { error: error.message }));
          return;
        }
        json(res, 404, { error: "unknown route" });
      });
    },
  };
}

