/**
 * Labs "One thing at a time" (Tim, 1 Dec: "I always want everything one by one", after a reply read
 * out four yes/no questions at once and worker results broke into a walk-through). Rules in the
 * brain's prompt fade over days of compactions and model switches; these hold in the app, whatever
 * the brain writes. Pure, so scripts/one-thing tests them; VoiceHost and speech.ts use them.
 */

const COUNT_WORDS =
  "two|three|four|five|six|seven|eight|nine|ten|several|a few|a couple of|a couple|\\d+";
const LIST_NOUNS =
  "things|items|questions|points|decisions|topics|issues|updates|results|changes|options|steps|problems|tasks|ideas|fixes|bugs|reports|calls";
// "I have four yes/no questions", "two quick things", "three open decisions".
const COUNT = new RegExp(`\\b(?:${COUNT_WORDS})\\s+(?:[\\w/'-]+\\s+){0,3}?(?:${LIST_NOUNS})\\b`, "i");
const LEAD = "(?:(?:and|so|okay|ok)\\s*,?\\s+)?(?:(?:item|question|point|step|number|decision|topic|issue|thing|option)\\s+)?";
const FIRST = new RegExp(`^${LEAD}(?:first(?:ly)?|one|1st|1)\\b\\s*[,:.)\\-–—]`, "i");
const LATER = new RegExp(
  `^${LEAD}(?:second(?:ly)?|third(?:ly)?|fourth(?:ly)?|fifth|sixth|seventh|eighth|ninth|tenth|two|three|four|five|six|seven|eight|nine|ten|2nd|3rd|[4-9]th|[2-9]|10|next|also|finally|lastly|last(?: one)?)\\b\\s*[,:.)\\-–—]`,
  "i",
);

export type ItemState = {
  /** The reply announced several items or opened the first one. */
  readonly listed: boolean;
  /** Questions already spoken since then. */
  readonly asked: number;
  /** The reply is past its first item: nothing more of it plays. */
  readonly cut: boolean;
};

export const NO_ITEMS: ItemState = { listed: false, asked: 0, cut: false };

const plain = (sentence: string) =>
  sentence
    .replace(/[\u2063\u2064]/g, "")
    .replace(/[*_`]+/g, "")
    .replace(/^[\s#>\-–—•]+/, "")
    .trim();

/**
 * Whether this sentence of a reply (or of one `[new topic]` part) plays: a reply that lists several
 * things plays only up to its first; its second item and everything after stay unsaid (`speak`
 * false) and go back to the brain as `[unheard: …]` with the user's next words.
 */
export function oneItem(state: ItemState, sentence: string): { state: ItemState; speak: boolean } {
  if (state.cut) return { state, speak: false };
  const text = plain(sentence);
  if (text === "") return { state, speak: true };
  if (state.listed && (LATER.test(text) || (state.asked > 0 && /\?["')\]]*$/.test(text)))) {
    return { state: { ...state, cut: true }, speak: false };
  }
  const listed = state.listed || COUNT.test(text) || FIRST.test(text);
  const asked = listed && /\?["')\]]*$/.test(text) ? state.asked + 1 : state.asked;
  return { state: { listed, asked, cut: false }, speak: true };
}

// The user asking for what waits, and for nothing else: then the app plays one at once. Inside more words, or
// said of something else ("ask Tom what's new", "what's new in the harness?"), the brain decides (`[play]`).
const ASKING =
  "(?:(?:(?:any|the|my|next|more|other|all|an)\\s+)*updates?|(?:any\\s+|the\\s+)?(?:news|results?)|anything\\s+new|(?:what(?:'s|\\s+is|\\s+are)?|whats)\\s+(?:new|waiting|pending|in\\s+the\\s+queue|(?:the|my)\\s+updates?)|what\\s+(?:updates?|news)\\s+(?:do\\s+you\\s+have|are\\s+there|is\\s+there)|what\\s+came\\s+in|next\\s+result|other\\s+results|what\\s+else\\s+(?:is\\s+there|came\\s+in|is\\s+waiting))";
const LEAD_IN =
  "(?:(?:and|so|ok|okay|yes|yeah|yep|hey|now|please|lalala|cool|good|great|perfect|alright|can\\s+you|could\\s+you|can\\s+i|i\\s+want\\s+to|i'd\\s+like\\s+to|let's|let\\s+me|do\\s+you\\s+have|have\\s+you\\s+got|are\\s+there|is\\s+there|there|give|tell|play|read|show|hear|me)\\b[,.!]?\\s+)*";
const POLITE = "(?:,?\\s+(?:please|now|then|for\\s+me))*";
const ONLY_ASKS = new RegExp(`^${LEAD_IN}${ASKING}${POLITE}[.?!]*$`, "i");
export const asksForUpdates = (text: string) => ONLY_ASKS.test(text.trim().replace(/’/g, "'"));

type RunRow = {
  readonly item: {
    readonly type: string;
    readonly runId?: string | null;
    readonly trigger?: unknown;
  };
};

/**
 * The runs something from outside woke (a delegated result, another thread's message, a scheduled
 * task) with none of the user's own words in them: every reply in one brings in something from
 * outside, so it waits like a `[new topic]` even when the brain left the marker off.
 */
export function outsideRuns(rows: Iterable<RunRow>): Set<string> {
  const woken = new Set<string>();
  const theirs = new Set<string>();
  for (const { item } of rows) {
    if (!item.runId) continue;
    if (item.trigger) woken.add(item.runId);
    else if (item.type === "user_message") theirs.add(item.runId);
  }
  for (const run of theirs) woken.delete(run);
  return woken;
}

type ReplyRow<T> = {
  readonly item: T & {
    readonly id: string;
    readonly type: string;
    readonly text: string;
    readonly streaming: boolean;
    readonly parentItemId: string | null;
    readonly startedAt: string | null;
    readonly updatedAt: string;
    readonly runId?: string | null;
    readonly trigger?: unknown;
    readonly cut?: boolean;
  };
};
const MARKED = /^\s*(?:\[[^\]]*\]\s*)*?\[new topic\]/i;

/**
 * Replies in runs something from outside woke that still are the answer to the user's words: nothing answered
 * them before, and the brain didn't mark the reply as a result. They are said like any answer (1 Jan: with
 * results silent in a call, such an answer never came). With each, the answer it finishes, if that was cut off.
 */
export function lateAnswers<T>(rows: Iterable<ReplyRow<T>>, outside: ReadonlySet<string>): Map<string, ReplyRow<T>["item"] | null> {
  const found = new Map<string, ReplyRow<T>["item"] | null>();
  const start = (item: ReplyRow<T>["item"]) => Date.parse(item.startedAt ?? item.updatedAt);
  const items = [...rows].map(({ item }) => item).sort((a, b) => start(a) - start(b));
  let open = false;
  let half: ReplyRow<T>["item"] | null = null;
  for (const item of items) {
    if (item.type === "user_message" && !item.trigger) [open, half] = [true, null];
    if (item.type !== "assistant_message" || item.parentItemId !== null || !open || MARKED.test(item.text)) continue;
    const woken = item.runId != null && outside.has(item.runId);
    const silent = !/[\p{L}\p{N}]/u.test(item.text.replace(/\[[^\]]*\]/g, ""));
    if (woken && !silent) found.set(item.id, half);
    if (item.cut === true) half = item;
    // Silence to something from outside leaves his words unanswered; to his own words it is the answer.
    else if (!item.streaming && !(woken && silent)) open = false;
  }
  return found;
}
