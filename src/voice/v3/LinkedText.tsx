import { useMemo } from "react";

import { chatLinks } from "../chatText";
import { StreamerText } from "../streamerMode";

/**
 * A message's words with its http(s) links (bare, `<…>` or markdown) as links that open in a new
 * tab (the system browser from the home-screen app). Shown only: speech reads the raw reply.
 */
export function LinkedText({ text }: { readonly text: string }) {
  const parts = useMemo(() => chatLinks(text), [text]);
  if (parts.length === 1 && parts[0]!.href === undefined) return <StreamerText text={text} />;
  let at = 0;
  return (
    <>
      {parts.map((part) => {
        const key = at;
        at += part.text.length;
        return part.href === undefined ? (
          <StreamerText key={key} text={part.text} />
        ) : (
          <a
            key={key}
            className="v3-link"
            href={part.href}
            target="_blank"
            rel="noopener noreferrer"
            draggable={false}
            data-v3-link=""
          >
            <StreamerText text={part.text} />
          </a>
        );
      })}
    </>
  );
}
