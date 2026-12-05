// Keeps one part's render error inside that part: the rest of the page stays, and the broken part
// says so with a Reload button instead of the whole page going black (React unmounts the whole root
// on an uncaught render error).
import { Component, type ReactNode } from "react";

import { Icon } from "./Icon";

type Props = {
  /** What broke, for the line ("Settings couldn't load."). */
  readonly what: string;
  /** Fill the screen (the root boundary) instead of a small line in place. */
  readonly full?: boolean;
  readonly children: ReactNode;
};

export class ErrorBoundary extends Component<Props, { readonly error: unknown }> {
  override state = { error: null as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? new Error("render error") };
  }

  override componentDidCatch(error: unknown) {
    console.error(`[lalala] ${this.props.what} crashed`, error);
  }

  override render() {
    if (this.state.error === null) return this.props.children;
    return (
      <div
        role="alert"
        data-v3-crash={this.props.what}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          padding: 12,
          color: "#fff",
          font: "14px/1.4 system-ui, sans-serif",
          ...(this.props.full
            ? { position: "fixed", inset: 0, flexDirection: "column", background: "#111" }
            : { position: "fixed", left: 12, right: 12, bottom: 12, zIndex: 1000, background: "#300" }),
        }}
      >
        <span>{this.props.what} couldn't load.</span>
        <button
          type="button"
          onClick={() => location.reload()}
          aria-label="Reload"
          title="Reload"
          style={{ display: "grid", placeItems: "center", width: 32, height: 32, font: "inherit", fontSize: 16 }}
        >
          <Icon name="rotate-cw" />
        </button>
      </div>
    );
  }
}
