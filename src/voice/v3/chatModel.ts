/**
 * v3's one chat, as a list: the user's words (typed, said or from Telegram) and the brain's replies
 * (the bridge's rows), what the brain sent out with the user's send commands, the user's words still
 * in the outbox, finished calls, compactions and the "new since you left" line, in time
 * order. Agents and outside wakes are not in it: they live in the Agents tab. Pure (no React, no DOM) with structural-sharing caches so streaming frames
 * only allocate for the single changed row and React.memo skips every unchanged message.
 */
import { isImagePath, resolveImageUrl } from "../mediaRoute";
import type { AgentThreadRef, ChatAttachmentRef, OrchestrationV2ProjectedTurnItem } from "../../t3/contracts";
import { type AudioClip, EMPTY_AUDIO, replyAudio } from "../audioTags";
import { chatReplyText } from "../chatText";
import { restartedReplies } from "../cutReply";
import { type BrainQueue, type QueuedMessage, EMPTY_QUEUE } from "../adapters/harness/queue";
import { restoredText } from "../heldSession";
import { hideResultTags } from "../results";

export type CardRef = { readonly id: string; readonly title: string };

export type ChatEntry =
  | {
      readonly kind: "user";
      readonly id: string;
      readonly at: number;
      readonly text: string;
      readonly attachments: ReadonlyArray<ChatAttachmentRef>;
      /**
       * Not in a turn yet: queued (on its way to T3, or in its queue behind the running turn), held
       * (offline, or failing), or restored: left by an earlier page, it waits for a tap on Send or Drop
       * and never goes on its own (heldSession).
       */
      readonly pending: null | "queued" | "held" | "restored";
      /** Queued behind a running turn: the message a tap on Steer puts into that turn now. */
      readonly steer?: string;
      /** Pictures still on this device (outbox words): object URLs made by the view. */
      readonly localImages?: ReadonlyArray<File>;
      /** Where the words came from when not this page or T3: a Telegram message. */
      readonly via?: "telegram";
    }
  | {
      readonly kind: "assistant";
      readonly id: string;
      readonly at: number;
      readonly text: string;
      readonly streaming: boolean;
      readonly cards: ReadonlyArray<CardRef>;
      readonly audio: ReadonlyArray<AudioClip>;
      /** The agent threads the brain started or messaged in the same turn: tapping the reply opens them. */
      readonly agents: ReadonlyArray<AgentThreadRef>;
    }
  | {
      /** What the brain sent out with one of the user's send commands (a Telegram message): shown, never spoken. */
      readonly kind: "sent";
      readonly id: string;
      readonly at: number;
      readonly text: string;
      /** A file went with it. */
      readonly file: boolean;
      /** The picture that went, as a URL the chat can show (media follows the user, mediaRoute.ts). */
      readonly picture?: string;
    }
  | {
      /** A call's two lines: "Call started" before its first message, "Call ended" after its last. */
      readonly kind: "call";
      readonly edge: "start" | "end";
      readonly id: string;
      readonly at: number;
      readonly minutes: number;
      readonly turns: number;
    }
  | { readonly kind: "compaction"; readonly id: string; readonly at: number; readonly running: boolean }
  | { readonly kind: "since"; readonly id: string; readonly at: number }
  | { readonly kind: "day"; readonly id: string; readonly at: number; readonly label: string };

/** A call this page had: when it started and ended (v3 keeps the last ones in localStorage). */
export type CallRecord = { readonly id: string; readonly startedAt: number; readonly endedAt: number };

/** Words in the outbox, as the chat needs them (voiceOutbox's HeldWords). */
export type PendingWords = {
  readonly id: string;
  readonly messageId: string;
  readonly text: string;
  readonly at: number;
  readonly images: ReadonlyArray<File>;
  readonly recording: unknown;
  /** Delivered, waiting for T3's own copy (the chat shows it as queued until that row comes). */
  readonly sent?: boolean;
  /** Left by an earlier page or another tab: shown with Send and Drop, never sent on its own. */
  readonly restored?: boolean;
};

type Trigger = { readonly kind?: string };

const epoch = (iso: string | null | undefined) => {
  const value = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(value) ? value : 0;
};
/**
 * The brain's "..." (its silence) and replies left empty by their tags show nothing (Tim: no row, no time),
 * also while still streaming, in quotes, or behind the invisible topic mark (U+2063/U+2064) the voice adds
 * (Tim, 14 Dec: "get rid of these dots").
 */
const SILENT = /^[\s.…"'“”‘’`\u2063\u2064\u200b\u200c\u200d\u2060\ufeff]*$/;
/** A message the Telegram bridge brought in: `[telegram] words`. */
const TELEGRAM = /^\[telegram\]\s*/i;

const humanize = (id: string) => id.replace(/[-_]+/g, " ").replace(/#.*$/, "").trim();

const CARD_TAG = /\[card\b([^\]]*)\]/gi;
const CARD_ATTR = /(\w+)\s*=\s*"([^"]*)"/g;
const CARD_ID = /^[a-z0-9][a-z0-9-]{0,63}$/i;
const FOCUS_TAG = /\[(?:focus|show):\s*([^\]]*)\]/gi;
const ABOUT_TAG = /\[about:\s*([^\]]*)\]/gi;
const EMPTY_CARDS: ReadonlyArray<CardRef> = [];
const EMPTY_ATTACHMENTS: ReadonlyArray<ChatAttachmentRef> = [];
const TEMPLATE_TITLES: Readonly<Record<string, string>> = {
  todo: "Todo",
  todos: "Todo",
  "todo-list": "Todo",
  todolist: "Todo",
  tasks: "Todo",
  "task-list": "Todo",
  checklist: "Todo",
  chat: "Quick Chat",
  "quick-chat": "Quick Chat",
  quickchat: "Quick Chat",
  prompt: "Quick Chat",
  ask: "Quick Chat",
  "image-gen": "Image Gen",
  imagegen: "Image Gen",
  image: "Image Gen",
  images: "Image Gen",
  art: "Image Gen",
  picture: "Image Gen",
  "video-gen": "Video Gen",
  videogen: "Video Gen",
  video: "Video Gen",
  videos: "Video Gen",
  clip: "Video Gen",
  clips: "Video Gen",
};

/** The cards a reply names: the ones it made, and the ones it points the user at. */
export function replyCards(text: string): ReadonlyArray<CardRef> {
  if (!text.includes("[")) return EMPTY_CARDS;
  const seen = new Map<string, CardRef>();
  for (const match of text.matchAll(CARD_TAG)) {
    const body = match[1] ?? "";
    if (/^\s*remove\b/i.test(body)) continue;
    let id = "";
    let title = "";
    let template = "";
    for (const attr of body.matchAll(CARD_ATTR)) {
      const key = attr[1]!.toLowerCase();
      const val = attr[2]!.trim();
      if (key === "id") id = val;
      else if (key === "title") title = val;
      else if (key === "template") template = val;
    }
    if (template) {
      const norm = template.toLowerCase().replace(/[\s_]+/g, "-");
      const defaultTitle = TEMPLATE_TITLES[norm];
      if (defaultTitle) {
        const resolvedTitle = title || defaultTitle;
        const cardId = CARD_ID.test(id) ? id : `template:${norm}:${resolvedTitle}`;
        if (!seen.has(cardId)) seen.set(cardId, { id: cardId, title: resolvedTitle });
        continue;
      }
    }
    if (!CARD_ID.test(id)) continue;
    if (!seen.has(id)) seen.set(id, { id, title: title || humanize(id) });
  }
  for (const match of text.matchAll(FOCUS_TAG)) {
    const card = (match[1] ?? "").replace(/[`"']/g, "").replace(/#.*$/, "").trim();
    if (card !== "" && !seen.has(card)) seen.set(card, { id: card, title: humanize(card) });
  }
  for (const match of text.matchAll(ABOUT_TAG)) {
    const card = (match[1] ?? "").replace(/[`"']/g, "").replace(/#.*$/, "").trim();
    if (card !== "" && !seen.has(card)) seen.set(card, { id: card, title: humanize(card) });
  }
  return seen.size === 0 ? EMPTY_CARDS : [...seen.values()];
}

// Fast 24-hour HH:MM formatter cached by minute bucket (avoids Intl/toLocaleTimeString per row).
const clockCache = new Map<number, string>();
export function formatClock(at: number): string {
  if (at <= 0) return "";
  const minute = Math.floor(at / 60_000);
  const hit = clockCache.get(minute);
  if (hit !== undefined) return hit;
  const date = new Date(at);
  const h = date.getHours();
  const m = date.getMinutes();
  const text = `${h < 10 ? "0" : ""}${h}:${m < 10 ? "0" : ""}${m}`;
  if (clockCache.size > 512) clockCache.clear();
  clockCache.set(minute, text);
  return text;
}

// Fast calendar-day label cache: avoids calling toLocaleDateString() on every row every frame.
let todayMidnight = 0;
let tomorrowMidnight = 0;
let yesterdayMidnight = 0;
const dayLabelCache = new Map<number, string>();

function ensureDayBounds(now: number) {
  if (now >= todayMidnight && now < tomorrowMidnight) return;
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  todayMidnight = d.getTime();
  tomorrowMidnight = todayMidnight + 86_400_000;
  yesterdayMidnight = todayMidnight - 86_400_000;
  dayLabelCache.clear();
}

function dayLabelFast(at: number, now: number): string {
  ensureDayBounds(now);
  if (at >= todayMidnight && at < tomorrowMidnight) return "Today";
  if (at >= yesterdayMidnight && at < todayMidnight) return "Yesterday";
  // Bucket by 6-hour slice for non-today dates, then verify exact YMD once per unique date.
  const d = new Date(at);
  const key = d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();
  const cached = dayLabelCache.get(key);
  if (cached !== undefined) return cached;
  const label = d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  if (dayLabelCache.size > 128) dayLabelCache.clear();
  dayLabelCache.set(key, label);
  return label;
}

// Structural-sharing caches: unchanged bridge rows, agents, calls, held words and day dividers
// keep identical object references across streaming frames so React.memo skips them completely.
const EMPTY_AGENTS: ReadonlyArray<AgentThreadRef> = [];
type AssistantEntry = Extract<ChatEntry, { kind: "assistant" }>;
const withAgentsCache = new WeakMap<AssistantEntry, { readonly key: string; readonly entry: AssistantEntry }>();
/** The reply with its turn's agent threads (structurally shared while they stay the same). */
function withAgents(entry: AssistantEntry, agents: ReadonlyArray<AgentThreadRef>): AssistantEntry {
  const key = agents.map((agent) => `${agent.id}\u0000${agent.title ?? ""}`).join("\u0001");
  const cached = withAgentsCache.get(entry);
  if (cached !== undefined && cached.key === key) return cached.entry;
  const next = { ...entry, agents };
  withAgentsCache.set(entry, { key, entry: next });
  return next;
}

/** Each turn's agent threads (by run), from the brain's delegate_task and t3_thread_send calls. */
function agentsByRun(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  localEnvironmentId: string | null,
): Map<string, AgentThreadRef[]> | null {
  let byRun: Map<string, AgentThreadRef[]> | null = null;
  for (let i = 0; i < rows.length; i += 1) {
    const { item } = rows[i]!;
    if (!item.agentThreads || item.agentThreads.length === 0 || !item.runId) continue;
    byRun ??= new Map();
    const list = byRun.get(item.runId) ?? [];
    for (const agent of item.agentThreads) {
      // A thread on another machine (or before this one's id is known) can't be opened here.
      if (agent.environmentId != null && agent.environmentId !== localEnvironmentId) continue;
      const at = list.findIndex((known) => known.id === agent.id);
      if (at < 0) list.push(agent);
      else if (list[at]!.title === null && agent.title !== null) list[at] = agent;
    }
    if (list.length > 0) byRun.set(item.runId, list);
  }
  return byRun;
}

type ParsedRow = {
  readonly at: number;
  readonly messageId: string | null;
  readonly entry: ChatEntry | null;
};

const rowCache = new WeakMap<OrchestrationV2ProjectedTurnItem, ParsedRow>();
type CallEntry = Extract<ChatEntry, { kind: "call" }>;
const callCache = new WeakMap<CallRecord, { readonly turns: number; readonly start: CallEntry; readonly end: CallEntry }>();
// A reply that starts this soon after the call ended still belongs to the call (it answers its last words).
const CALL_REPLY_GRACE_MS = 60_000;
type UserEntry = Extract<ChatEntry, { kind: "user" }>;
const heldCache = new WeakMap<
  PendingWords,
  { readonly pending: "queued" | "held" | "restored"; readonly steer: boolean; readonly entry: UserEntry }
>();
const queuedCache = new WeakMap<QueuedMessage, { readonly steer: boolean; readonly entry: UserEntry }>();
// The entry id a message had from the outbox: T3's queue shows it under the same one, so its row stays.
const heldIds = new Map<string, string>();
const dayEntryCache = new Map<string, Extract<ChatEntry, { kind: "day" }>>();
let lastSinceEntry: Extract<ChatEntry, { kind: "since" }> | null = null;
let lastCompactingEntry: Extract<ChatEntry, { kind: "compaction" }> | null = null;

function parseRow(row: OrchestrationV2ProjectedTurnItem): ParsedRow {
  const cached = rowCache.get(row);
  if (cached !== undefined) return cached;
  const { item } = row;
  if (row.visibility === "synthetic") {
    const res: ParsedRow = { at: 0, messageId: null, entry: null };
    rowCache.set(row, res);
    return res;
  }
  const at = epoch(item.startedAt ?? item.updatedAt);
  const trigger = (item.trigger ?? null) as Trigger | null;
  let messageId: string | null = null;
  let entry: ChatEntry | null = null;

  if (item.type === "user_message") {
    messageId = item.messageId ?? null;
    // An outside wake (an agent's result, a message, a schedule) is the Agents tab's, not the chat's;
    // only audio it brings stays, as bare clips on lalala's side.
    if (trigger !== null && trigger.kind !== "session") {
      const audio = replyAudio(item.text);
      if (audio.length > 0) {
        entry = { kind: "assistant", id: item.id, at, text: "", streaming: false, cards: EMPTY_CARDS, audio, agents: EMPTY_AGENTS };
      }
    } else {
      const said = item.text.trim();
      const telegram = TELEGRAM.test(said);
      const text = telegram ? said.replace(TELEGRAM, "") : said;
      const attachments = item.attachments ?? EMPTY_ATTACHMENTS;
      // `/compact` is the compaction's own message: its row shows instead.
      if (!/^\/compact\b/.test(text) && (text !== "" || attachments.length > 0)) {
        entry = telegram
          ? { kind: "user", id: item.id, at, text, attachments, pending: null, via: "telegram" }
          : { kind: "user", id: item.id, at, text, attachments, pending: null };
      }
    }
  } else if (item.type === "assistant_message") {
    if (item.parentItemId === null) {
      const text = chatReplyText(hideResultTags(item.text), item.streaming);
      const cards = item.streaming ? EMPTY_CARDS : replyCards(item.text);
      const audio = item.streaming ? EMPTY_AUDIO : replyAudio(item.text);
      if (
        (!SILENT.test(text) || cards.length > 0 || audio.length > 0) &&
        (text !== "" || cards.length > 0 || audio.length > 0)
      ) {
        entry = { kind: "assistant", id: item.id, at, text, streaming: item.streaming, cards, audio, agents: EMPTY_AGENTS };
      }
    }
  } else if (item.type === "command_execution" && item.sent) {
    const picture = item.sent.path && isImagePath(item.sent.path) ? resolveImageUrl(item.sent.path) : "";
    entry = { kind: "sent", id: item.id, at, text: item.sent.text, file: item.sent.file, ...(picture ? { picture } : {}) };
  } else if (item.type === "compaction") {
    entry = { kind: "compaction", id: item.id, at, running: false };
  }

  const res: ParsedRow = { at, messageId, entry };
  rowCache.set(row, res);
  return res;
}

function getCallEntries(call: CallRecord, turns: number): { readonly start: CallEntry; readonly end: CallEntry } {
  const cached = callCache.get(call);
  if (cached !== undefined && cached.turns === turns) return cached;
  const minutes = Math.max(1, Math.round((call.endedAt - call.startedAt) / 60_000));
  const start: CallEntry = { kind: "call", edge: "start", id: `call:${call.id}`, at: call.startedAt, minutes, turns };
  const end: CallEntry = { kind: "call", edge: "end", id: `call-end:${call.id}`, at: call.endedAt, minutes, turns };
  const next = { turns, start, end };
  callCache.set(call, next);
  return next;
}

function getHeldEntry(
  words: PendingWords,
  pending: "queued" | "held" | "restored",
  steer: boolean,
): UserEntry {
  const cached = heldCache.get(words);
  if (cached !== undefined && cached.pending === pending && cached.steer === steer) return cached.entry;
  if (heldIds.size > 256) heldIds.clear();
  heldIds.set(words.messageId, `held:${words.id}`);
  const entry: UserEntry = {
    kind: "user",
    id: `held:${words.id}`,
    at: words.at,
    text: pending === "restored" ? restoredText(words) : words.text,
    attachments: EMPTY_ATTACHMENTS,
    pending,
    localImages: words.images,
    ...(steer ? { steer: words.messageId } : {}),
  };
  heldCache.set(words, { pending, steer, entry });
  return entry;
}

/** A message in T3's queue that this page's outbox no longer has (sent a while ago, or from another device). */
function getQueuedEntry(message: QueuedMessage, steer: boolean): UserEntry {
  const cached = queuedCache.get(message);
  if (cached !== undefined && cached.steer === steer) return cached.entry;
  const telegram = TELEGRAM.test(message.text);
  const entry: UserEntry = {
    kind: "user",
    id: heldIds.get(message.messageId) ?? `queued:${message.messageId}`,
    at: message.at,
    text: telegram ? message.text.replace(TELEGRAM, "") : message.text,
    attachments: message.attachments,
    pending: "queued",
    ...(telegram ? { via: "telegram" as const } : {}),
    ...(steer ? { steer: message.messageId } : {}),
  };
  queuedCache.set(message, { steer, entry });
  return entry;
}

function getDayEntry(label: string, firstId: string, at: number): Extract<ChatEntry, { kind: "day" }> {
  const id = `day:${label}:${firstId}`;
  const cached = dayEntryCache.get(id);
  if (cached !== undefined && cached.at === at) return cached;
  const entry: Extract<ChatEntry, { kind: "day" }> = { kind: "day", id, at, label };
  if (dayEntryCache.size > 256) dayEntryCache.clear();
  dayEntryCache.set(id, entry);
  return entry;
}

export type ChatInput = {
  readonly rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly held: ReadonlyArray<PendingWords>;
  /** Held words that waited past a normal send (the outbox shows them as held, not sending). */
  readonly heldLong: boolean;
  /** What waits in T3's queue behind the running turn, in the order it will go. */
  readonly queue?: BrainQueue;
  readonly calls: ReadonlyArray<CallRecord>;
  /** The thread goes back further than `rows` (an older page can still load). */
  readonly older?: boolean;
  readonly compacting: boolean;
  /** This T3's environment: replies link only agent threads that live in it. */
  readonly localEnvironmentId?: string | null;
  /** When the user last had the chat open (ms), for the "new since you left" line; null: no line. */
  readonly lastSeenAt: number | null;
  readonly now: number;
};

let lastChatCall: {
  readonly input: ChatInput;
  readonly result: ChatEntry[];
} | null = null;

/** Fast path: if only the last streaming assistant row changed, replace just the tail entry in O(1). */
function tryTailStreamingFastPath(input: ChatInput): ChatEntry[] | null {
  if (lastChatCall === null) return null;
  const prev = lastChatCall.input;
  const prevOut = lastChatCall.result;
  const n = input.rows.length;
  if (
    n === 0 ||
    n !== prev.rows.length ||
    prevOut.length === 0 ||
    input.held !== prev.held ||
    input.queue !== prev.queue ||
    input.heldLong !== prev.heldLong ||
    input.calls !== prev.calls ||
    input.older !== prev.older ||
    input.compacting !== prev.compacting ||
    input.localEnvironmentId !== prev.localEnvironmentId ||
    input.lastSeenAt !== prev.lastSeenAt
  ) {
    return null;
  }
  const prevTailRow = prev.rows[n - 1]!;
  const nextTailRow = input.rows[n - 1]!;
  // Ending a run can close a cursor before the tail (for example a tool call follows it).
  if (prevTailRow === nextTailRow) return input.rows === prev.rows ? prevOut : null;
  if (
    nextTailRow.item.type !== "assistant_message" ||
    nextTailRow.item.id !== prevTailRow.item.id ||
    nextTailRow.item.startedAt !== prevTailRow.item.startedAt
  ) {
    return null;
  }
  const lastOut = prevOut[prevOut.length - 1]!;
  if (lastOut.kind !== "assistant" || lastOut.id !== nextTailRow.item.id || lastOut.agents.length > 0) return null;
  for (let i = 0; i < n - 1; i += 1) {
    if (input.rows[i] !== prev.rows[i]) return null;
    // Its growing words may show it is a cut reply written again (cutReply.ts).
    const { cut, runId } = input.rows[i]!.item;
    if (cut === true && runId === nextTailRow.item.runId) return null;
  }
  const parsed = parseRow(nextTailRow);
  if (parsed.entry === null || parsed.entry.kind !== "assistant" || parsed.entry.at !== lastOut.at) {
    return null;
  }
  const nextOut = prevOut.slice();
  nextOut[nextOut.length - 1] = parsed.entry;
  lastChatCall = { input, result: nextOut };
  return nextOut;
}

/** The chat's entries, oldest first. */
export function chatEntries(input: ChatInput): ChatEntry[] {
  const fast = tryTailStreamingFastPath(input);
  if (fast !== null) return fast;

  const entries: ChatEntry[] = [];
  const { messages: queued, turn } = input.queue ?? EMPTY_QUEUE;
  const inQueue = new Set(queued.map((message) => message.messageId));
  const onThread = input.held.length > 0 ? new Set<string>() : null;
  const hasCalls = input.calls.length > 0;
  const userAts: number[] | null = hasCalls ? [] : null;

  let sorted = true;
  let prevAt = -Infinity;
  // Where the rows held here begin: a call before it can't show its words or count its turns.
  let firstAt = Infinity;

  const runAgents = agentsByRun(input.rows, input.localEnvironmentId ?? null);
  const restarted = restartedReplies(input.rows);
  for (let i = 0; i < input.rows.length; i += 1) {
    const row = input.rows[i]!;
    const parsed = parseRow(row);
    if (parsed.at > 0 && parsed.at < firstAt) firstAt = parsed.at;
    // A message T3 put back in its queue (its turn ended as it was steered) keeps its old row: it waits.
    if (parsed.messageId !== null && inQueue.has(parsed.messageId)) continue;
    if (onThread !== null && parsed.messageId !== null) onThread.add(parsed.messageId);
    let entry = parsed.entry;
    if (entry === null || restarted.has(row.item.id)) continue;
    if (runAgents !== null && entry.kind === "assistant" && row.item.runId) {
      const agents = runAgents.get(row.item.runId);
      if (agents !== undefined) entry = withAgents(entry, agents);
    }
    if (entry.at < prevAt) sorted = false;
    prevAt = entry.at;
    entries.push(entry);
    if (userAts !== null && entry.kind === "user") userAts.push(entry.at);
  }

  if (hasCalls && userAts !== null) {
    for (let i = 0; i < input.calls.length; i += 1) {
      const call = input.calls[i]!;
      // Tim, 10 Dec ("when i scroll up in the chat, why do i see this and not the chat history?"):
      // calls from before the loaded rows showed as bare lines with "0 turns". A call shows once
      // its rows are here: one that ended before them (an older page, or an earlier brain thread),
      // or, while older pages remain, one that began before them, waits.
      if (call.endedAt < firstAt || (input.older === true && call.startedAt < firstAt)) continue;
      let turns = 0;
      for (let j = 0; j < userAts.length; j += 1) {
        const at = userAts[j]!;
        if (at >= call.startedAt && at <= call.endedAt) turns += 1;
      }
      const { start, end } = getCallEntries(call, turns);
      // Pushed out of order on purpose: the sort below puts each where it belongs.
      sorted = false;
      entries.push(start, end);
    }
  }

  if (!sorted) entries.sort((a, b) => a.at - b.at);
  // "Call ended" goes after the replies that answer the call's last words, even if they began
  // a moment after the hang-up.
  if (hasCalls) {
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      if (entry.kind !== "call" || entry.edge !== "end") continue;
      let to = i;
      while (to + 1 < entries.length) {
        const next = entries[to + 1]!;
        const reply = next.kind === "assistant" || next.kind === "sent";
        if (!reply || next.at - entry.at > CALL_REPLY_GRACE_MS) break;
        to += 1;
      }
      if (to > i) {
        entries.splice(i, 1);
        entries.splice(to, 0, entry);
        i = to;
      }
    }
  }

  // The user's words not on the thread yet, at the end: what T3 has queued in the order it will go, then
  // what is still on its way there, in the order it was said.
  const steers = (messageId: string) => turn !== null && turn !== messageId;
  if (queued.length > 0) {
    const mine = new Map(input.held.map((words) => [words.messageId, words]));
    for (const message of queued) {
      const words = mine.get(message.messageId);
      const steer = steers(message.messageId);
      // This page's own copy has the pictures at once; T3's have to load first.
      entries.push(words !== undefined && words.restored !== true ? getHeldEntry(words, "queued", steer) : getQueuedEntry(message, steer));
    }
  }
  if (input.held.length > 0 && onThread !== null) {
    for (let i = 0; i < input.held.length; i += 1) {
      const words = input.held[i]!;
      if (onThread.has(words.messageId) || inQueue.has(words.messageId)) continue;
      const restored = words.restored === true && words.sent !== true;
      if (!restored && words.text.trim() === "" && words.images.length === 0) continue;
      const pending = restored
        ? "restored"
        : !words.sent && (input.heldLong || words.recording !== null)
          ? "held"
          : "queued";
      entries.push(getHeldEntry(words, pending, pending === "queued" && steers(words.messageId)));
    }
  }
  if (input.compacting) {
    if (lastCompactingEntry === null) {
      lastCompactingEntry = { kind: "compaction", id: "compacting", at: input.now, running: true };
    }
    entries.push(lastCompactingEntry);
  } else {
    lastCompactingEntry = null;
  }

  // "New since you left": before the first thing from the brain or outside after the user was last here.
  if (input.lastSeenAt !== null) {
    const lastSeen = input.lastSeenAt;
    let index = -1;
    let userSince = false;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      if (entry.at <= lastSeen) continue;
      if (entry.kind === "user") {
        userSince = true;
        break;
      }
      if (entry.kind === "assistant" || entry.kind === "sent") {
        index = i;
        break;
      }
    }
    if (index >= 0 && !userSince) {
      const at = entries[index]!.at;
      if (lastSinceEntry === null || lastSinceEntry.at !== at) {
        lastSinceEntry = { kind: "since", id: "since", at };
      }
      entries.splice(index, 0, lastSinceEntry);
    }
  }

  // A day line where the day changes (and at the top).
  const withDays: ChatEntry[] = [];
  let lastDay = "";
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (entry.at > 0) {
      const label = dayLabelFast(entry.at, input.now);
      if (label !== lastDay) {
        withDays.push(getDayEntry(label, entry.id, entry.at));
        lastDay = label;
      }
    }
    withDays.push(entry);
  }
  lastChatCall = { input, result: withDays };
  return withDays;
}

/** How many entries the list draws at once; scrolling up draws this many more. */
export const WINDOW = 60;
export const WINDOW_STEP = 40;
