/**
 * A reply cut off mid-sentence by something from outside. T3 hands another thread's message to a
 * running turn at once: the provider stops the reply being written (its item ends "interrupted") and
 * the brain writes it again from the start, in the same run. The half and its restart are one update
 * (29 Dec, run 6106: "…with the new theme. The biggest" stayed in the chat above the whole reply): the
 * chat shows the restart in the half's place, and the call goes on where the half stopped. A half
 * nobody wrote again stays, and so does one the user's own words stopped. Pure, so scripts/cut-reply
 * tests it; chatModel and voiceEngine use it.
 */

import { takeSentences } from "./speechText";

type Item = {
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
  readonly retired?: boolean;
};
type Row<T extends Item> = { readonly item: T };

const NO_CUTS: ReadonlyMap<string, never> = new Map<string, never>();
const startOf = (item: Item) => Date.parse(item.startedAt ?? item.updatedAt);

/** Earlier replies a provider restart may be continuing in this run, oldest first. */
export function cutsBefore<T extends Item>(rows: ReadonlyArray<Row<T>>): ReadonlyMap<string, ReadonlyArray<T>> {
  const runs = new Set<string>();
  for (const { item } of rows) if (item.cut === true && item.runId) runs.add(item.runId);
  if (runs.size === 0) return NO_CUTS;
  const byRun = new Map<string, T[]>();
  for (const { item } of rows) {
    if (!item.runId || !runs.has(item.runId) || item.parentItemId !== null) continue;
    byRun.set(item.runId, [...(byRun.get(item.runId) ?? []), item]);
  }
  const found = new Map<string, T[]>();
  for (const items of byRun.values()) {
    // Live rows come in update order: the order things began in tells what cut what.
    items.sort((a, b) => startOf(a) - startOf(b));
    let open: T[] = [];
    let outside = false;
    let previous: T | undefined;
    for (const item of items) {
      if (item.type === "assistant_message") {
        if (outside && open.length > 0) found.set(item.id, [...open]);
        // A provider retry can overlap the abandoned stream without an outside wake. Only join
        // adjacent copies, never two finished replies. Cancellation can erase the first item's
        // text: resumeAt still knows exactly what the call heard under that id.
        else if (
          previous?.cut &&
          (previous.text === "" ||
            previous.text.trim() === item.text.trim() ||
            (item.streaming && previous.text.trim().startsWith(item.text.trim())))
        ) {
          found.set(item.id, [previous]);
        }
        previous = item;
        if (item.cut === true) {
          open.push(item);
          outside = false;
        }
      } else if (item.trigger != null) outside = true;
      // A steer rules out fuzzy matching. An exact retry is still the same acknowledgement.
      else if (item.type === "user_message") open = [];
    }
  }
  return found;
}

const words = (text: string) =>
  text
    .replace(/\[[^\]]*(?:\]|$)/g, " ")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
// This much of the half's words come back in its restart (the brain may word it a little differently).
const SAME_SHARE = 0.7;

/** Whether `reply` says again what the half reply `cut` began to say. */
export function saysAgain(cut: string, reply: string, streaming: boolean): boolean {
  const half = words(cut);
  const whole = words(reply);
  if (half.length === 0 || whole.length === 0) return false;
  // Still writing the half's own opening (its newest word may be half there too).
  if (
    streaming &&
    whole.length <= half.length &&
    whole.every((word, i) => word === half[i] || (i === whole.length - 1 && half[i]!.startsWith(word)))
  )
    return true;
  // The half's last word may be cut itself.
  if (half.length === 1) return whole[0]!.startsWith(half[0]!);
  const known = half.slice(0, -1);
  const said = new Set(whole);
  return known.filter((word) => said.has(word)).length >= known.length * SAME_SHARE;
}

/** The half replies a later one took the place of: by the half's id, the id of its restart. */
export function restartedReplies(rows: ReadonlyArray<Row<Item>>): ReadonlyMap<string, string> {
  const cuts = cutsBefore(rows);
  if (cuts.size === 0) return NO_CUTS;
  const restarted = new Map<string, string>();
  for (const { item } of rows)
    for (const cut of cuts.get(item.id) ?? [])
      if (saysAgain(cut.text, item.text, item.streaming)) restarted.set(cut.id, item.id);
  return restarted;
}

// The end of a finished sentence: before a space, or at the very end unless a number goes on ("3.").
const SENTENCE_END = /(?:[.!?…]+["')\]]*(?=\s)|(?<!\d)[.!?…]+["')\]]*$|\n{2,})/g;

/** What of a cut reply was whole sentences: the rest is never spoken. */
export function wholeSentences(text: string): string {
  let end = 0;
  for (const match of text.matchAll(SENTENCE_END)) end = match.index + match[0].length;
  return text.slice(0, end);
}

/** A retired stream never flushes its previously unsaid text when its replacement arrives. */
export function replySentences(item: Item, text: string, queued: number) {
  const speakable = item.retired ? "" : item.cut ? wholeSentences(text) : text;
  return takeSentences(speakable.slice(queued), !item.streaming);
}

/** Where a sentence of a reply ended in its speakable text, and how many `[new topic]` parts it had by then. */
export type SaidMark = { readonly at: number; readonly parts: number };
export type Said = { readonly text: string; readonly marks: ReadonlyArray<SaidMark> };
export const FROM_THE_START: SaidMark = { at: 0, parts: 0 };

/**
 * Where the restart of a half reply goes on: after the sentences both open with, which the call has
 * said (or holds) already. Null while it still writes those and may yet say something else.
 */
export function resumeAt(said: Said, text: string, streaming: boolean): SaidMark | null {
  const last = said.marks.at(-1);
  if (last === undefined) return FROM_THE_START;
  if (streaming && text.length < last.at && said.text.startsWith(text)) return null;
  return said.marks.findLast(({ at }) => text.startsWith(said.text.slice(0, at))) ?? FROM_THE_START;
}
