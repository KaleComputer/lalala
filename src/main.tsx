// One entry for both hosts, from the one index.html: the app (`vite`, :5780, with its own server
// for layout, speech and the T3 bridge) and lalala.talk (`vite build --mode site`, static on
// Vercel, everything in the browser). vite.config.mjs sets import.meta.env.LALALA_HOST; the other
// host's code is dropped from the build.
// ?bench=nano: the speech speed bench alone (src/bench), nothing else of either host loads.
// The boot screen (index.html) hears how the import ends: a rejected dynamic import fires no
// "error", so a file that failed to load once left the page on the boot screen for good (9 Dec).
const boot = (globalThis as { __lalalaBootImport?: { loaded(): void; failed(error: unknown): void } })
  .__lalalaBootImport;
const load = new URLSearchParams(location.search).has("bench")
  ? import("./bench/main")
  : import.meta.env.LALALA_HOST === "site"
    ? import("./site/main")
    : import("./app/main");
void load.then(
  () => boot?.loaded(),
  (error: unknown) => boot?.failed(error),
);
