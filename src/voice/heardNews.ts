/**
 * What of a sentence is news to somebody who has heard others (1 Jan: "Cleo's full version is expected
 * around 12:30" came twice within two minutes, in two results of the same name). Used only between results
 * of one name, and careful: whatever isn't plainly the same is news. Pure, so scripts/results-reach tests it.
 */

const LABEL = /^([^:.!?]{1,80}):\s+/;
export const labelOf = (sentence: string): string | null => LABEL.exec(sentence.trim())?.[1] ?? null;
const unlabelled = (sentence: string) => sentence.trim().replace(LABEL, "");

// They change nothing about what is said.
const FILLERS = new Set(["a", "about", "already", "also", "an", "around", "currently", "just", "now", "roughly", "still", "the"]);
const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/’/g, "'")
    .split(/[\s–—]+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}%]+$/gu, ""))
    .filter((word) => word !== "" && !FILLERS.has(word));

// What a heard sentence may go on with and still have said the shorter one ("… at 12:30 instead of 2"). Any
// other word could have limited it ("done except …", "passes if …"): then the shorter one is news.
const GOES_ON = new Set(["and", "because", "instead", "since", "so"]);
const MIN_WORDS = 3;

/** `heard` said all of `text` already. */
function saidIn(text: string, heard: string): boolean {
  const words = wordsOf(text);
  const before = wordsOf(unlabelled(heard));
  if (words.length < MIN_WORDS || words.some((word, index) => word !== before[index])) return false;
  const next = before[words.length];
  return next === undefined || GOES_ON.has(next);
}

// A rest that opens on one of these makes no sense, or the wrong one, without what was before it.
const LEANS = new Set(
  "after although as before but except if not once only or that though unless until when where which while who whose without".split(" "),
);

/** The part of `sentence` he hasn't heard, with its label ("" when he has heard all of it), and what he has. */
export function newsIn(sentence: string, heard: ReadonlyArray<string>): { readonly news: string; readonly known: string | null } {
  const text = unlabelled(sentence);
  // A question is never old: he may still owe the answer.
  if (heard.length === 0 || /\?["'”’)\]]*$/.test(text)) return { news: sentence, known: null };
  if (heard.some((before) => saidIn(text, before))) return { news: "", known: sentence };
  const label = labelOf(sentence);
  for (const cut of [...text.matchAll(/[,;]\s+|\s+[–—]\s+/g)].reverse()) {
    const rest = text.slice(cut.index + cut[0].length);
    const words = wordsOf(rest);
    if (words.length < 2 || LEANS.has(words[0]!)) continue;
    const known = text.slice(0, cut.index);
    if (heard.some((before) => saidIn(known, before)))
      return { news: label === null ? rest.charAt(0).toUpperCase() + rest.slice(1) : `${label}: ${rest}`, known };
  }
  return { news: sentence, known: null };
}
