// One entry for both hosts, from the one index.html: the app (`vite`, :5780, with its own server
// for layout, speech and the T3 bridge) and lalala.talk (`vite build --mode site`, static on
// Vercel, everything in the browser). vite.config.mjs sets import.meta.env.LALALA_HOST; the other
// host's code is dropped from the build.
// ?bench=nano: the speech speed bench alone (src/bench), nothing else of either host loads.
// The boot screen (index.html) hears how the import ends: a rejected dynamic import fires no
// "error", so a file that failed to load once left the page on the boot screen for good (9 Dec).
//
// The app starts only once the page's own `load` has fired (or after 3 s, whatever holds it). Until
// `load`, WebKit (every iPhone browser) counts each picture, frame, stylesheet link, video and
// import() the page has in flight as the page still loading, and a tunnel or a phone that drops a
// connection leaves one of them hanging for good: the load bar then sits at ~10% on a working canvas
// (Tim, 15 Dec: "the tab always loads when i open it"). Measured in WKWebView: one such request
// started before `load` holds the bar for as long as it hangs, the same one started after it
// never does; fetch, XHR, sockets and workers hold it in neither case. The app is made of
// dozens of them, so none of them may start before `load`.
const boot = (globalThis as { __lalalaBootImport?: { loaded(): void; failed(error: unknown): void } })
  .__lalalaBootImport;
const START_AFTER_MS = 3_000;
const pageLoaded = () =>
  document.readyState === "complete"
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        window.addEventListener("load", () => resolve(), { once: true });
        window.setTimeout(resolve, START_AFTER_MS);
      });
const load = pageLoaded().then(() =>
  new URLSearchParams(location.search).has("bench")
    ? import("./bench/main")
    : import.meta.env.LALALA_HOST === "site"
      ? import("./site/main")
      : import("./app/main"),
);
void load.then(
  () => boot?.loaded(),
  (error: unknown) => boot?.failed(error),
);
