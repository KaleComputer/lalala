import { Lexer, type Token, type Tokens } from "marked";
import { createElement, Fragment, memo, useEffect, useState, type ReactNode } from "react";
import remend from "remend";

import { resolveImageUrl } from "../mediaRoute";
import { StreamerText } from "../streamerMode";
import { Icon } from "./Icon";

/**
 * A reply's markdown as React elements (loaded after the chat's first script, Markdown.tsx). marked
 * lexes it (fast, GFM: lists, bold, links, code, tables); while a reply streams, remend (Vercel's
 * Streamdown healer) closes a half-written `**bold`, `` `code `` or `[link` first, so no raw symbols
 * flash. Never HTML strings: every word is a React text node, raw HTML in a reply shows as its
 * words, and only http(s) and mailto links are links. Each top-level block is memoized on its source,
 * so a streaming reply re-renders only its last block.
 */

const LEX = { gfm: true, breaks: true } as const;
const SAFE_HREF = /^(?:https?:|mailto:)/i;
const ENTITY = /&(?:amp|lt|gt|quot|apos|nbsp|#39|#x27);/g;
const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&#39;": "'",
  "&#x27;": "'",
  "&nbsp;": " ",
};
const words = (text: string) => text.replace(ENTITY, (entity) => ENTITIES[entity] ?? entity);

/** Puts words on the clipboard; on a plain-http page (the phone on the LAN, no clipboard API) through a hidden textarea. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Falls through to the textarea.
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px";
  document.body.append(area);
  const focused = document.activeElement as HTMLElement | null;
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  focused?.focus?.({ preventScroll: true });
  return ok;
}

/** A code block's copy button, top right over the block (never moving it): copy, then a check. */
function CopyCode({ text }: { readonly text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className="v3-md-copy"
      aria-label={copied ? "Copied" : "Copy code"}
      title={copied ? "Copied" : "Copy code"}
      data-copied={copied ? "" : undefined}
      onClick={(event) => {
        event.stopPropagation();
        void copyText(text).then((ok) => ok && setCopied(true));
      }}
    >
      <Icon name={copied ? "check" : "copy"} />
    </button>
  );
}

/** The streaming cursor, after the reply's last word. */
const CARET = <span className="v3-caret" aria-hidden="true" />;

function inline(tokens: ReadonlyArray<Token> | undefined): ReactNode[] {
  return (tokens ?? []).map((token, at) => {
    switch (token.type) {
      case "strong":
        return <strong key={at}>{inline(token.tokens)}</strong>;
      case "em":
        return <em key={at}>{inline(token.tokens)}</em>;
      case "del":
        return <del key={at}>{inline(token.tokens)}</del>;
      case "codespan":
        return (
          <code key={at}>
            <StreamerText text={token.text} />
          </code>
        );
      case "br":
        return <br key={at} />;
      case "link": {
        const { href } = token as Tokens.Link;
        if (!SAFE_HREF.test(href)) return <Fragment key={at}>{inline(token.tokens)}</Fragment>;
        return (
          <a key={at} className="v3-link" href={href} target="_blank" rel="noopener noreferrer" draggable={false} data-v3-link="">
            {inline(token.tokens)}
          </a>
        );
      }
      case "image": {
        // Media follows the user (mediaRoute.ts): a reply's picture shows inline, a local file through
        // the app's /__lalala/image route; a tap opens it whole. Where none can show (a local file on
        // lalala.talk), its words.
        const { href, text } = token as Tokens.Image;
        const label = text.trim() || "picture";
        const src = resolveImageUrl(href);
        if (src === "") return <StreamerText key={at} text={label} />;
        return (
          <a key={at} className="v3-md-pic" href={src} target="_blank" rel="noopener noreferrer" draggable={false} data-v3-link="">
            <img src={src} alt={label} title={label} loading="lazy" decoding="async" draggable={false} data-v3-md-img="" />
          </a>
        );
      }
      case "text":
        return "tokens" in token && token.tokens ? (
          <Fragment key={at}>{inline(token.tokens)}</Fragment>
        ) : (
          <StreamerText key={at} text={words(token.text)} />
        );
      // `escape` (`\*` → `*`), raw HTML (its words, never a tag) and anything else: the text itself.
      default:
        return "text" in token && typeof token.text === "string" ? <StreamerText key={at} text={token.type === "escape" ? token.text : token.raw} /> : null;
    }
  });
}

/** Blocks inside a list item or a quote; `tail` (the cursor) after the last one's last word. */
function blocks(tokens: ReadonlyArray<Token>, tail: ReactNode): ReactNode[] {
  const shown = tokens.filter((token) => token.type !== "space" && token.type !== "def");
  return shown.map((token, at) => block(token, at, at === shown.length - 1 ? tail : null));
}

function block(token: Token, key: number, tail: ReactNode): ReactNode {
  switch (token.type) {
    case "paragraph":
      return (
        <p key={key}>
          {inline(token.tokens)}
          {tail}
        </p>
      );
    // A tight list item's words.
    case "text":
      return (
        <Fragment key={key}>
          {"tokens" in token && token.tokens ? inline(token.tokens) : <StreamerText text={words(token.text)} />}
          {tail}
        </Fragment>
      );
    case "heading":
      return createElement(`h${Math.min(6, Math.max(1, (token as Tokens.Heading).depth))}`, { key }, ...inline(token.tokens), tail);
    case "list": {
      const list = token as Tokens.List;
      const items = list.items.map((item, at) => {
        const last = at === list.items.length - 1;
        return (
          <li key={at} data-task={item.task ? "" : undefined}>
            {item.task ? <input type="checkbox" checked={item.checked ?? false} disabled readOnly /> : null}
            {blocks(
              item.tokens.filter((t) => t.type !== "checkbox"),
              last ? tail : null,
            )}
          </li>
        );
      });
      return list.ordered ? (
        <ol key={key} start={typeof list.start === "number" && list.start !== 1 ? list.start : undefined}>
          {items}
        </ol>
      ) : (
        <ul key={key}>{items}</ul>
      );
    }
    case "blockquote":
      return <blockquote key={key}>{blocks(token.tokens ?? [], tail)}</blockquote>;
    case "code":
      return (
        <div key={key} className="v3-md-code">
          <pre>
            <code>
              <StreamerText text={token.text} />
            </code>
            {tail}
          </pre>
          <CopyCode text={token.text} />
        </div>
      );
    case "hr":
      return (
        <Fragment key={key}>
          <hr />
          {tail}
        </Fragment>
      );
    case "table": {
      const table = token as Tokens.Table;
      const align = (at: number) => table.align[at] ?? undefined;
      const rows = table.rows;
      return (
        <div key={key} className="v3-md-table">
          <table>
            <thead>
              <tr>
                {table.header.map((cell, at) => (
                  <th key={at} style={align(at) ? { textAlign: align(at)! } : undefined}>
                    {inline(cell.tokens)}
                    {rows.length === 0 && at === table.header.length - 1 ? tail : null}
                  </th>
                ))}
              </tr>
            </thead>
            {rows.length > 0 ? (
              <tbody>
                {rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, at) => (
                      <td key={at} style={align(at) ? { textAlign: align(at)! } : undefined}>
                        {inline(cell.tokens)}
                        {r === rows.length - 1 && at === row.length - 1 ? tail : null}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            ) : null}
          </table>
        </div>
      );
    }
    // Raw HTML, and anything else: its words as a paragraph, never parsed into tags.
    default:
      return (
        <p key={key}>
          <StreamerText text={token.raw.trim()} />
          {tail}
        </p>
      );
  }
}

/** One top-level block, re-rendered only when its own source (or whether the cursor sits in it) changes. */
const Block = memo(
  function Block({ token, caret }: { readonly token: Token; readonly caret: boolean }) {
    return block(token, 0, caret ? CARET : null);
  },
  (a, b) => a.token.raw === b.token.raw && a.token.type === b.token.type && a.caret === b.caret,
);

export function MarkdownBody({ text, streaming }: { readonly text: string; readonly streaming: boolean }) {
  const source = streaming ? remend(text, { linkMode: "text-only" }) : text;
  const tokens = Lexer.lex(source, LEX).filter((token) => token.type !== "space" && token.type !== "def");
  if (tokens.length === 0) return streaming ? CARET : null;
  return tokens.map((token, at) => <Block key={at} token={token} caret={streaming && at === tokens.length - 1} />);
}
