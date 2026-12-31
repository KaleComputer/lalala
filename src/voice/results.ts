/**
 * Which results from outside (`[new topic]` parts the brain wrote during a call) have NOT reached the
 * user: the one place that knows (Tim, 31 Dec: "then you say you told me, you did not tell me").
 * A result leaves when every sentence of it played to the end (player.ts's HEARD_SAID_EVENT) or the user
 * read it in the chat; never because it was written, held, cut off, or because the call ended. The
 * chat marks what is here (v3/Chat.tsx), and the messages' tags name it to the brain (brief.ts).
 * Kept in localStorage, so a reload or a hang-up loses nothing.
 */
import { HEARD_SAID_EVENT, type Said } from "./heardEvent";
import { opening } from "./topicHold";

export type Result = {
  /** The `[new topic]` part: reply id and number (voiceEngine's `part`). */
  readonly id: string;
  /** The chat row that shows it. */
  readonly reply: string;
  readonly text: string;
  readonly at: number;
  /** Its sentences that haven't played. */
  readonly left: ReadonlyArray<string>;
  /** Some of it played. */
  readonly started: boolean;
  /** The brain finished writing it. */
  readonly whole: boolean;
  /** The brain was told it won't play by itself any more. */
  readonly told: boolean;
};

type Tail = { readonly line: string; readonly at: number };
export type Results = {
  readonly results: ReadonlyArray<Result>;
  /** What a call that ended left unheard of the brain's answers. */
  readonly tails: ReadonlyArray<Tail>;
};

export const NO_RESULTS: Results = { results: [], tails: [] };
const MAX_KEPT = 60;
const TAIL_KEPT_MS = 60 * 60_000;

/** A sentence of a result, as it will be said, or kept from playing: unheard until it has played. */
export function withSentence(
  state: Results,
  sentence: { readonly id: string; readonly reply: string; readonly text: string; readonly at: number },
): Results {
  const known = state.results.find(({ id }) => id === sentence.id);
  const next: Result = known
    ? {
        ...known,
        reply: sentence.reply,
        text: `${known.text} ${sentence.text}`,
        left: [...known.left, sentence.text],
        whole: false,
      }
    : { ...sentence, left: [sentence.text], started: false, whole: false, told: false };
  const results = known
    ? state.results.map((result) => (result === known ? next : result))
    : [...state.results, next].slice(-MAX_KEPT);
  return { ...state, results };
}

const settled = (results: ReadonlyArray<Result>) =>
  results.filter(({ whole, left }) => !whole || left.length > 0);

/** The reply is written to its end. */
export function withWhole(state: Results, reply: string): Results {
  if (!state.results.some((result) => result.reply === reply && !result.whole)) return state;
  return {
    ...state,
    results: settled(state.results.map((r) => (r.reply === reply ? { ...r, whole: true } : r))),
  };
}

/** These sentences played to the end: each counts once, for the result it is from. */
export function withHeard(state: Results, said: ReadonlyArray<Said>): Results {
  let results = state.results;
  for (const { text, part } of said) {
    const at = results.findIndex(({ id, left }) => id === part && left.includes(text));
    if (at < 0) continue;
    results = results.map((result, index) => {
      if (index !== at) return result;
      const first = result.left.indexOf(text);
      return { ...result, started: true, left: result.left.filter((_, i) => i !== first) };
    });
  }
  return results === state.results ? state : { ...state, results: settled(results) };
}

// How a line says what it is; tagLine puts the quotes around the rest.
const RESULT = "result: ";
const RESULT_PART = "result, only its start was heard: ";
const line = (result: Result) => `${result.started ? RESULT_PART : RESULT}${opening(result.text)}`;

/** A line for a tag: `result "Sarah: …"`, or an answer's rest in quotes. Its own brackets go: they'd end the tag. */
export function tagLine(text: string): string {
  const kind = [RESULT, RESULT_PART].find((prefix) => text.startsWith(prefix)) ?? "";
  return `${kind.replace(/: $/, " ")}"${text.slice(kind.length).replace(/[[\]]/g, "")}"`;
}

const HELD_LISTED = 6;
/**
 * The results that wait in the app, for the message's tags (`lines` as results.ts writes them), "" when
 * none do: `[held: 1 result the user has NOT heard yet, the app plays it at the next pause: result "Sarah: …"]`.
 */
export function heldTag(lines: ReadonlyArray<string>): string {
  if (lines.length === 0) return "";
  const what = lines.length === 1 ? "1 result" : `${lines.length} results`;
  const more = lines.length > HELD_LISTED ? ` · and ${lines.length - HELD_LISTED} more` : "";
  const list = lines.slice(0, HELD_LISTED).map(tagLine).join(" · ");
  return `[held: ${what} the user has NOT heard yet, the app plays ${lines.length === 1 ? "it" : "them"} at the next pause: ${list}${more}]\n`;
}

/** The results that wait in the call, in the order they play: for `[held: …]`. */
export function heldLines(state: Results, waiting: ReadonlyArray<string>): string[] {
  return waiting.flatMap((id) => state.results.filter((result) => result.id === id).map(line));
}

/**
 * What no longer plays by itself and the brain hasn't been told of, for `[unheard: …]`, and the state
 * with it told. `coming`: parts that wait or play in the call; null without a call.
 */
export function takeUnheard(
  state: Results,
  coming: ReadonlyArray<string> | null,
  now: number,
): { readonly lines: string[]; readonly state: Results } {
  // Written so far and all of it played: still being written, not lost.
  const lost = state.results.filter(
    (result) =>
      !result.told && (coming === null || (!coming.includes(result.id) && result.left.length > 0)),
  );
  const lines = [
    ...state.tails.filter(({ at }) => now - at < TAIL_KEPT_MS).map((tail) => tail.line),
    ...lost.map(line),
  ];
  if (lost.length === 0 && state.tails.length === 0) return { lines, state };
  return {
    lines,
    state: { tails: [], results: state.results.map((r) => (lost.includes(r) ? { ...r, told: true } : r)) },
  };
}

// The page's own copy.
const KEY = "lalala:results";
/** The user read results in the chat (`detail`: their ids): the call doesn't say them any more. */
export const RESULT_READ_EVENT = "lalala:result-read";
const listeners = new Set<() => void>();
let state: Results = load();
let live = false;

function load(): Results {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Results> | null;
    return {
      results: Array.isArray(kept?.results) ? kept.results : [],
      tails: Array.isArray(kept?.tails) ? kept.tails : [],
    };
  } catch {
    return NO_RESULTS;
  }
}

function set(next: Results): void {
  if (next === state) return;
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Kept in this page only.
  }
  for (const listener of listeners) listener();
}

export const subscribeResults = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
/** "new": nothing of it was heard; "cut": they cut it off, it doesn't play again by itself; null: heard or read. */
export const unreadKind = (reply: string): "new" | "cut" | null => {
  const left = state.results.filter((result) => result.reply === reply);
  return left.length === 0 ? null : left.some(({ started }) => started) ? "cut" : "new";
};
export const resultsLive = () => live;

export const noteResult = (id: string, reply: string, text: string, at: number) =>
  set(withSentence(state, { id, reply, text, at }));
export const resultWritten = (reply: string) => set(withWhole(state, reply));
export const waitingLines = (waiting: ReadonlyArray<string>) => heldLines(state, waiting);

/** Lines for `[unheard: …]` on the message going out now. */
export function unheardResults(coming: ReadonlyArray<string> | null): string[] {
  const taken = takeUnheard(state, coming, Date.now());
  set(taken.state);
  return taken.lines;
}

/** The call ended with these lines of the brain's answers unheard: the next message carries them. */
export function keepTails(lines: ReadonlyArray<string>): void {
  if (lines.length > 0) set({ ...state, tails: [...state.tails, ...lines.map((text) => ({ line: text, at: Date.now() }))] });
}

/** The user read this reply in the chat. */
export function readResult(reply: string): void {
  const ids = state.results.filter((result) => result.reply === reply).map(({ id }) => id);
  if (ids.length === 0) return;
  set({ ...state, results: state.results.filter((result) => result.reply !== reply) });
  document.dispatchEvent(new CustomEvent(RESULT_READ_EVENT, { detail: ids }));
}

/** A call runs: until it ends, only a tap marks a result as read (nobody looks at the chat all the time). */
export function resultsCall(on: boolean): void {
  live = on;
  for (const listener of listeners) listener();
}

if (typeof document !== "undefined") {
  document.addEventListener(HEARD_SAID_EVENT, (event) =>
    set(withHeard(state, (event as CustomEvent<Said[]>).detail)),
  );
  // Another tab of this browser changed it.
  window.addEventListener("storage", (event) => {
    if (event.key !== KEY) return;
    state = load();
    for (const listener of listeners) listener();
  });
}
