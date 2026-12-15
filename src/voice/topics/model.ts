/**
 * Topics: every thing the user and the brain work on, kept as a numbered list so nothing is
 * forgotten (docs/topics.md). The brain creates and updates them with `[topic …]` tags in its
 * replies (never spoken, never shown); results from linked threads attach themselves through the
 * away inbox. Both harnesses run this on the brain thread's rows (the app's server always,
 * vite/t3bridge.mjs; lalala.talk's tab while it is open) and the canvas's Topics card draws it, so
 * it imports nothing at runtime.
 *
 *   [topic id="stt" title="Speech-to-text" state=working waiting="a worker" summary="…" context="…" thread="<id>"]
 *   [topic done id="stt"]   [topic drop id="stt"]
 *
 * `[new topic]` (an outside result) is a different tag and never parsed here.
 */
import type { Inbox, InboxItem } from "../inbox/capture";

export const TOPIC_STATES = ["working", "waiting-you", "waiting", "open", "done", "dropped"] as const;
export type TopicState = (typeof TOPIC_STATES)[number];
type LiveState = Exclude<TopicState, "done" | "dropped">;

export type TopicHistory = { readonly at: string; readonly kind: string; readonly text: string };

export type Topic = {
  /** The brain's slug ("stt-accuracy"). */
  readonly id: string;
  /** The spoken handle ("what about 3"): lowest free number among topics not yet in the Done fold. */
  readonly n: number;
  readonly title: string;
  readonly state: TopicState;
  /** The state before done or dropped, so a closed topic stays in its group until the call ends. */
  readonly was: LiveState | null;
  readonly waitingOn: string | null;
  readonly summary: string;
  /** For the brain: where it lives, who owns it, what was decided. */
  readonly context: string;
  /** Threads working on it (T3 thread ids). */
  readonly threads: ReadonlyArray<string>;
  /** Away-inbox items attached to it. */
  readonly inbox: ReadonlyArray<string>;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Last time the brain tagged it (a reply carried its tag). */
  readonly mentionedAt: string;
  readonly heardAt: string | null;
  /** An update came in the user hasn't heard yet. */
  readonly new: boolean;
  /** The inbox item that made it new: heard there, heard here. */
  readonly newFrom: string | null;
  /** The last inbox item attached and the summary it gave, so its later, fuller summary follows. */
  readonly attached: { readonly item: string; readonly summary: string } | null;
  readonly closedAt: string | null;
  /** In the Done fold since (the call it closed in ended); deleted after 14 days. */
  readonly archivedAt: string | null;
  readonly history: ReadonlyArray<TopicHistory>;
};

export type Topics = {
  readonly topics: ReadonlyArray<Topic>;
  /** Brain replies whose tags were applied (turn item ids), newest last. */
  readonly applied: ReadonlyArray<string>;
  /** When the store began: older replies and inbox items never fill it. */
  readonly since: string;
};

export type TopicChange =
  | { readonly tags: string }
  | { readonly done: string }
  | { readonly drop: string }
  | { readonly heard: ReadonlyArray<string> }
  | { readonly call: "start" | "end" }
  | { readonly remove: ReadonlyArray<string> };

export const emptyTopics = (now = new Date()): Topics => ({ topics: [], applied: [], since: now.toISOString() });

export const FOLD_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
export const QUIET_AFTER_MS = 24 * 60 * 60 * 1000;
const MAX_HISTORY = 20;
const MAX_APPLIED = 500;
const MAX_TOPICS = 300;
const TITLE_CHARS = 60;
const SUMMARY_CHARS = 200;
const CONTEXT_CHARS = 400;
const WAITING_CHARS = 80;

// ---------------------------------------------------------------------------------------------
// Tags

/** One `[topic …]` tag: a space after `topic`, so `[topics: …]` and `[new topic]` never match. */
const TOPIC_TAG = /\[topic\s([^\]]*)\]/gi;
/** Every `[topic …]` tag, for speech and the chat to leave out. */
export const ANY_TOPIC_TAG = /\s*\[topic\s[^\]]*\]\s*/gi;
const ATTR = /([a-z]+)\s*=\s*(?:"([^"]*)"|“([^”]*)”|'([^']*)'|([^\s"'“”]+))/gi;

export type TopicTag =
  | {
      readonly kind: "upsert";
      readonly id: string;
      readonly title?: string;
      readonly state?: LiveState;
      readonly waiting?: string;
      readonly summary?: string;
      readonly context?: string;
      readonly thread?: string;
    }
  | { readonly kind: "done" | "drop"; readonly id: string };

const slug = (raw: string) =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
const clip = (text: string, max: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};
const LIVE: ReadonlySet<string> = new Set(["working", "waiting-you", "waiting", "open"]);

/** The `[topic …]` tags in a reply, in order. */
export function parseTopicTags(text: string): TopicTag[] {
  if (!text.includes("[topic")) return [];
  const tags: TopicTag[] = [];
  for (const match of text.matchAll(TOPIC_TAG)) {
    const body = match[1] ?? "";
    const verb = /^\s*(done|drop)\b/i.exec(body)?.[1]?.toLowerCase() as "done" | "drop" | undefined;
    const attrs: Record<string, string> = {};
    for (const attr of body.matchAll(ATTR)) {
      attrs[attr[1]!.toLowerCase()] = (attr[2] ?? attr[3] ?? attr[4] ?? attr[5] ?? "").trim();
    }
    const id = slug(attrs.id ?? "");
    if (id === "") continue;
    if (verb) {
      tags.push({ kind: verb, id });
      continue;
    }
    const state = attrs.state?.toLowerCase().replace(/[\s_]+/g, "-");
    if (state === "done" || state === "dropped") {
      tags.push({ kind: state === "done" ? "done" : "drop", id });
      continue;
    }
    tags.push({
      kind: "upsert",
      id,
      ...(attrs.title ? { title: clip(attrs.title, TITLE_CHARS) } : {}),
      ...(state && LIVE.has(state) ? { state: state as LiveState } : {}),
      ...(attrs.waiting !== undefined ? { waiting: clip(attrs.waiting, WAITING_CHARS) } : {}),
      ...(attrs.summary ? { summary: clip(attrs.summary, SUMMARY_CHARS) } : {}),
      ...(attrs.context ? { context: clip(attrs.context, CONTEXT_CHARS) } : {}),
      ...(attrs.thread ? { thread: attrs.thread.replace(/[`"]/g, "").trim() } : {}),
    });
  }
  return tags;
}

/** A reply without its `[topic …]` tags (for speech and the chat). */
export const stripTopicTags = (text: string) => (text.includes("[topic") ? text.replace(ANY_TOPIC_TAG, " ") : text);

// ---------------------------------------------------------------------------------------------
// Store

type Draft = { -readonly [K in keyof Topic]: Topic[K] };

const isClosed = (topic: Pick<Topic, "state">) => topic.state === "done" || topic.state === "dropped";
const listed = (topic: Topic) => topic.archivedAt === null;

/** The lowest positive number no topic outside the Done fold holds. */
export function lowestFreeNumber(topics: ReadonlyArray<Pick<Topic, "n" | "archivedAt">>): number {
  const taken = new Set(topics.filter((topic) => topic.archivedAt === null).map((topic) => topic.n));
  let n = 1;
  while (taken.has(n)) n += 1;
  return n;
}

const titleOf = (id: string) => {
  const words = id.replace(/-+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

function note(topic: Draft, at: string, kind: string, text: string) {
  topic.history = [...topic.history, { at, kind, text: clip(text, 140) }].slice(-MAX_HISTORY);
}

function close(topic: Draft, how: "done" | "dropped", at: string) {
  if (topic.state === how) return;
  if (!isClosed(topic)) topic.was = topic.state as LiveState;
  topic.state = how;
  topic.closedAt = at;
  topic.updatedAt = at;
  topic.new = false;
  topic.newFrom = null;
  note(topic, at, how, how === "done" ? "done" : "dropped");
}

/** Applies the brain's tags. */
function applyTags(list: Draft[], tags: ReadonlyArray<TopicTag>, at: string) {
  for (const tag of tags) {
    let topic = list.find((entry) => entry.id === tag.id);
    if (tag.kind !== "upsert") {
      if (!topic) continue;
      topic.mentionedAt = at;
      close(topic, tag.kind === "done" ? "done" : "dropped", at);
      continue;
    }
    // A new id with the title of a topic still in play is that topic (the brain gets its id back).
    if (!topic && tag.title) {
      const same = tag.title.toLowerCase();
      topic = list.find((entry) => listed(entry) && !isClosed(entry) && entry.title.toLowerCase() === same);
    }
    if (!topic) {
      topic = {
        id: tag.id,
        n: lowestFreeNumber(list),
        title: tag.title ?? titleOf(tag.id),
        state: tag.state ?? "open",
        was: null,
        waitingOn: tag.waiting || null,
        summary: tag.summary ?? "",
        context: tag.context ?? "",
        threads: tag.thread ? [tag.thread] : [],
        inbox: [],
        createdAt: at,
        updatedAt: at,
        mentionedAt: at,
        heardAt: null,
        new: false,
        newFrom: null,
        attached: null,
        closedAt: null,
        archivedAt: null,
        history: [],
      };
      note(topic, at, "created", tag.summary ?? "created");
      list.push(topic);
      continue;
    }
    // Tagged again after it went to the fold: back in play, with a number again.
    if (topic.archivedAt !== null) {
      topic.n = lowestFreeNumber(list);
      topic.archivedAt = null;
    }
    topic.mentionedAt = at;
    let changed = false;
    if (isClosed(topic) && tag.state === undefined) {
      topic.state = topic.was ?? "open";
      topic.closedAt = null;
      changed = true;
      note(topic, at, "state", `reopened: ${topic.state}`);
    }
    if (tag.title && tag.title !== topic.title) {
      topic.title = tag.title;
      changed = true;
    }
    if (tag.state && tag.state !== topic.state) {
      topic.state = tag.state;
      topic.closedAt = null;
      changed = true;
      note(topic, at, "state", tag.state);
    }
    if (tag.waiting !== undefined && (tag.waiting || null) !== topic.waitingOn) {
      topic.waitingOn = tag.waiting || null;
      changed = true;
    }
    if (tag.summary && tag.summary !== topic.summary) {
      topic.summary = tag.summary;
      changed = true;
      note(topic, at, "update", tag.summary);
    }
    if (tag.context && tag.context !== topic.context) {
      topic.context = tag.context;
      changed = true;
    }
    if (tag.thread && !topic.threads.includes(tag.thread)) {
      topic.threads = [...topic.threads, tag.thread];
      changed = true;
    }
    if (changed) topic.updatedAt = at;
  }
}

/** Closed topics go to the Done fold (their number frees up); fold entries older than 14 days go. */
function sweep(list: Draft[], now: Date): Draft[] {
  const at = now.toISOString();
  for (const topic of list) if (isClosed(topic) && topic.archivedAt === null) topic.archivedAt = at;
  return prune(list, now);
}

function prune(list: Draft[], now: Date): Draft[] {
  const kept = list.filter(
    (topic) => topic.archivedAt === null || now.getTime() - Date.parse(topic.archivedAt) < FOLD_KEEP_MS,
  );
  // Too many: the oldest in the fold go first.
  if (kept.length <= MAX_TOPICS) return kept;
  const fold = kept.filter((topic) => topic.archivedAt !== null).sort((a, b) => Date.parse(a.archivedAt!) - Date.parse(b.archivedAt!));
  const drop = new Set(fold.slice(0, kept.length - MAX_TOPICS).map((topic) => topic.id));
  return kept.filter((topic) => !drop.has(topic.id));
}

const draftOf = (store: Topics): Draft[] => store.topics.map((topic) => ({ ...topic }));
const result = (store: Topics, list: Draft[], applied = store.applied): Topics => {
  const next: Topics = { topics: list, applied, since: store.since };
  return JSON.stringify(next) === JSON.stringify(store) ? store : next;
};

/** The store with a change applied (the card's buttons, the brain's tags, playback, call start/end). */
export function applyTopicChange(store: Topics, change: TopicChange, now = new Date()): Topics {
  const at = now.toISOString();
  let list = draftOf(store);
  if ("tags" in change) applyTags(list, parseTopicTags(change.tags), at);
  else if ("done" in change || "drop" in change) {
    const id = "done" in change ? change.done : change.drop;
    const topic = list.find((entry) => entry.id === id);
    if (topic) close(topic, "done" in change ? "done" : "dropped", at);
  } else if ("heard" in change) {
    for (const topic of list) {
      if (!change.heard.includes(topic.id) || !topic.new) continue;
      topic.new = false;
      topic.newFrom = null;
      topic.heardAt = at;
    }
  } else if ("call" in change) {
    // A call ended: what closed in it goes to the fold. A call starting sweeps a missed end.
    list = sweep(list, now);
  } else if ("remove" in change) {
    list = list.filter((topic) => !change.remove.includes(topic.id));
  }
  return result(store, prune(list, now));
}

/** A finished brain reply, as both bridges slim it. */
export type TopicReply = { readonly id: string; readonly text: string; readonly at: string };

/**
 * The store with what the brain thread holds taken in: the tags of replies not applied yet (in
 * order), inbox items attached to their topics (a linked thread's result, or one whose reply carries
 * the topic's tag), and `new` off for those heard in the inbox. The same store back when nothing changed.
 */
export function syncTopics(
  store: Topics,
  replies: Iterable<TopicReply>,
  inbox: Pick<Inbox, "items">,
  now = new Date(),
): Topics {
  const list = draftOf(store);
  const since = Date.parse(store.since);
  const done = new Set(store.applied);
  const applied = [...store.applied];
  const tagsOf = new Map<string, TopicTag[]>();
  for (const reply of replies) {
    const tags = parseTopicTags(reply.text);
    if (tags.length === 0) continue;
    tagsOf.set(reply.id, tags);
    if (done.has(reply.id) || Date.parse(reply.at) < since) continue;
    applyTags(list, tags, reply.at > now.toISOString() ? now.toISOString() : reply.at);
    applied.push(reply.id);
    done.add(reply.id);
  }
  attachInbox(list, inbox.items, tagsOf, since, now);
  return result(store, prune(list, now), applied.slice(-MAX_APPLIED));
}

const itemSummary = (item: InboxItem) => clip(item.summary, SUMMARY_CHARS);

function attachInbox(
  list: Draft[],
  items: ReadonlyArray<InboxItem>,
  tagsOf: ReadonlyMap<string, ReadonlyArray<TopicTag>>,
  since: number,
  now: Date,
) {
  const at = now.toISOString();
  const taken = new Set(list.flatMap((topic) => topic.inbox));
  const byId = new Map(items.map((item) => [item.id, item]));
  for (const item of items) {
    if (taken.has(item.id) || Date.parse(item.at) < since) continue;
    const tagged = item.replyId ? (tagsOf.get(item.replyId) ?? []).map((tag) => tag.id) : [];
    const topic =
      list.find((entry) => listed(entry) && tagged.includes(entry.id)) ??
      (item.threadId ? list.find((entry) => listed(entry) && entry.threads.includes(item.threadId!)) : undefined);
    if (!topic) continue;
    const summary = itemSummary(item);
    topic.inbox = [...topic.inbox, item.id].slice(-50);
    topic.summary = summary;
    topic.attached = { item: item.id, summary };
    topic.updatedAt = at;
    topic.new = !item.heard && !isClosed(topic);
    topic.newFrom = topic.new ? item.id : null;
    note(topic, at, "result", `${item.from}: ${summary}`);
    taken.add(item.id);
  }
  for (const topic of list) {
    // The item's fuller summary once the brain's reply about it finished, unless something else spoke since.
    const last = topic.attached && byId.get(topic.attached.item);
    if (last && topic.attached && topic.summary === topic.attached.summary) {
      const summary = itemSummary(last);
      if (summary !== topic.summary) {
        topic.summary = summary;
        topic.attached = { item: last.id, summary };
      }
    }
    // Heard in the inbox: heard here.
    if (topic.new && topic.newFrom && byId.get(topic.newFrom)?.heard) {
      topic.new = false;
      topic.heardAt = byId.get(topic.newFrom)?.heardAt ?? at;
      topic.newFrom = null;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Views

export type TopicGroup = "you" | "new" | "working" | "quiet" | "open";
export const GROUP_ORDER: ReadonlyArray<TopicGroup> = ["you", "new", "working", "quiet", "open"];
export const GROUP_LABEL: Readonly<Record<TopicGroup, string>> = {
  you: "Needs you",
  new: "New",
  working: "Working",
  quiet: "Quiet",
  open: "Open",
};

/** Which group a topic shows in; a closed one stays in the group it was in, ticked or struck. */
export function groupOf(topic: Topic, now = new Date()): TopicGroup {
  const state = isClosed(topic) ? (topic.was ?? "open") : topic.state;
  if (state === "waiting-you") return "you";
  if (topic.new) return "new";
  if (state === "working" || state === "waiting") return "working";
  if (now.getTime() - Date.parse(topic.mentionedAt) >= QUIET_AFTER_MS && now.getTime() - Date.parse(topic.updatedAt) >= QUIET_AFTER_MS) {
    return "quiet";
  }
  return "open";
}

export type TopicView = {
  readonly groups: ReadonlyArray<{ readonly group: TopicGroup; readonly topics: ReadonlyArray<Topic> }>;
  /** In play (not closed). */
  readonly open: number;
  readonly counts: Readonly<Record<TopicGroup, number>>;
  /** The Done fold, newest first. */
  readonly fold: ReadonlyArray<Topic>;
  readonly updatedAt: string | null;
};

export function topicView(store: Topics, now = new Date()): TopicView {
  const counts: Record<TopicGroup, number> = { you: 0, new: 0, working: 0, quiet: 0, open: 0 };
  const byGroup = new Map<TopicGroup, Topic[]>(GROUP_ORDER.map((group) => [group, []]));
  let open = 0;
  let updatedAt: string | null = null;
  for (const topic of store.topics) {
    if (updatedAt === null || topic.updatedAt > updatedAt) updatedAt = topic.updatedAt;
    if (!listed(topic)) continue;
    const group = groupOf(topic, now);
    byGroup.get(group)!.push(topic);
    if (!isClosed(topic)) {
      open += 1;
      counts[group] += 1;
    }
  }
  const newest = (a: Topic, b: Topic) => Number(isClosed(a)) - Number(isClosed(b)) || b.updatedAt.localeCompare(a.updatedAt);
  return {
    groups: GROUP_ORDER.map((group) => ({ group, topics: byGroup.get(group)!.sort(newest) })).filter(
      (entry) => entry.topics.length > 0,
    ),
    open,
    counts,
    fold: store.topics
      .filter((topic) => !listed(topic))
      .sort((a, b) => (b.closedAt ?? b.archivedAt!).localeCompare(a.closedAt ?? a.archivedAt!)),
    updatedAt,
  };
}

const TAG_TOPICS = 10;
const TAG_CHARS = 120;
const STATE_WORD: Readonly<Record<TopicGroup, string>> = {
  you: "waiting you",
  new: "new",
  working: "working",
  quiet: "quiet",
  open: "open",
};

/**
 * The brain's line before the canvas tag (brief.ts): in full on a call's first message,
 * `[topics: 5 open · 3 voice-pick "Pick a voice" waiting you: pick one · 1 stt "STT" working (a worker) · …]`,
 * then short, `[topics: 5 open · 3 voice-pick you · 1 stt working]`. Empty when there are none.
 */
export function topicsLine(store: Topics, full: boolean, now = new Date()): string {
  const view = topicView(store, now);
  const shown = view.groups.flatMap(({ group, topics }) =>
    topics.filter((topic) => !isClosed(topic)).map((topic) => ({ group, topic })),
  );
  if (shown.length === 0) return "";
  const clean = (text: string) => text.replace(/[[\]]/g, "");
  const items = shown.slice(0, TAG_TOPICS).map(({ group, topic }) => {
    if (!full) return `${topic.n} ${topic.id} ${group === "you" ? "you" : group}`;
    const waiting = topic.waitingOn ? ` (${topic.waitingOn})` : "";
    const quiet = group === "quiet" ? ` ${Math.floor((now.getTime() - Date.parse(topic.mentionedAt)) / 86_400_000)}d` : "";
    const said = topic.summary ? `: ${topic.summary}` : "";
    return clip(clean(`${topic.n} ${topic.id} "${topic.title}" ${STATE_WORD[group]}${quiet}${waiting}${said}`), TAG_CHARS);
  });
  const more = shown.length > TAG_TOPICS ? ` · ${shown.length - TAG_TOPICS} more` : "";
  return `[topics: ${view.open} open · ${items.join(" · ")}${more}]\n`;
}

const NUMBER_WORDS = "one|two|three|four|five|six|seven|eight|nine|ten";
const HANDLE = `#?(?:\\d{1,3}|${NUMBER_WORDS})`;
/** Phrases that point at a topic or at the list as a whole: "what about 3", "3 is done", "drop 4", "what did we forget". */
const TOPIC_WORDS = [
  /\btopics?\b/i,
  /\b(?:forgot|forget|forgotten)\b/i,
  /\bwhat(?:'s| is| are)? (?:we|you|still) (?:working|open|waiting)\b/i,
  new RegExp(`\\b(?:about|number|no\\.?|item|drop|close|skip|status of)\\s+${HANDLE}\\b`, "i"),
  new RegExp(`\\b${HANDLE}\\s+(?:is |are |was )?(?:done|finished|dropped|closed|solved)\\b`, "i"),
  new RegExp(`^\\s*${HANDLE}\\s*[.!?]?\\s*$`, "i"),
];

/**
 * Whether the user's words point at the topics list: a number handle ("what about 3", "3 is done",
 * "drop 4"), the word topic, "what did we forget", or an open topic's slug or title. Then the brain
 * gets the numbered line again (store.ts); otherwise it keeps the one it already has.
 */
export function wordsNameTopics(words: string, store: Topics): boolean {
  if (words.trim() === "") return false;
  if (TOPIC_WORDS.some((pattern) => pattern.test(words))) return true;
  const lower = words.toLowerCase();
  return store.topics.some(
    (topic) =>
      !isClosed(topic) &&
      ((topic.id.length >= 3 && lower.includes(topic.id.toLowerCase())) ||
        (topic.title.trim().length >= 4 && lower.includes(topic.title.trim().toLowerCase()))),
  );
}

/**
 * What goes before the canvas tag this message (store.ts keeps `lastSent`): the numbered line when
 * the list changed since the last one sent or the words name a topic, else nothing, so the brain
 * isn't told the same list every turn. `sent` is what to remember as last sent.
 */
export function topicsLineToSend(
  store: Topics,
  lastSent: string | null,
  words: string,
  now = new Date(),
): { line: string; sent: string | null } {
  const line = topicsLine(store, true, now);
  if (line === "") return { line: "", sent: lastSent };
  if (line === lastSent && !wordsNameTopics(words, store)) return { line: "", sent: lastSent };
  return { line, sent: line };
}

// ---------------------------------------------------------------------------------------------
// Wire

const strings = (value: unknown) =>
  Array.isArray(value) && value.every((id) => typeof id === "string") ? (value as string[]) : null;

/** A change sent over the network, or null when it isn't one. */
export function parseTopicChange(value: unknown): TopicChange | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.tags === "string") return { tags: raw.tags };
  if (typeof raw.done === "string") return { done: raw.done };
  if (typeof raw.drop === "string") return { drop: raw.drop };
  if (raw.call === "start" || raw.call === "end") return { call: raw.call };
  const heard = strings(raw.heard);
  if (heard) return { heard };
  const remove = strings(raw.remove);
  return remove ? { remove } : null;
}

/** A store read from a file or the network, or a fresh one. */
export function parseTopics(value: unknown, now = new Date()): Topics {
  if (typeof value !== "object" || value === null) return emptyTopics(now);
  const raw = value as { topics?: unknown; applied?: unknown; since?: unknown };
  const topics = Array.isArray(raw.topics)
    ? raw.topics.filter(
        (topic): topic is Topic =>
          typeof topic === "object" &&
          topic !== null &&
          typeof (topic as Topic).id === "string" &&
          typeof (topic as Topic).n === "number" &&
          typeof (topic as Topic).title === "string" &&
          (TOPIC_STATES as ReadonlyArray<string>).includes((topic as Topic).state),
      )
    : [];
  return {
    topics,
    applied: strings(raw.applied) ?? [],
    since: typeof raw.since === "string" ? raw.since : now.toISOString(),
  };
}
