/**
 * What of a sentence is news to somebody who has heard others (1 Jan: "Cleo's full version is expected
 * around 12:30" came twice within two minutes, in two results of the same name). Used only between results
 * of one name, and careful: whatever isn't plainly the same is news, since hearing something twice is a
 * nuisance and never hearing it is a lie. What is left out the brain is told (results.ts). Pure, so
 * scripts/results-reach tests it.
 */

const LABEL = /^([^:.!?]{1,80}):\s+/;
export const labelOf = (sentence: string): string | null => LABEL.exec(sentence.trim())?.[1] ?? null;
const unlabelled = (sentence: string) => sentence.trim().replace(LABEL, "");

// They change nothing about what is said.
const FILLERS = new Set(["a", "about", "already", "an", "around", "currently", "now", "roughly", "still", "the"]);
/** The words, without the quotes and stops around them; signs and currencies stay ("-5", "€500"). */
const allWords = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/’/g, "'")
    .split(/\s+/)
    .map((word) => word.replace(/^["'“”‘([*_`]+|["'”)\]*_`.,;:!?…]+$/g, ""))
    .filter((word) => /[\p{L}\p{N}]/u.test(word) || /^[+−-]$/.test(word));
const wordsOf = (text: string): string[] => allWords(text).filter((word) => !FILLERS.has(word));

// A heard sentence said the shorter one too when it only goes on with what this replaces ("… at 12:30 instead
// of 2"), and nothing after that limits it.
const GOES_ON = "instead";
const LIMITS = new Set("although as but except if only or pending though unless until when while without".split(" "));
const NEGATION = /n't$|^(?:cannot|never|no|none|nor|not|nothing)$/;
const MIN_WORDS = 3;
/** Longer ones are always said: the brain couldn't be told in a line what was left out. */
const MAX_CHARS = 200;
const isQuestion = (text: string) => /\?["'”’)\]]*$/.test(text.trim());

/** `heard`, from the same mouth, said all of `text` already. */
function saidIn(text: string, label: string | null, heard: string): boolean {
  if (isQuestion(heard) || (labelOf(heard)?.toLowerCase() ?? null) !== (label?.toLowerCase() ?? null)) return false;
  const words = wordsOf(text);
  const before = wordsOf(unlabelled(heard));
  if (words.length < MIN_WORDS || words.some((word, index) => word !== before[index])) return false;
  const rest = before.slice(words.length);
  if (rest.length === 0) return true;
  return rest[0] === GOES_ON && !rest.some((word) => LIMITS.has(word)) && !words.some((word) => NEGATION.test(word));
}

// A rest that opens on one of these makes no sense, or the wrong one, without what was before it.
const LEANS = new Set(
  ("after although as assuming at because before but by depending except for from given hopefully if in instead likely maybe " +
    "never no not nothing on once only or pending perhaps possibly probably provided since so than that then though to unless " +
    "until when where which while who whose with without").split(" "),
);

/** The part of `sentence` he hasn't heard, with its label ("" when he has heard all of it), and what he has. */
export function newsIn(sentence: string, heard: ReadonlyArray<string>): { readonly news: string; readonly known: string | null } {
  const text = unlabelled(sentence);
  const label = labelOf(sentence);
  // A question is never old: he may still owe the answer.
  if (heard.length === 0 || isQuestion(text) || sentence.length > MAX_CHARS) return { news: sentence, known: null };
  if (heard.some((before) => saidIn(text, label, before))) return { news: "", known: sentence };
  for (const cut of [...text.matchAll(/[,;]\s+|\s+[–—]\s+/g)].reverse()) {
    const rest = text.slice(cut.index + cut[0].length);
    const words = allWords(rest);
    if (words.length < 2 || LEANS.has(words[0]!)) continue;
    const known = text.slice(0, cut.index);
    if (heard.some((before) => saidIn(known, label, before)))
      return label === null
        ? { news: rest.charAt(0).toUpperCase() + rest.slice(1), known }
        : { news: `${label}: ${rest}`, known: `${label}: ${known}` };
  }
  return { news: sentence, known: null };
}

const SMALL = new Set(
  "and are but can for from had has have her his its not our she that their them then there they this was were what when will with you your".split(" "),
);
const subjects = (text: string) =>
  new Set(wordsOf(unlabelled(text)).map((word) => word.replace(/'s$/, "")).filter((word) => word.length > 2 && !SMALL.has(word)));
const numbers = (text: string) => new Set(text.match(/\d+(?:[:.,]\d+)*/g) ?? []);
// A time or an amount that is another now: said so, or named in words.
const MOVED =
  /\b(?:back|cancell?ed|changed|delayed|earlier|moved|no longer|postponed|sooner|slipp?(?:ed|s)|(?:is|was|were|'s) wrong|(?<!\b(?:up|down) )(?:at|by|until|to) (?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|midnight))\b/i;
const TURNED = /n't\b|\b(?:again|back|broke|broken|down|fail(?:ed|s)?|gone|never|no|not|off|out|stopp?ed|up)\b/i;

/**
 * After this sentence, in whatever reply, the known one may not hold any more: saying it again is news. Another
 * number or a change unsettles a sentence with a number in it; one about the same thing, or any turn, one without.
 */
export function unsettles(sentence: string, known: string): boolean {
  const text = sentence.replace(/’/g, "'");
  // What it said, without what that replaced or why ("… 12:30 | instead of 2, because …").
  const core = known.split(/[,;]?\s+(?:because|instead)\b/i)[0]!;
  const others = subjects(core);
  const same = [...subjects(text)].some((word) => others.has(word));
  const before = numbers(core);
  if (before.size > 0)
    return [...numbers(text)].some((number) => !before.has(number)) || MOVED.test(text) || (same && TURNED.test(text));
  return same || TURNED.test(text) || MOVED.test(text);
}
