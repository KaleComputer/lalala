/**
 * Which results from outside (`[new topic]` parts the brain wrote during a call) have NOT reached the
 * user: the one place that knows (Tim, 31 Dec: "then you say you told me, you did not tell me").
 * A result leaves when every sentence of it played to the end (player.ts's HEARD_SAID_EVENT), the user
 * read it in the chat, or it is outdated; never because it was written, held, cut off, or because the
 * call ended. The chat marks what is here (v3/Chat.tsx), and the messages' tags name it to the brain
 * (brief.ts). Kept in localStorage, so a reload or a hang-up loses nothing.
 *
 * Outdated takes a reason somebody gave (Tim, 14 and 31 Dec), never just that something newer was written:
 * - `[new topic] [result: harness-time] …`: a newer result with the same name replaces the waiting one;
 * - `[outdated: harness-time]` in any later reply: the brain says it is settled, answered or not wanted;
 * - `[result: harness-time until=11:30]`: that time has passed.
 */
import { labelOf, newsIn, unsettles } from "./heardNews";
import { shortId } from "./inbox/capture";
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
  /** He has begun to hear it: some of it played, if only half its first sentence. */
  readonly started: boolean;
  /** The brain finished writing it. */
  readonly whole: boolean;
  /** The brain was told it won't play by itself any more. */
  readonly told: boolean;
  /** What the brain calls it: a newer result of that name replaces it. */
  readonly key?: string;
  /** From then on it is outdated. */
  readonly until?: number;
};

type Tail = { readonly line: string; readonly at: number };
export type Results = {
  readonly results: ReadonlyArray<Result>;
  /** What a call that ended left unheard of the brain's answers. */
  readonly tails: ReadonlyArray<Tail>;
  /** When the newest result of each name was written, heard or not. */
  readonly names?: Readonly<Record<string, number>>;
  /** The `[outdated: …]` tags read so far (reply id and number). */
  readonly read?: ReadonlyArray<string>;
  /** Each part's name and words, also once it is heard or replaced. */
  readonly parts?: Readonly<Record<string, { readonly name: string; readonly key?: string; readonly text: string }>>;
  /** What he knows from the results of each name, by the part it came up in last: a later one doesn't say it again. */
  readonly heard?: Readonly<Record<string, ReadonlyArray<Known>>>;
  /** What he has heard of each part since the brain was last told (`text`: that much and no more). */
  readonly fresh?: ReadonlyArray<Fresh>;
  /** Lines for the brain about sentences that were left out, since he knew them. */
  readonly leftOut?: ReadonlyArray<string>;
};

type Known = { readonly part: string; readonly text: string; readonly at: number };
type Fresh = { readonly part: string; readonly all: boolean; readonly text: string };
// What he heard longer ago than this is said again.
const KNOWN_MS = 30 * 60_000;

const capped = <T>(record: Readonly<Record<string, T>>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).slice(-MAX_KEPT));
const withPart = (state: Results, id: string, text: string, key?: string): Results => {
  const known = state.parts?.[id];
  const part = {
    name: known?.name ?? key ?? shortId(id),
    ...((known?.key ?? key) === undefined ? {} : { key: known?.key ?? key }),
    text: `${known?.text ?? ""} ${text}`.trim().slice(0, 400),
  };
  return { ...state, parts: capped({ ...state.parts, [id]: part }) };
};
/** He has heard this much more of this part: the next message tells the brain. */
const withFresh = (state: Results, part: string, text: string): Results => {
  const before = state.fresh?.find((entry) => entry.part === part);
  const entry = { part, all: false, text: `${before?.text ?? ""} ${text}`.trim() };
  return { ...state, fresh: [...(state.fresh ?? []).filter((other) => other !== before), entry].slice(-MAX_KEPT) };
};
/**
 * A sentence reached him, if only its start, in whatever reply: what he knew may not hold any more, and is news
 * if it comes up again ("at 12:30", "it slipped to 2", "at 12:30").
 */
const withUnsettled = (state: Results, text: string): Results => {
  if (state.heard === undefined) return state;
  const heard = Object.entries(state.heard).map(([key, known]) => [key, known.filter((entry) => !unsettles(text, entry.text))] as const);
  return { ...state, heard: Object.fromEntries(heard) };
};
/** He knows this sentence of a named result. */
const withKnown = (state: Results, part: string, text: string, now: number): Results => {
  const key = state.parts?.[part]?.key;
  if (key === undefined) return state;
  return { ...state, heard: capped({ ...state.heard, [key]: [...(state.heard?.[key] ?? []), { part, text, at: now }].slice(-30) }) };
};

export const NO_RESULTS: Results = { results: [], tails: [] };
const MAX_KEPT = 60;
const TAIL_KEPT_MS = 60 * 60_000;
const LEFT_OVER_MS = 12 * 60 * 60_000;
// Two taps this close are one.
const TAP_MS = 800;

/** `[result: <name> until=HH:MM]`, `[outdated: <name>]` (or `[drop: <name>]`) and `[play: <name>]`: never shown, never said. */
export const ANY_RESULT_TAG = /\s*\[(?:(?:result|outdated|drop|play):[^\]]*|play)\]\s*/gi;
/** One still coming in at the end of a reply being written. */
export const OPEN_RESULT_TAG = /\s*\[(?:result|outdated|drop|play):[^\]]*$/i;
/** For the chat: they go as `[heard]` does (chatText.ts, which the server loads too, takes that one out). */
export const hideResultTags = (text: string): string =>
  text.replace(/\[(?:(?:result|outdated|drop|play):[^\]]*|play)\]/gi, "[heard]");
const RESULT_TAG = /\[result:\s*([^\]]*)\]/i;
const PLAY_TAG = /\[play(?::\s*([^\]]*))?\]/gi;
const OUTDATED_TAG = /\[(?:outdated|drop):\s*([^\]]*)\]/gi;
const UNTIL = /\buntil\s*=\s*"?(\d{1,2}):(\d{2})"?/i;
const DAY_MS = 24 * 60 * 60_000;
// A time further back than this when it was written means tomorrow's: when unsure, the result plays.
const PASSED_MAX_MS = 2 * 60 * 60_000;

export type ResultMark = { readonly key?: string; readonly until?: number };
const plain = (name: string) => name.toLowerCase().replace(/["'`“”‘’…]/g, "").replace(/\s+/g, " ").trim();
// As the tags write it: what ends or splits one there is a space here.
const keyOf = (name: string) => plain(name.replace(/[:,·[\]]/g, " ")).replace(/ /g, "-");

/**
 * What the brain says about each `[new topic]` part of a reply written at `at`, by the part's number
 * (from 1). `forced`: the reply came without the marker and counts as one (outsideRuns).
 */
export function resultMarks(text: string, forced: boolean, at: number): ReadonlyMap<number, ResultMark> {
  const marks = new Map<number, ResultMark>();
  text.split(/\[new topic\]/i).forEach((part, index) => {
    const body = RESULT_TAG.exec(part)?.[1];
    const number = forced ? index + 1 : index;
    if (body === undefined || number === 0) return;
    const key = keyOf(body.replace(UNTIL, " "));
    const clock = UNTIL.exec(body);
    let until: number | undefined;
    if (clock !== null) {
      const day = new Date(at);
      until = day.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
      if (at - until > PASSED_MAX_MS) until += DAY_MS;
    }
    marks.set(number, { ...(key === "" ? {} : { key }), ...(until === undefined ? {} : { until }) });
  });
  return marks;
}

/** The names in a reply's `[outdated: …]` tags. */
export const outdatedNames = (text: string): string[] =>
  [...text.matchAll(OUTDATED_TAG)].map((match) => match[1] ?? "").filter((name) => name.trim() !== "");

// Fewer letters of an opening could fit another result ("Mira: ").
const OPENING_MIN = 12;
/** The results `[outdated: …]` means by name: one, or a list of names without spaces (quoted, it is first words). */
function byName(results: ReadonlyArray<Result>, name: string): ReadonlyArray<Result> {
  const list = name.split(/[,·]/).map((part) => part.trim());
  const isList = !/["“”]/.test(name) && list.every((part) => /^[^\s:]+$/.test(part));
  const keys = [name, ...(isList ? list : [])].map(keyOf);
  return results.filter((result) => keys.includes(result.key ?? shortId(result.id)));
}
/** The one it means by its first words; words that fit more than one mean none. */
function byFirstWords(results: ReadonlyArray<Result>, name: string): ReadonlyArray<Result> {
  const said = plain(name);
  const fit = said.length < OPENING_MIN ? [] : results.filter(({ text, left }) => plain(text).startsWith(said) || plain(left.join(" ")).startsWith(said));
  return fit.length === 1 ? fit : [];
}

/** The state without the results that `gone` names, and their ids. */
export type Dropped = { readonly state: Results; readonly gone: ReadonlyArray<string> };
const without = (state: Results, gone: ReadonlyArray<string>): Dropped =>
  gone.length === 0
    ? { state, gone }
    : { state: { ...state, results: state.results.filter(({ id }) => !gone.includes(id)) }, gone };

/** A result begins: the older one of its name that he hasn't heard is outdated (or this, if it is the older). */
export function withOpened(
  state: Results,
  opened: { readonly id: string; readonly reply: string; readonly at: number } & ResultMark,
  /** Replies cut off that this one writes again: it goes on after them, so it replaces none of them. */
  rewrites: ReadonlyArray<string> = [],
): Dropped {
  if (state.results.some(({ id }) => id === opened.id)) return { state, gone: [] };
  const { key } = opened;
  if (key !== undefined && (state.names?.[key] ?? 0) > opened.at) return { state, gone: [opened.id] };
  const same =
    key === undefined
      ? []
      : state.results.filter(
          (old) => old.key === key && old.reply !== opened.reply && !rewrites.includes(old.reply),
        );
  const next = without(state, same.map(({ id }) => id));
  const result: Result = { ...opened, text: "", left: [], started: false, whole: false, told: false };
  const base = withPart(next.state, opened.id, "", key);
  const names =
    key === undefined
      ? state.names
      : Object.fromEntries([...Object.entries(state.names ?? {}).filter(([name]) => name !== key), [key, opened.at]].slice(-MAX_KEPT));
  return {
    ...next,
    state: {
      ...base,
      results: [...next.state.results, result].slice(-MAX_KEPT),
      ...(names === undefined ? {} : { names }),
    },
  };
}

/** The brain called these outdated in a reply written at `at`: only results from before it. */
export function withOutdated(
  state: Results,
  reply: { readonly id: string; readonly at: number; readonly names: ReadonlyArray<string> },
): Dropped {
  const older = state.results.filter((result) => result.reply !== reply.id && result.at <= reply.at);
  const gone = new Set<string>();
  const read = [...(state.read ?? [])];
  reply.names.forEach((name, index) => {
    const known = byName(older, name);
    // First words are looked at once: read again after one of two that fit has played, they would fit the other.
    const tag = `${reply.id}#${index}`;
    const found = known.length > 0 || read.includes(tag) ? known : byFirstWords(older, name);
    if (!read.includes(tag)) read.push(tag);
    for (const { id } of found) gone.add(id);
  });
  const next = without(state, [...gone]);
  if (read.length === (state.read?.length ?? 0)) return next;
  return { ...next, state: { ...next.state, read: read.slice(-MAX_KEPT) } };
}

/** Results whose time has passed: the brain is told, since it only gave the time. */
export function withExpired(state: Results, now: number): Dropped {
  const late = state.results.filter(({ until }) => until !== undefined && until <= now);
  const next = without(state, late.map(({ id }) => id));
  const tails = late
    .filter(({ text, told }) => text !== "" && !told)
    .map((result) => ({ line: line(result, ", its time passed"), at: now }));
  return tails.length === 0 ? next : { ...next, state: { ...next.state, tails: [...state.tails, ...tails] } };
}

/** A sentence of a result, as it will be said, or kept from playing: unheard until it has played. */
export function withSentence(
  state: Results,
  sentence: { readonly id: string; readonly reply: string; readonly text: string; readonly at: number } & ResultMark,
): Results {
  const known = state.results.find(({ id }) => id === sentence.id);
  const next: Result = known
    ? {
        ...known,
        reply: sentence.reply,
        text: `${known.text} ${sentence.text}`.trim(),
        left: [...known.left, sentence.text],
        whole: false,
      }
    : { ...sentence, left: [sentence.text], started: false, whole: false, told: false };
  const results = known
    ? state.results.map((result) => (result === known ? next : result))
    : [...state.results, next].slice(-MAX_KEPT);
  return { ...withPart(state, sentence.id, sentence.text, sentence.key), results };
}

const settled = (results: ReadonlyArray<Result>) =>
  results.filter(({ whole, left }) => !whole || left.length > 0);

/** The reply is written to its end. */
export function withWhole(state: Results, reply: string): Results {
  if (!state.results.some((result) => result.reply === reply && !result.whole)) return state;
  const results = state.results.map((r) => (r.reply === reply ? { ...r, whole: true } : r));
  return wholeHeard({ ...state, results }, settled(results));
}

/** These sentences played to the end: each counts once, for the result it is from. */
export function withHeard(before: Results, said: ReadonlyArray<Said>, now = Date.now()): Results {
  let state = before;
  for (const { text, part } of said) {
    state = withUnsettled(state, text);
    if (part !== undefined && state.parts?.[part] !== undefined)
      state = withFresh(withKnown(state, part, text, now), part, text);
  }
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
  if (results === state.results) return state;
  return wholeHeard({ ...state, results }, settled(results));
}
/** Results that are heard to their end leave, and count as heard whole. */
function wholeHeard(state: Results, results: ReadonlyArray<Result>): Results {
  const done = new Set(state.results.filter((result) => !results.includes(result)).map(({ id }) => id));
  return {
    ...state,
    results,
    ...(state.fresh === undefined
      ? {}
      : { fresh: state.fresh.map((entry) => (done.has(entry.part) ? { ...entry, all: true } : entry)) }),
  };
}

/**
 * What of a sentence about to be said is news to him (`text` "" when he has heard it), and the state with the
 * rest taken as heard. `lead`: the name ("Mira") of sentences left out before it, which it opens with then.
 */
export function withNews(
  state: Results,
  part: string,
  sentence: string,
  lead: string | null = null,
  now = Date.now(),
): { readonly text: string; readonly lead: string | null; readonly state: Results } {
  const key = state.parts?.[part]?.key;
  const others = (key === undefined ? [] : (state.heard?.[key] ?? [])).filter(
    (entry) => entry.part !== part && now - entry.at < KNOWN_MS,
  );
  const { news, known } = newsIn(sentence, others.map(({ text }) => text));
  const swap = (to: string | null): ReadonlyArray<Result> =>
    state.results.map((result) => {
      const at = result.id === part ? result.left.indexOf(sentence) : -1;
      return at < 0 ? result : { ...result, left: result.left.flatMap((text, i) => (i !== at ? [text] : to === null ? [] : [to])) };
    });
  if (news === "") {
    const results = swap(null);
    const next = withLeftOut(withKnown({ ...state, results }, part, sentence, now), part, sentence);
    return { text: "", lead: labelOf(sentence) ?? lead, state: { ...next, results: settled(results) } };
  }
  const text = lead !== null && labelOf(news) === null ? `${lead}: ${news}` : news;
  if (text === sentence) return { text, lead: null, state };
  const next = { ...state, results: swap(text) };
  return { text, lead: null, state: known === null ? next : withLeftOut(withKnown(next, part, known, now), part, known) };
}
/** Left out, and never silently: the brain hears of it, and says it in other words if it did matter. */
const withLeftOut = (state: Results, part: string, text: string): Results => ({
  ...state,
  leftOut: [...(state.leftOut ?? []), `heard result ${state.parts?.[part]?.name ?? shortId(part)}, not said again: ${text}`],
});

// How a line says what it is, with the name the brain can call it by; tagLine quotes the rest.
const KIND = /^(?:heard )?(result [^\s:,"]+(?:, only its start was heard|, only up to here|, only its first words|, not said again)?(?:, its time passed)?): /;
const line = (result: Result, why = "") =>
  `result ${result.key ?? shortId(result.id)}${result.started ? ", only its start was heard" : ""}${why}: ${opening(result.text)}${result.started && result.left.length > 0 ? ` NOT heard from here on: ${opening(result.left.join(" "))}` : ""}`;

/** A line for a tag: `result harness-time "Mira: …"`, or an answer's rest in quotes. Its own brackets go: they'd end the tag. */
export function tagLine(text: string): string {
  const kind = KIND.exec(text);
  const rest = text.slice(kind?.[0].length ?? 0).replace(/[[\]]/g, "");
  return kind === null ? `"${rest}"` : `${kind[1]} "${rest}"`;
}

/** A line about a result he HAS heard (of `unheardResults`' lines, which the message carries). */
export const isHeardLine = (text: string): boolean => text.startsWith("heard result ");
const HELD_LISTED = 6;
const LEFT_OUT_LISTED = 12;
/**
 * The results that wait in the app, for the message's tags (`lines` as results.ts writes them), "" when
 * none do: `[held: 1 result the user has NOT heard yet, in silence until they ask or your play tag: result harness-time "Mira: …"]`.
 */
export function heldTag(lines: ReadonlyArray<string>, heard: ReadonlyArray<string> = []): string {
  // In this tag and not one of its own: the chat (and the server's part of it) already takes this one out.
  const known =
    heard.length === 0
      ? ""
      : `The user HAS heard these, never write them again: ${heard.map(tagLine).join(" · ")}`;
  if (lines.length === 0) return known === "" ? "" : `[held: nothing waits. ${known}]\n`;
  const what = lines.length === 1 ? "1 result" : `${lines.length} results`;
  const more = lines.length > HELD_LISTED ? ` · and ${lines.length - HELD_LISTED} more` : "";
  const list = lines.slice(0, HELD_LISTED).map(tagLine).join(" · ");
  return `[held: ${what} the user has NOT heard yet, in silence until they ask or your play tag: ${list}${more}${known === "" ? "" : `. ${known}`}]\n`;
}

/** The results that wait in the call, in the order they play: for `[held: …]`. */
export function heldLines(state: Results, waiting: ReadonlyArray<string>): string[] {
  return waiting.flatMap((id) => state.results.filter((result) => result.id === id).map((result) => line(result)));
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
      !result.told &&
      result.text !== "" &&
      (coming === null || (!coming.includes(result.id) && result.left.length > 0)),
  );
  const lines = [
    ...state.tails.filter(({ at }) => now - at < TAIL_KEPT_MS).map((tail) => tail.line),
    ...lost.map((result) => line(result)),
  ];
  if (lost.length === 0 && state.tails.length === 0) return { lines, state };
  return {
    lines,
    state: { ...state, tails: [], results: state.results.map((r) => (lost.includes(r) ? { ...r, told: true } : r)) },
  };
}

/**
 * What he has heard since the last message, and the state with the brain told: also of a result that a newer
 * one replaced (1 Jan: he had heard its start, and nobody told the brain), and never more of it than he has.
 * One he cut off and that is still marked goes as `only its start was heard` with takeUnheard; one that
 * plays now waits for its end, and what is too much for one message for the next.
 */
export function takeHeard(state: Results): { readonly lines: string[]; readonly state: Results } {
  const fresh = state.fresh ?? [];
  const leftOut = state.leftOut ?? [];
  if (fresh.length === 0 && leftOut.length === 0) return { lines: [], state };
  const open = (part: string) => state.results.find(({ id, left, whole }) => id === part && (left.length > 0 || !whole));
  const over = fresh.filter(({ part }) => open(part) === undefined);
  const tell = over.slice(0, HELD_LISTED);
  const lines = tell.map(({ part, all, text }) => {
    const name = state.parts?.[part]?.name ?? shortId(part);
    // Cut off, the place where he stopped matters most.
    const upTo = text.length > 200 ? `${text.slice(0, 80).trimEnd()} … ${text.slice(-110).trimStart()}` : text;
    if (all) return `heard result ${name}: ${opening(text)}`;
    return text === ""
      ? `heard result ${name}, only its first words: ${opening(state.parts?.[part]?.text ?? "")}`
      : `heard result ${name}, only up to here: ${upTo}`;
  });
  const left = fresh.filter(
    (entry) => !tell.includes(entry) && (open(entry.part) === undefined || open(entry.part)?.told !== true),
  );
  // What is too much for this message goes with the next: none is dropped.
  return { lines: [...lines, ...leftOut.slice(0, LEFT_OUT_LISTED)], state: { ...state, fresh: left, leftOut: leftOut.slice(LEFT_OUT_LISTED) } };
}

// The page's own copy.
const KEY = "lalala:results";
/** Results the call doesn't say any more: read in the chat, or outdated. */
export const RESULT_GONE_EVENT = "lalala:result-gone";
export type ResultGone = {
  readonly ids: ReadonlyArray<string>;
  readonly why: "read" | "replaced" | "outdated" | "time passed";
};
/** The user taps an update (`detail`: its part, or null for the first): the call plays it. */
export const UPDATE_PLAY_EVENT = "lalala:update-play";
const listeners = new Set<() => void>();
/** The parts that wait in this page's call, in order. */
let waiting: ReadonlyArray<string> = [];
let state: Results = load();
let live = false;

function load(): Results {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Results> | null;
    const record = <K extends "names" | "parts" | "heard">(name: K) =>
      kept?.[name] && typeof kept[name] === "object" ? { [name]: kept[name] } : {};
    return {
      results: Array.isArray(kept?.results) ? kept.results : [],
      tails: Array.isArray(kept?.tails) ? kept.tails : [],
      ...record("names"),
      ...record("parts"),
      ...record("heard"),
      ...(Array.isArray(kept?.read) ? { read: kept.read } : {}),
      ...(Array.isArray(kept?.fresh) ? { fresh: kept.fresh } : {}),
      ...(Array.isArray(kept?.leftOut) ? { leftOut: kept.leftOut } : {}),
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

/** What waits in the call now (the session says, every frame). */
export function noteWaiting(parts: ReadonlyArray<string>): void {
  if (parts.length === waiting.length && parts.every((part, index) => part === waiting[index])) return;
  waiting = [...parts];
  for (const listener of listeners) listener();
}
/** Results nothing was heard of, and the brain wasn't told they are lost: they wait in the next call too. */
export const leftOver = (now = Date.now()): ReadonlyArray<Result> =>
  state.results.filter(
    ({ started, told, left, at, until }) =>
      !started && !told && left.length > 0 && now - at < LEFT_OVER_MS && (until === undefined || until > now),
  );
/** How many updates wait, for the number on the bar. */
export const waitingCount = () => waiting.length;
/** The part of this reply that waits in the call, for a tap on it in the chat; null when none does. */
export const waitingPart = (reply: string): string | null =>
  state.results.find((result) => result.reply === reply && waiting.includes(result.id))?.id ?? null;
let askedAt = Number.NEGATIVE_INFINITY;
export function askForUpdate(part: string | null = null): void {
  if (performance.now() - askedAt < TAP_MS) return;
  askedAt = performance.now();
  document.dispatchEvent(new CustomEvent(UPDATE_PLAY_EVENT, { detail: part }));
}

function drop({ state: next, gone }: Dropped, why: ResultGone["why"]): void {
  set(next);
  if (gone.length === 0) return;
  document.dispatchEvent(new CustomEvent<ResultGone>(RESULT_GONE_EVENT, { detail: { ids: gone, why } }));
}

/** A result begins (before its first sentence is said): it replaces the waiting one of its name. */
export function openResult(
  id: string,
  reply: string,
  at: number,
  mark: ResultMark = {},
  rewrites: ReadonlyArray<string> = [],
): void {
  drop(withOpened(state, { id, reply, at, ...mark }, rewrites), "replaced");
}

/** Results whose time has passed go: asked before one plays. */
export function expireResults(now = Date.now()): void {
  if (state.results.some(({ until }) => until !== undefined && until <= now))
    drop(withExpired(state, now), "time passed");
}

type ReplyRow = {
  readonly item: {
    readonly id: string;
    readonly type: string;
    readonly text: string;
    readonly startedAt: string | null;
    readonly updatedAt: string;
  };
};
/** The brain's `[outdated: …]` in any of its replies, spoken or not, also outside a call. Reading them again changes nothing. */
export function readOutdated(rows: Iterable<ReplyRow>): void {
  if (state.results.length === 0) return;
  for (const { item } of rows) {
    if (item.type !== "assistant_message" || !/\[(?:outdated|drop):/i.test(item.text)) continue;
    const at = Date.parse(item.startedAt ?? item.updatedAt);
    drop(withOutdated(state, { id: item.id, at, names: outdatedNames(item.text) }), "outdated");
  }
}

/**
 * The waiting parts that the brain's finished replies since `since` bring on (`[play: <name>]`; `[play]` is the
 * reply's own result, or the first one, null). Each tag counts once.
 */
export function takePlays(rows: Iterable<ReplyRow & { readonly item: { readonly streaming: boolean } }>, since: number): Array<string | null> {
  const plays: Array<string | null> = [];
  for (const { item } of rows) {
    if (item.type !== "assistant_message" || item.streaming || !/\[play\b/i.test(item.text)) continue;
    if (Date.parse(item.startedAt ?? item.updatedAt) < since) continue;
    [...item.text.matchAll(PLAY_TAG)].forEach((match, index) => {
      const tag = `${item.id}~play${index}`;
      if (state.read?.includes(tag)) return;
      set({ ...state, read: [...(state.read ?? []), tag].slice(-MAX_KEPT) });
      const name = (match[1] ?? "").trim();
      const held = state.results.filter(({ id }) => waiting.includes(id));
      const named = name === "" ? [] : byName(held, name).length > 0 ? byName(held, name) : byFirstWords(held, name);
      if (name === "") plays.push(held.find((result) => result.reply === item.id)?.id ?? null);
      else if (named[0] !== undefined) plays.push(named[0].id);
    });
  }
  return plays;
}

export const noteResult = (id: string, reply: string, text: string, at: number, mark: ResultMark = {}) =>
  set(withSentence(state, { id, reply, text, at, ...mark }));
/** He cut it off after he had begun to hear it. */
export const withBegun = (before: Results, id: string): Results => {
  // The sentence he cut: nobody knows how much of it he caught, so the brain isn't told he heard it.
  const cut = before.results.find((result) => result.id === id)?.left[0];
  const state = cut === undefined || before.parts?.[id] === undefined ? before : withFresh(withUnsettled(before, cut), id, "");
  return state.results.some((result) => result.id === id && !result.started)
    ? { ...state, results: state.results.map((r) => (r.id === id ? { ...r, started: true } : r)) }
    : state;
};
export const resultBegun = (id: string) => set(withBegun(state, id));
export const resultWritten = (reply: string) => set(withWhole(state, reply));
export const waitingLines = (waiting: ReadonlyArray<string>) => heldLines(state, waiting);

/** Lines for the message going out now: what won't reach him any more, and (isHeardLine) what he has heard. */
export function unheardResults(coming: ReadonlyArray<string> | null): string[] {
  const taken = takeUnheard(state, coming, Date.now());
  const heard = takeHeard(taken.state);
  set(heard.state);
  return [...taken.lines, ...heard.lines];
}

// The name of sentences left out, for the next one of their part that is said.
const leads = new Map<string, string>();
/** What of a result's sentence to say now: all, its new part, or "" when he has heard it in an earlier one of its name. */
export function newsOf(part: string, sentence: string): string {
  const news = withNews(state, part, sentence, leads.get(part) ?? null);
  if (news.lead === null) leads.delete(part);
  else leads.set(part, news.lead);
  set(news.state);
  return news.text;
}

/** The call ended with these lines of the brain's answers unheard: the next message carries them. */
export function keepTails(lines: ReadonlyArray<string>): void {
  if (lines.length > 0) set({ ...state, tails: [...state.tails, ...lines.map((text) => ({ line: text, at: Date.now() }))] });
}

/** He read this reply: he knows all of it now, whatever older results of its name said. */
export function withRead(state: Results, reply: string): Dropped {
  const read = state.results.filter((result) => result.reply === reply);
  const heard = Object.fromEntries(Object.entries(state.heard ?? {}).filter(([key]) => !read.some((result) => result.key === key)));
  return without(read.length === 0 ? state : { ...state, heard }, read.map(({ id }) => id));
}

/** The user read this reply in the chat. */
export function readResult(reply: string): void {
  drop(withRead(state, reply), "read");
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
