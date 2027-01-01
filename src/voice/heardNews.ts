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
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
const wordsOf = (text: string): string[] => allWords(text).filter((word) => !FILLERS.has(word));

// What a heard sentence may go on with and still have said the shorter one ("… at 12:30 instead of 2"). Any
// other word could have limited it ("done except …", "at 2 so long as …"): then the shorter one is news.
const GOES_ON = new Set(["because", "instead"]);
const MIN_WORDS = 3;

/** `heard`, from the same mouth, said all of `text` already. */
function saidIn(text: string, label: string | null, heard: string): boolean {
  if ((labelOf(heard)?.toLowerCase() ?? null) !== (label?.toLowerCase() ?? null)) return false;
  const words = wordsOf(text);
  const before = wordsOf(unlabelled(heard));
  if (words.length < MIN_WORDS || words.some((word, index) => word !== before[index])) return false;
  const next = before[words.length];
  return next === undefined || GOES_ON.has(next);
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
  if (heard.length === 0 || /\?["'”’)\]]*$/.test(text)) return { news: sentence, known: null };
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
const shared = (a: string, b: string): number => {
  const others = subjects(b);
  return [...subjects(a)].filter((word) => others.has(word)).length;
};
const CHANGES =
  /\d|n't\b|\b(?:no|not|never|nothing|none|instead|longer|later|earlier|sooner|delayed|postponed|moved|slipped|changed|cancelled|canceled|back|again|down|up|off|out|failed|fails|stopped|wrong|actually|one|two|three|four|five|six|seven|eight|nine|ten|noon|midnight|today|tomorrow|tonight)\b/i;

/** After this sentence of a newer result of the same name, an older one may not hold any more: saying it again is news. */
export const unsettles = (sentence: string, known: string): boolean =>
  CHANGES.test(sentence.replace(/’/g, "'")) || shared(sentence, known) > 0;
/** The same for a sentence of any other reply: only when it is about the same thing. */
export const touches = (sentence: string, known: string): boolean => shared(sentence, known) > 1;
