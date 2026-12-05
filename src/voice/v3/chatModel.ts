/**
 * v3's one chat, as a list: the brain thread's rows (the bridge's), the user's words still in the
 * outbox, the agents the brain started, finished calls, compactions and the "new since you left"
 * line, in time order. Pure (no React, no DOM), so the list is cheap to rebuild and easy to test.
 */
import type { ChatAttachmentRef, OrchestrationV2ProjectedTurnItem } from "../../t3/contracts";
import type { AgentRun } from "../agents/model";
import { chatReplyText } from "../chatText";

export type CardRef = { readonly id: string; readonly title: string };

export type ChatEntry =
  | {
      readonly kind: "user";
      readonly id: string;
      readonly at: number;
      readonly text: string;
      readonly attachments: ReadonlyArray<ChatAttachmentRef>;
      /** Still in the outbox: on its way, or held (offline, or failing). */
      readonly pending: null | "sending" | "held";
      /** Pictures still on this device (outbox words): object URLs made by the view. */
      readonly localImages?: ReadonlyArray<File>;
    }
  | {
      readonly kind: "assistant";
      readonly id: string;
      readonly at: number;
      readonly text: string;
      readonly streaming: boolean;
      readonly cards: ReadonlyArray<CardRef>;
    }
  | { readonly kind: "agent"; readonly id: string; readonly at: number; readonly agent: AgentRun }
  | {
      readonly kind: "result";
      readonly id: string;
      readonly at: number;
      readonly label: string;
      readonly text: string;
      readonly outcome: string | null;
    }
  | {
      readonly kind: "call";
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
};

type Trigger = { readonly kind?: string; readonly outcome?: string | null; readonly lead?: string };

const epoch = (iso: string | null | undefined) => {
  const value = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(value) ? value : 0;
};
const startOf = ({ item }: OrchestrationV2ProjectedTurnItem) => epoch(item.startedAt ?? item.updatedAt);
/** The brain's "..." (its silence) and replies left empty by their tags show nothing. */
const SILENT = /^[\s.…]*$/;

const humanize = (id: string) => id.replace(/[-_]+/g, " ").replace(/#.*$/, "").trim();

const CARD_TAG = /\[card\b([^\]]*)\]/gi;
const CARD_ATTR = /(\w+)\s*=\s*"([^"]*)"/g;
const CARD_ID = /^[a-z0-9][a-z0-9-]{0,63}$/i;
const FOCUS_TAG = /\[focus:\s*([^\]]*)\]/gi;
const ABOUT_TAG = /\[about:\s*([^\]]*)\]/gi;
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
export function replyCards(text: string): CardRef[] {
  if (!text.includes("[")) return [];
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
  return [...seen.values()];
}

const TRIGGER_LABEL: Record<string, string> = {
  delegated: "Agent",
  message: "Message",
  scheduled: "Scheduled",
};

const dayLabel = (at: number, now: number) => {
  const day = new Date(at);
  const today = new Date(now);
  const same = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (same(day, today)) return "Today";
  const yesterday = new Date(now - 86_400_000);
  if (same(day, yesterday)) return "Yesterday";
  return day.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
};

export type ChatInput = {
  readonly rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly held: ReadonlyArray<PendingWords>;
  /** Held words that waited past a normal send (the outbox shows them as held, not sending). */
  readonly heldLong: boolean;
  readonly agents: ReadonlyArray<AgentRun>;
  readonly calls: ReadonlyArray<CallRecord>;
  readonly compacting: boolean;
  /** When the user last had the chat open (ms), for the "new since you left" line; null: no line. */
  readonly lastSeenAt: number | null;
  readonly now: number;
};

/** The chat's entries, oldest first. */
export function chatEntries(input: ChatInput): ChatEntry[] {
  const entries: ChatEntry[] = [];
  const onThread = new Set<string>();
  const rows = input.rows.toSorted((a, b) => startOf(a) - startOf(b));
  for (const row of rows) {
    const { item } = row;
    if (row.visibility === "synthetic") continue;
    const at = startOf(row);
    const trigger = (item.trigger ?? null) as Trigger | null;
    if (item.type === "user_message") {
      if (item.messageId) onThread.add(item.messageId);
      if (trigger !== null && trigger.kind !== "session") {
        entries.push({
          kind: "result",
          id: item.id,
          at,
          label: TRIGGER_LABEL[trigger.kind ?? ""] ?? "Result",
          text: trigger.lead ?? "",
          outcome: trigger.outcome ?? null,
        });
        continue;
      }
      const text = item.text.trim();
      const attachments = item.attachments ?? [];
      // `/compact` is the compaction's own message: its row shows instead.
      if (/^\/compact\b/.test(text) || (text === "" && attachments.length === 0)) continue;
      entries.push({ kind: "user", id: item.id, at, text, attachments, pending: null });
      continue;
    }
    if (item.type === "notification") {
      if (trigger === null || trigger.kind !== "delegated") continue;
      entries.push({
        kind: "result",
        id: item.id,
        at,
        label: "Agent",
        text: trigger.lead ?? "",
        outcome: trigger.outcome ?? null,
      });
      continue;
    }
    if (item.type === "assistant_message") {
      if (item.parentItemId !== null) continue;
      const text = chatReplyText(item.text, item.streaming);
      const cards = item.streaming ? [] : replyCards(item.text);
      if (SILENT.test(text) && cards.length === 0 && !item.streaming) continue;
      if (text === "" && cards.length === 0) continue;
      entries.push({ kind: "assistant", id: item.id, at, text, streaming: item.streaming, cards });
      continue;
    }
    if (item.type === "compaction") {
      entries.push({ kind: "compaction", id: item.id, at, running: false });
    }
  }

  for (const agent of input.agents) {
    entries.push({ kind: "agent", id: `agent:${agent.id}`, at: epoch(agent.startedAt), agent });
  }
  const userAts = entries.filter((entry) => entry.kind === "user").map((entry) => entry.at);
  for (const call of input.calls) {
    const turns = userAts.filter((at) => at >= call.startedAt && at <= call.endedAt).length;
    entries.push({
      kind: "call",
      id: `call:${call.id}`,
      at: call.startedAt,
      minutes: Math.max(1, Math.round((call.endedAt - call.startedAt) / 60_000)),
      turns,
    });
  }

  entries.sort((a, b) => a.at - b.at);

  // The user's words not on the thread yet: at the end, in the order they were said.
  for (const words of input.held) {
    if (onThread.has(words.messageId)) continue;
    if (words.text.trim() === "" && words.images.length === 0) continue;
    entries.push({
      kind: "user",
      id: `held:${words.id}`,
      at: words.at,
      text: words.text,
      attachments: [],
      pending: input.heldLong || words.recording !== null ? "held" : "sending",
      localImages: words.images,
    });
  }
  if (input.compacting) {
    entries.push({ kind: "compaction", id: "compacting", at: input.now, running: true });
  }

  // "New since you left": before the first thing from the brain or outside after the user was last here.
  if (input.lastSeenAt !== null) {
    const index = entries.findIndex(
      (entry) =>
        entry.at > input.lastSeenAt! &&
        (entry.kind === "assistant" || entry.kind === "result" || entry.kind === "agent"),
    );
    const userSince = entries.some((entry, at) => at < index && entry.kind === "user" && entry.at > input.lastSeenAt!);
    if (index >= 0 && !userSince) {
      entries.splice(index, 0, { kind: "since", id: "since", at: entries[index]!.at });
    }
  }

  // A day line where the day changes (and at the top).
  const withDays: ChatEntry[] = [];
  let lastDay = "";
  for (const entry of entries) {
    const label = dayLabel(entry.at, input.now);
    if (label !== lastDay && entry.at > 0) {
      withDays.push({ kind: "day", id: `day:${label}:${entry.id}`, at: entry.at, label });
      lastDay = label;
    }
    withDays.push(entry);
  }
  return withDays;
}

/** How many entries the list draws at once; scrolling up draws this many more. */
export const WINDOW = 60;
export const WINDOW_STEP = 40;
