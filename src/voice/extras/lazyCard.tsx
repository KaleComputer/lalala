import { type ComponentType, use, useSyncExternalStore } from "react";

type Props = Record<string, unknown>;
type Load = () => Promise<Record<string, unknown>>;
type Known = { readonly Card: ComponentType<Props>; readonly renew: (load: Load) => void };

/**
 * Every lazy card by its file and export. The entry runs again whenever a card is added to it, and
 * after a restart; a new component then would take every open card down and up again, and with it
 * what he typed in one.
 */
const known = new Map<string, Known>();
/** A failed fetch is told to everyone who waits for it; after this, the card's Try again fetches anew. */
const FAILED_MS = 500;

/**
 * A card's content as its own module, fetched the first time the card comes near the screen
 * (CanvasCard), so a big canvas doesn't hold the bar's requests behind every card's code.
 * vite/cards.mjs turns the cards entry's component imports into these.
 */
export function lazyCard(load: Load, name: string, key: string) {
  const before = known.get(key);
  if (before !== undefined) {
    before.renew(load);
    return before.Card;
  }
  let current = load;
  let Content: ComponentType<Props> | null = null;
  let coming: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const take = (module: Record<string, unknown>) => {
    Content = module[name] as ComponentType<Props>;
    for (const listener of listeners) listener();
  };
  /** Takes the card once it is in; if its file changed meanwhile, the newer one. */
  const newest = async (): Promise<void> => {
    const asked = current;
    try {
      const module = await asked();
      if (asked === current) return take(module);
    } catch (cause) {
      if (asked === current) throw cause;
    }
    return newest();
  };
  const fetched = () => {
    if (coming === null) {
      coming = newest();
      coming.catch(() => window.setTimeout(() => (coming = null), FAILED_MS));
    }
    return coming;
  };
  function LazyCard(props: Props) {
    const Now = useSyncExternalStore(subscribe, () => Content);
    if (Now === null) use(fetched());
    // Rendered as itself, not through React.lazy: only so does React know its newer version for the
    // same component, and keeps what is in it.
    const Card = Now ?? Content;
    return Card === null ? null : <Card {...props} />;
  }
  LazyCard.displayName = name;
  known.set(key, {
    Card: LazyCard,
    renew(next) {
      // The address in it changes (?t=) when the card's file did.
      const same = String(next) === String(current);
      current = next;
      // A version that doesn't load leaves the card as it is.
      if (!same && Content !== null) void newest().catch(() => {});
    },
  });
  return LazyCard;
}
