/**
 * The chat's two actions Settings offers (Voice brain): compact the brain's thread now, and reset to a
 * clean thread. v3 registers how it compacts (through the call, or the chat's own sender); without it
 * Settings shows no compact row.
 */

type Compact = () => Promise<boolean>;

let compact: Compact | null = null;
const listeners = new Set<() => void>();

/** v3: how the chat compacts now. Returns the undo. */
export function setChatCompact(next: Compact): () => void {
  compact = next;
  for (const listener of listeners) listener();
  return () => {
    if (compact !== next) return;
    compact = null;
    for (const listener of listeners) listener();
  };
}

export function subscribeChatCompact(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const canCompactChat = (): boolean => compact !== null;

/** Compacts the brain's thread now; false when there is nothing to compact or it is busy. */
export function compactChat(): Promise<boolean> {
  return compact === null ? Promise.resolve(false) : compact();
}

/** Starts a clean brain thread (the old chat stays in T3), through the tab's harness. */
export async function resetChat(): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  const harness = globalThis.__lalalaAdapters?.harness;
  if (!harness?.resetBrain) return { ok: false, error: "Not paired with T3 Code yet" };
  return harness
    .resetBrain()
    .then(() => ({ ok: true }) as const)
    .catch((cause: unknown) => ({ ok: false, error: cause instanceof Error ? cause.message : String(cause) }) as const);
}
