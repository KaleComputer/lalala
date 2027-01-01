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

// The user asking for what waits. To the end of the clause: "what's new in the harness?" asks the brain.
const ASKING =
  "(?:(?:(?:any|the|my|next|more|other|all)\\s+)*updates?|any\\s+(?:news|results?)|(?:what(?:'s|\\s+is|\\s+are)?|whats)\\s+(?:new|waiting|pending|in\\s+the\\s+queue)|what\\s+came\\s+in|(?:give|tell|play|read|show)\\s+(?:me\\s+)?(?:(?:the|my|next|any)\\s+)*(?:updates?|results?|news)|next\\s+result|other\\s+results|what\\s+else\\s+(?:is\\s+there|came\\s+in|is\\s+waiting))";
const POLITE = "(?:,?\\s+(?:please|now|then))*";
const LEAD_IN = "(?:(?:and|so|ok|okay|yes|yeah|yep|hey|now|please|lalala|cool|good|great|perfect|alright|can\\s+you|could\\s+you|let's\\s+hear)\\b[,.!]?\\s+)*";
/** Nothing but the ask: the app plays one at once, without waiting for the brain. */
const ONLY_ASKS = new RegExp(`^${LEAD_IN}${ASKING}${POLITE}[.?!]*$`, "i");
// Inside more words "update" alone is mostly about something else ("update the card"): those need more.
const ASKS_TOO = new RegExp(
  `(?:^|[.?!,]\\s+)${LEAD_IN}${ASKING}${POLITE}(?=[.?!,]|$)`,
  "i",
);

export const onlyAsksForUpdates = (text: string) => ONLY_ASKS.test(text.trim());
export const asksForUpdates = (text: string) => ASKS_TOO.test(text.trim());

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
