// The words and tags that move the chat (and the call) between the brain and another thread
// (subThread.ts). Pure, so scripts/open-thread checks them in Node.

/** The brain's `[open thread: <thread id>]`: the chat and the call go to that thread. Never shown or spoken. */
export const OPEN_THREAD_TAG = /\[open thread:\s*([^\]]*?)\s*\]/gi;

/** The thread ids a reply's open-thread tags name, in order (empty ids dropped). */
export function takeOpenThreads(text: string): string[] {
  if (!text.includes("[")) return [];
  const ids: string[] = [];
  for (const match of text.matchAll(OPEN_THREAD_TAG)) {
    const id = (match[1] ?? "").replace(/[`"'<>]/g, "").trim();
    if (id !== "") ids.push(id);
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
    readonly parentItemId?: string | null;
    readonly updatedAt?: string | null;
  };
};

/** A reply last changed longer ago than this is history, even the first time this page sees it. */
const HISTORY_MS = 120_000;

/** Per brain reply, how many open-thread tags were already acted on, for one brain thread. */
export type OpenSeen = { thread: string | null; counts: Map<string, number> | null };

export const newOpenSeen = (): OpenSeen => ({ thread: null, counts: null });

/**
 * The thread a new open-thread tag names (the newest), or null. The first rows of a brain thread only
 * seed what is already there, and a reply older than two minutes is history: a reload or reconnect
 * never opens a thread by itself.
 */
export function nextOpenThread(
  seen: OpenSeen,
  state: { readonly shell: { readonly id: string } | null; readonly rows: ReadonlyArray<Row> },
  now = Date.now(),
): string | null {
  const brain = state.shell?.id ?? null;
  if (brain === null) return null;
  if (seen.thread !== brain) {
    seen.thread = brain;
    seen.counts = null;
  }
  if (state.rows.length === 0) return null;
  const seeding = seen.counts === null;
  const counts = (seen.counts ??= new Map());
  let next: string | null = null;
  for (const { item, visibility } of state.rows) {
    if (item.type !== "assistant_message" || visibility !== "local") continue;
    if ((item.parentItemId ?? null) !== null) continue;
    const ids = takeOpenThreads(item.text ?? "");
    if (ids.length <= (counts.get(item.id) ?? 0)) continue;
    counts.set(item.id, ids.length);
    if (seeding) continue;
    const at = item.updatedAt ? Date.parse(item.updatedAt) : Number.NaN;
    if (Number.isFinite(at) && now - at > HISTORY_MS) continue;
    next = ids.at(-1)!;
  }
  return next;
}
