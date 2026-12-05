// What the reply voice says now and said just before: v3's call screen shows them under its wave.
// The player (player.ts) writes it as each sentence starts; anything can read it without loading speech.

export type OnAir = { readonly previous: string | null; readonly current: string | null };

const EVENT = "lalala:on-air";
let now: OnAir = { previous: null, current: null };

export const onAir = (): OnAir => now;

/** A sentence started playing. */
export function setOnAir(text: string) {
  const sentence = text.trim();
  if (sentence === "" || sentence === now.current) return;
  now = { previous: now.current, current: sentence };
  if (typeof document !== "undefined") document.dispatchEvent(new Event(EVENT));
}

/** A new call starts with nothing said yet. */
export function clearOnAir() {
  if (now.previous === null && now.current === null) return;
  now = { previous: null, current: null };
  if (typeof document !== "undefined") document.dispatchEvent(new Event(EVENT));
}

export const subscribeOnAir = (listener: () => void) => {
  document.addEventListener(EVENT, listener);
  return () => document.removeEventListener(EVENT, listener);
};
