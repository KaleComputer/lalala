/**
 * The page's side of the topics (topics/model.ts): what the harness keeps (the app's server, or
 * lalala.talk's tab), changes sent back to it, the brain's line about it, and heard marks from
 * playback: a topic's update is heard once a reply carrying its tag played to the end in a call.
 * All of it only while a Topics card is on some canvas: nobody else's brain carries it.
 */
import { useSyncExternalStore } from "react";

import { bridgeState, subscribeBridge } from "../../t3/bridge";
import { HEARD_EVENT } from "../heardEvent";
import { topicsCardOn } from "./cardOn";
import {
  type TopicChange,
  type Topics,
  emptyTopics,
  parseTopicTags,
  parseTopics,
  topicsLineToSend,
} from "./model";

const ROUTE = "/__lalala/t3/topics";
const POLL_MS = 4_000;

export { topicsCardOn };

const harness = () => globalThis.__lalalaAdapters?.harness;
/** lalala.talk keeps them in the tab's harness; the app's server keeps its own (the brain reads it there). */
const inTab = () => typeof harness()?.topics === "function";

let current: Topics = emptyTopics(new Date(0));
const listeners = new Set<() => void>();
const set = (next: Topics) => {
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  for (const listener of listeners) listener();
};

let fetching: Promise<void> | null = null;
/** The server's copy, now. */
export function refreshTopics(): Promise<void> {
  if (inTab()) {
    set(bridgeState().topics ?? current);
    return Promise.resolve();
  }
  fetching ??= fetch(ROUTE, { cache: "no-store" })
    .then((response) => (response.ok ? response.json() : null))
    .then((body) => {
      if (body) set(parseTopics(body));
    })
    .catch(() => undefined)
    .finally(() => {
      fetching = null;
    });
  return fetching;
}

let poll: ReturnType<typeof setInterval> | undefined;
let unbridge: (() => void) | undefined;
function follow() {
  if (inTab()) {
    unbridge ??= subscribeBridge(() => set(bridgeState().topics ?? current));
    set(bridgeState().topics ?? current);
    return;
  }
  void refreshTopics();
  poll ??= setInterval(() => {
    if (document.visibilityState === "visible") void refreshTopics();
  }, POLL_MS);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  follow();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearInterval(poll);
    poll = undefined;
    unbridge?.();
    unbridge = undefined;
  };
};

export const useTopics = () => useSyncExternalStore(subscribe, () => current);

/** A change for the harness (a card's button, playback, a call starting or ending). */
export function changeTopics(change: TopicChange): Promise<void> {
  const tab = harness();
  if (tab?.topics) return tab.topics(change).catch(() => undefined);
  return fetch(ROUTE, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(change),
  })
    .then((response) => (response.ok ? response.json() : null))
    .then((body) => {
      if (body) set(parseTopics(body));
    })
    .catch(() => undefined);
}

// The brain keeps the list from the last message that carried it, so the line goes out only when the
// list changed since then or the user's words name a topic ("what about 3"). A call's start forgets
// what was sent, so the first message of a call carries it once.
let lastSent: string | null = null;

/** A call started or ended: what closed goes to the Done fold (a missed end is swept at the next start). */
export function topicsCall(what: "start" | "end") {
  pending.clear();
  if (what === "start") lastSent = null;
  if (!topicsCardOn()) return;
  void changeTopics({ call: what });
}

/**
 * The line before the canvas tag (brief.ts), "" without a Topics card or topics, and "" when the
 * brain already has this list and the user's `words` don't name a topic.
 */
export function topicsTag(words = ""): string {
  if (!topicsCardOn()) return "";
  // The newest copy for the next message; this one goes with what is here now.
  void refreshTopics();
  const { line, sent } = topicsLineToSend(current, lastSent, words);
  lastSent = sent;
  return line;
}

type Pending = { left: string[]; ids: string[] | null };
// Per reply in this call that carries topic tags: the sentences still to play, and its topics.
const pending = new Map<string, Pending>();

/** A sentence of reply `replyId` went to the player (`spoken`, as it will be said). */
export function trackTopicSpoken(replyId: string, spoken: string) {
  if (spoken === "") return;
  const entry = pending.get(replyId) ?? { left: [], ids: null };
  entry.left.push(spoken);
  pending.set(replyId, entry);
}

/** Reply `replyId` arrived whole: once its sentences played, its topics' updates are heard. */
export function topicReplyFinished(replyId: string, text: string) {
  const entry = pending.get(replyId);
  if (!entry) return;
  entry.ids = parseTopicTags(text).map((tag) => tag.id);
  settle(replyId, entry);
}

function settle(replyId: string, entry: Pending) {
  if (entry.ids === null || entry.left.length > 0) return;
  pending.delete(replyId);
  if (entry.ids.length > 0) void changeTopics({ heard: entry.ids });
}

if (typeof document !== "undefined") {
  document.addEventListener(HEARD_EVENT, (event) => {
    for (const text of (event as CustomEvent<string[]>).detail) {
      for (const entry of pending.values()) {
        const at = entry.left.indexOf(text);
        if (at < 0) continue;
        entry.left.splice(at, 1);
        break;
      }
    }
    for (const [replyId, entry] of pending) settle(replyId, entry);
  });
}
