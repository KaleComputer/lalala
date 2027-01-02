// The words and tags that move the chat (and the call) between the brain and another thread
// (subThread.ts). Pure, so scripts/open-thread checks them in Node.

import { OPEN_THREAD_TAG } from "./threadDirective.mjs";
export { OPEN_THREAD_TAG };

/** The thread ids a reply's open-thread tags name, in order (empty ids dropped). */
export function takeOpenThreads(text: string): string[] {
  if (!text.includes("[")) return [];
  const ids: string[] = [];
  for (const match of text.matchAll(OPEN_THREAD_TAG)) {
    const id = (match[1] ?? "").replace(/[`"'<>]/g, "").trim();
    if (id !== "" && !/\s/.test(id)) ids.push(id);
  }
  return ids;
}

// "back to brain", "go back to the brain", "okay, back to lalala please", "leave this thread":
// the whole utterance, so a sentence that only mentions the brain still goes to the thread.
const BACK_TO_BRAIN =
  /^(?:(?:ok(?:ay)?|hey|so|alright|right|please|now|and)[\s,]+)*(?:(?:(?:go|take me|bring me|get me|switch|jump|head)\s+)?back\s+to\s+(?:the\s+|my\s+)?(?:brain|main(?:\s+(?:chat|thread))?|lalala|voice\s+brain)|(?:leave|close|exit|quit)\s+(?:this|the)\s+(?:thread|chat|sub[\s-]?chat))(?:[\s,]+please)?(?:[\s,]+now)?$/i;

/** Their words (spoken or typed) ask to leave the open thread for the brain. */
export function isBackToBrain(text: string): boolean {
  const words = text
    .replace(/[.!?…]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return words !== "" && BACK_TO_BRAIN.test(words);
}

type Row = {
  readonly visibility: string;
  readonly item: {
    readonly id: string;
    readonly type: string;
    readonly text?: string;
    readonly runId?: string | null;
    readonly cut?: boolean;
    readonly parentItemId?: string | null;
    readonly updatedAt?: string | null;
  };
};

/** A reply last changed longer ago than this is history, even the first time this page sees it. */
const HISTORY_MS = 120_000;

/** Recovery can replay one command on a different item in the same run. */
export type OpenSeen = { thread: string | null; targets: Set<string> };

export const newOpenSeen = (): OpenSeen => ({ thread: null, targets: new Set() });

/**
 * The thread a new open-thread tag names (the newest), or null. The first rows of a brain thread only
 * seed what is already there, and a reply older than two minutes is history: a reload or reconnect
 * never opens a thread by itself.
 */
export function nextOpenThread(
  seen: OpenSeen,
  state: { readonly shell: { readonly id: string } | null; readonly rows: ReadonlyArray<Row>; readonly liveRowId?: string | null },
  now = Date.now(),
): string | null {
  const brain = state.shell?.id ?? null;
  if (brain === null) return null;
  const seeding = seen.thread !== brain;
  if (seeding) {
    seen.thread = brain;
    seen.targets.clear();
  }
  let next: string | null = null;
  for (const { item, visibility } of state.rows) {
    if (item.type !== "assistant_message" || visibility !== "local") continue;
    if ((item.parentItemId ?? null) !== null) continue;
    if (item.cut) continue;
    for (const id of takeOpenThreads(item.text ?? "")) {
      const key = JSON.stringify([item.runId ?? item.id, id]);
      if (seen.targets.has(key)) continue;
      seen.targets.add(key);
      if (seeding || (state.liveRowId !== undefined && state.liveRowId !== item.id)) continue;
      const at = item.updatedAt ? Date.parse(item.updatedAt) : Number.NaN;
      if (Number.isFinite(at) && now - at > HISTORY_MS) continue;
      next = id;
    }
  }
  return next;
}
