/**
 * A card's picture, from `import url from "./name.jpg?url"`. Dev's URL is the bare file path, so it
 * gets a stamp, one per URL until the next hot update: a replaced file hot-updates only the card
 * importing it, and that update gives every picture a new stamp. A card that calls this while it
 * renders gets the same URL every time: a new stamp on each render reloaded every picture it shows,
 * so opening or closing a picture's zoom (Chat ship today, 21 Dec) collapsed each one while it loaded
 * and the card's layout jumped.
 * The extras build serves the page build's hashed file instead (extras.config.ts, extrasImages.ts).
 */
const stamps = new Map<string, string>();
if (import.meta.hot) import.meta.hot.on("vite:beforeUpdate", () => stamps.clear());

export const fresh = (url: string) => {
  if (!import.meta.env.DEV) return url;
  let stamped = stamps.get(url);
  if (stamped === undefined) {
    stamped = `${url}?t=${Date.now()}`;
    stamps.set(url, stamped);
  }
  return stamped;
};

/**
 * A card picture's smaller copy beside it: `name.thumb.jpg` (160 px wide) for strips, `name.mid.jpg`
 * (960 px) for what a card shows inside. The full file loads only when it is opened.
 */
export const smaller = (file: string, size: "thumb" | "mid") =>
  file.replace(/\.\w+$/, `.${size}.jpg`);
