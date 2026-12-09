// Keeps one part's render error inside that part: the rest of the page stays, and the broken part
// says so with a Reload button instead of the whole page going black (React unmounts the whole root
// on an uncaught render error).
import { Component, type ReactNode } from "react";

import { voiceLog } from "../voiceLog";
import { Icon } from "./Icon";

type Props = {
  /** What broke, for the line ("Settings couldn't load."). */
  readonly what: string;
  /** Fill the screen (the root boundary) instead of a small line in place. */
  readonly full?: boolean;
  /**
   * Tries the part again by itself, sooner first, for as long as it keeps failing: the parent makes
   * a fresh lazy import here (a failed one stays failed). 9 Dec: the phone's call failed to load
   * once and stayed broken on every load until a tap.
   */
  readonly onRetry?: () => void;
  /** Hears each error (the parent hands the outbox to the chat while the call is down). */
  readonly onError?: (error: unknown) => void;
  readonly children: ReactNode;
};

/** Waits between tries of a part that keeps failing (the last repeats). */
const RETRY_MS = [2_000, 5_000, 15_000, 30_000, 60_000];

export class ErrorBoundary extends Component<Props, { readonly error: unknown }> {
  override state = { error: null as unknown };
  private tries = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? new Error("render error") };
  }

  override componentDidCatch(error: unknown) {
    console.error(`[lalala] ${this.props.what} crashed`, error);
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    voiceLog("system", "error", {
      where: "boundary",
      what: this.props.what,
      message: message.slice(0, 300),
      tries: this.tries,
    });
    this.props.onError?.(error);
    if (this.props.onRetry === undefined) return;
    clearTimeout(this.timer);
    const wait = RETRY_MS[Math.min(this.tries, RETRY_MS.length - 1)];
    this.tries += 1;
    this.timer = setTimeout(() => this.retry(), wait);
  }

  override componentDidUpdate(_props: Props, prev: { readonly error: unknown }) {
    // Back after a retry: the next failure starts over at the shortest wait.
    if (prev.error !== null && this.state.error === null && this.tries > 0) {
      const tries = this.tries;
      this.timer = setTimeout(() => {
        if (this.state.error !== null) return;
        voiceLog("system", "boundary.recovered", { what: this.props.what, tries });
        this.tries = 0;
      }, 10_000);
    }
  }

  override componentWillUnmount() {
    clearTimeout(this.timer);
  }

  private retry = () => {
    clearTimeout(this.timer);
    this.props.onRetry?.();
    this.setState({ error: null });
  };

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
          onClick={() => (this.props.onRetry ? this.retry() : location.reload())}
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
