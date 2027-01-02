// The app's own link to T3 Code, for what only this computer's server does: the away inbox the
// brain reads (and its digest), the settings every device shares, the agents list for the brain's
// tools, and the server's own pairing. The page's chat, call and agents never come through here:
// the tab talks to T3 itself (src/voice/adapters/harness/paired.ts), as on lalala.talk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { stateDir } from "./stateDir.mjs";
import { createDigest } from "./inboxDigest.mjs";
import {
  ACTIVE_RUN,
  endedTurn,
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
import { applyTopicChange, parseTopicChange, parseTopics, syncTopics } from "../src/voice/topics/model.ts";
import {
  isBrainDelegateThread,
  isShellThreadActive,
  listAgents,
  projectPendingChildren,
  projectShellThread,
  shellThreadFromUpdate,
} from "../src/voice/agents/model.ts";
import {
  T3Socket,
  canPairLocal,
  mintPageLink,
  forgetSession,
  pair,
  pairWithCode,
  pairWithLink,
  sessionInfo,
  t3Origin,
  uuid,
} from "./t3client.mjs";
import { chatUserText } from "../src/voice/chatText.ts";
import { agentThreadsOf, isStreaming, slimProviders, wasCut } from "../src/voice/adapters/harness/rows.ts";
import { sentMessage } from "../src/voice/sentCommand.ts";
import { messageChannel } from "../src/voice/mediaRoute.ts";
import { createMediaSend } from "./mediaSend.mjs";

const PREFIX = "/__lalala/t3";
const MAX_ROWS = 400;
const SEND_WAITS_FOR_T3_MS = 5_000;
// T3's secret cards (`request_secret`): a thread's shell names its waiting card by this turn item id.
const SECRET_ITEM = "turn-item:secret-request:";
// The context id of the brain's rules on a user message (src/voice/brief.ts), so every device
// sees they went once.
const briefIdOf = (item) =>
  item.type === "user_message"
    ? (item.context?.records?.find((record) => record.contextId?.startsWith("lalala-brief-"))
        ?.contextId ?? null)
    : null;
// A message's words may ride only on its message (`textOmitted`): this many recent texts are kept.
const MAX_MESSAGE_TEXTS = 600;
const PROJECT_NAME = "lalala";
const BRAIN_TITLE = "brain";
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
export const slim = (visibility, item, texts) => ({
  visibility,
  item: {
    // Where the user's own message came from (this app or a bridge): media follows them (vite/mediaSend.mjs).
    channel:
      item.type === "user_message"
        ? messageChannel(item.text || (item.textOmitted ? (texts?.get(item.messageId) ?? "") : ""))
        : null,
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
    streaming: isStreaming(item),
    cut: wasCut(item),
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
// The topics (src/voice/topics/model.ts), kept here so they fill while no page is open: the brain's
// `[topic …]` tags from its replies, and results that come in for them through the inbox.
const topicsFile = () => NodePath.join(stateDir(), "topics.json");
const readTopicsFile = () => {
  try {
    return parseTopics(JSON.parse(NodeFS.readFileSync(topicsFile(), "utf8")));
  } catch {
    return parseTopics(null);
  }
};
function saveTopics(topics) {
  const file = topicsFile();
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(`${file}.tmp`, JSON.stringify(topics, null, 1));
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
    // Live and recently updated first-level T3 threads and their sub-agents, by thread id.
    agents: new Map(),
    agentsLine: "[]",
    // Every thread's title from the shell, for where an inbox item came from.
    titles: new Map(),
    environmentId: null,
    inbox: readInbox(),
    topics: readTopicsFile(),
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
  const agentsView = () => listAgents(state.agents);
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
  const media = createMediaSend({ workspaceRoot });
  function setInbox(next) {
    if (next === state.inbox) return;
    state.inbox = next;
    saveInbox(next);
    broadcast({ type: "inbox", inbox: inboxView() });
    digest.changed();
    takeTopics();
  }
  function setTopics(next) {
    if (next === state.topics) return;
    state.topics = next;
    saveTopics(next);
    broadcast({ type: "topics", topics: next });
  }
  // The brain's finished replies (their tags) and the inbox (results for linked threads, heard marks).
  const takeTopics = () => {
    const replies = [];
    for (const { item } of state.rows.values()) {
      if (item.type !== "assistant_message" || item.parentItemId !== null || item.streaming) continue;
      replies.push({ id: item.id, text: item.text, at: item.startedAt ?? item.updatedAt });
    }
    setTopics(syncTopics(state.topics, replies, state.inbox));
  };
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
    if (touchesInbox(row)) {
      takeInbox();
      takeTopics();
    }
    if (row.item.type === "assistant_message" && !row.item.streaming) media.take(state.rows.values());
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
              takeTopics();
              media.take(state.rows.values());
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
                const endedRunId = endedTurn(state.runs.get(payload.id), payload);
                state.runs.set(payload.id, slimRun(payload));
                if (endedRunId || active() !== was || activeSince() !== wasSince) {
                  broadcast({ type: "active", value: active(), since: activeSince(), endedRunId });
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
    const projected =
      thread.removed === true ? null : projectShellThread(state.agents.get(thread.id), thread, inboxContext.linkOf(thread.id));
    if (projected) state.agents.set(thread.id, projected);
    else state.agents.delete(thread.id);
    projectPendingChildren(state.agents, thread, inboxContext.linkOf);
    if (broadcastNow) broadcastAgents();
  }

  // One thread's shell: projects threads and their sub-agents into `state.agents`, follows brain subagents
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
        // The app's own page pairs with this computer's T3 Code by itself: a one-time link it trades
        // for its own session (through /__t3, vite/t3proxy.mjs) and the brain thread to follow.
        if (path === `${PREFIX}/pairing` && req.method === "POST") {
          if (!canPairLocal()) {
            json(res, 404, { error: "No T3 Code on this computer" });
            return;
          }
          mintPageLink()
            .then((link) => json(res, 200, { link, threadId: state.threadId ?? null }))
            .catch(() => json(res, 502, { error: "T3 Code did not pair" }));
          return;
        }
        if (path === `${PREFIX}/settle` && req.method === "POST") {
          settleThread()
            .then((result) => json(res, 200, result))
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
        // The topics: the brain reads them (`curl -s 127.0.0.1:<port>/__lalala/t3/topics`), the Topics card
        // shows and changes them (Done, Drop, heard, a call's start and end).
        if (path === `${PREFIX}/topics` && req.method === "GET") {
          json(res, 200, state.topics);
          return;
        }
        if (path === `${PREFIX}/topics` && req.method === "POST") {
          readBody(req)
            .then((raw) => {
              const change = parseTopicChange(JSON.parse(raw || "{}"));
              if (!change) return json(res, 400, { error: "not a topics change" });
              setTopics(applyTopicChange(state.topics, change));
              json(res, 200, state.topics);
            })
            .catch((error) => json(res, 400, { error: error.message }));
          return;
        }
        // Where the user last wrote from ("app", "telegram" or null): media goes there (src/voice/mediaRoute.ts).
        if (path === `${PREFIX}/channel` && req.method === "GET") {
          json(res, 200, { channel: media.channel(state.rows.values()), mediaCommand: media.configured });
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

