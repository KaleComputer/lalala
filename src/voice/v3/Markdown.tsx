import { memo, useSyncExternalStore, type ComponentType } from "react";

import { LinkedText } from "./LinkedText";

/**
 * A reply's markdown (lists, bold, links, code, tables) in v3's own look (`.v3-md` in v3.css). The
 * renderer (markdownRender.tsx: marked + remend) loads right after the chat's first script, so that
 * script stays inside its budget (scripts/v3/perf.browser.mjs); the boot screen waits for it
 * (markdownReady), so the chat never redraws its replies on screen. Shown only: speech reads the
 * reply through speakableText, without markdown symbols.
 */

type Body = ComponentType<{ readonly text: string; readonly streaming: boolean }>;

let body: Body | null = null;
const listeners = new Set<() => void>();

/** Settles once the renderer is in (or failed to load: replies then show as plain words). */
export const markdownReady: Promise<void> = import("./markdownRender").then(
  (module) => {
    body = module.MarkdownBody;
    for (const listener of listeners) listener();
  },
  () => undefined,
);

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const readBody = () => body;

/** One message's markdown; `streaming` while it still comes in (the cyan cursor after its last word). */
export const Markdown = memo(function Markdown({ text, streaming = false }: { readonly text: string; readonly streaming?: boolean }) {
  const Body = useSyncExternalStore(subscribe, readBody, readBody);
  return (
    <div className="v3-md" data-v3-md="" data-streaming={streaming ? "" : undefined}>
      {Body !== null ? (
        <Body text={text} streaming={streaming} />
      ) : (
        <p>
          <LinkedText text={text} />
          {streaming ? <span className="v3-caret" aria-hidden="true" /> : null}
        </p>
      )}
    </div>
  );
});
