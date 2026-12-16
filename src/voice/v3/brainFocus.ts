// The brain's `[focus: <card>]` (or `<card>#<item>`) opens the Canvas tab on that card from
// whichever tab is open, in a call or not (Tim, 9 Dec: on the chat tab a focus did nothing; the
// canvas isn't even mounted there), when the card is on the open canvas; `[show: <card>]` opens its
// canvas too (Tim, 16 Dec: never switch canvas unless he asks). Only tags that arrive while the page is open: the history a page
// loads with, or gets on a reconnect, never moves it.
import { takeFocus } from "../follow";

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

type State = { readonly shell: { readonly id: string } | null; readonly rows: ReadonlyArray<Row> };

/** A reply last changed longer ago than this is history, even the first time this page sees it. */
const HISTORY_MS = 120_000;

/** Per reply, how many focus tags were already acted on, for one brain thread. */
export type FocusSeen = { thread: string | null; counts: Map<string, number> | null };

export const newFocusSeen = (): FocusSeen => ({ thread: null, counts: null });

/**
 * The card a new focus tag names (the newest one), or null. The first rows of a thread only seed
 * what is already there.
 */
export function nextFocus(
  seen: FocusSeen,
  state: State,
  now = Date.now(),
): { readonly card: string; readonly go: boolean } | null {
  const thread = state.shell?.id ?? null;
  if (thread === null) return null;
  if (seen.thread !== thread) {
    seen.thread = thread;
    seen.counts = null;
  }
  if (state.rows.length === 0) return null;
  const seeding = seen.counts === null;
  const counts = (seen.counts ??= new Map());
  let next: { card: string; go: boolean } | null = null;
  for (const { item, visibility } of state.rows) {
    if (item.type !== "assistant_message" || visibility !== "local") continue;
    if ((item.parentItemId ?? null) !== null) continue;
    const text = item.text ?? "";
    if (!text.includes("[")) continue;
    const { cards, go } = takeFocus(text);
    if (cards.length <= (counts.get(item.id) ?? 0)) continue;
    counts.set(item.id, cards.length);
    if (seeding) continue;
    const at = item.updatedAt ? Date.parse(item.updatedAt) : Number.NaN;
    if (Number.isFinite(at) && now - at > HISTORY_MS) continue;
    if (cards.length > 0) next = { card: cards.at(-1)!, go: go.at(-1) ?? false };
  }
  return next;
}

/** Shows each new focus tag's card with `show` (v3: open the Canvas tab, then focus); `go` for `[show: …]`. */
export function watchBrainFocus(
  subscribe: (listener: () => void) => () => void,
  getState: () => State,
  show: (card: string, go: boolean) => void,
): () => void {
  const seen = newFocusSeen();
  const check = () => {
    const next = nextFocus(seen, getState());
    if (next !== null) show(next.card, next.go);
  };
  check();
  return subscribe(check);
}
