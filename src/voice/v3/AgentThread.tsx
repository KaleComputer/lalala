// One agent's thread on the Agents tab: back to the list, its name and latest status, its messages
// (read from T3 Code through the dev server, /__lalala/t3/thread) and a line to send it a message.
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";

import { StreamerText } from "../streamerMode";
import { formatClock } from "./chatModel";
import { type FleetRun, runTime } from "./fleets";
import { Icon } from "./Icon";
import { LinkedText } from "./LinkedText";

type ThreadRow = {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly at: string | null;
  readonly streaming: boolean;
};
type Thread = { readonly id: string; readonly title: string | null; readonly rows: ReadonlyArray<ThreadRow> };

// While open, the thread is read again this often (and at once when the agent's status changes).
const REFRESH_MS = 4_000;

const STATE_WORD: Record<FleetRun["state"], string> = {
  run: "working",
  ask: "needs you",
  wait: "queued",
  done: "done",
  fail: "failed",
};

export function AgentThread({
  id,
  run,
  now,
  isBrain,
  onBack,
}: {
  readonly id: string;
  /** The agent as the list shows it; null when the list doesn't have it (any more). */
  readonly run: FleetRun | null;
  readonly now: number;
  /** lalala's own thread: read here, written to from the chat. */
  readonly isBrain: boolean;
  readonly onBack: () => void;
}) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const atEndRef = useRef(true);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const response = await fetch(`/__lalala/t3/thread?id=${encodeURIComponent(id)}`, { cache: "no-store", signal });
        const body = (await response.json()) as Thread & { error?: string };
        if (!response.ok) throw new Error(body.error ?? "Couldn't read this agent's thread");
        setThread(body);
        setProblem(null);
      } catch (error) {
        if (signal?.aborted) return;
        setProblem(error instanceof Error ? error.message : String(error));
      }
    },
    [id],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the agent's thread from the dev server while it is open (network + a browser timer)
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(controller.signal);
    }, REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [load, run?.state, run?.step]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the newest message in view unless the user scrolled up (DOM)
  useEffect(() => {
    const list = listRef.current;
    if (list && atEndRef.current) list.scrollTop = list.scrollHeight;
  }, [thread]);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (text === "" || sending) return;
    setSending(true);
    try {
      const response = await fetch("/__lalala/t3/thread/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ threadId: id, text }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Couldn't send");
      }
      setDraft("");
      atEndRef.current = true;
      await load();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  };

  const title = thread?.title ?? run?.title ?? "Agent";
  return (
    <section className="v3-thread" data-v3-thread={id}>
      <header className="v3-thread-head">
        <button
          type="button"
          className="v3-thread-back"
          data-v3-thread-back=""
          onClick={onBack}
          aria-label="Back to the agents"
          title="Back to the agents"
        >
          <Icon name="arrow-left" />
        </button>
        <div className="v3-thread-title">
          <p>
            <StreamerText text={title} />
          </p>
          {run !== null ? (
            <small data-v3-thread-status="">
              <i className="v3-st" data-st={run.state} />
              {STATE_WORD[run.state]}
              {run.step ? ` · ${run.step}` : ""}
              {` · ${runTime(run, now)}`}
            </small>
          ) : null}
        </div>
        {run?.link ? (
          <a className="v3-thread-open" href={run.link} target="_blank" rel="noopener" title="Open in T3 Code" aria-label="Open in T3 Code">
            <Icon name="arrow-up-right" />
          </a>
        ) : null}
      </header>
      <div
        className="v3-thread-list"
        ref={listRef}
        data-v3-thread-list=""
        onScroll={(event) => {
          const list = event.currentTarget;
          atEndRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
        }}
      >
        {thread === null && problem === null ? <p className="v3-thread-note">Loading…</p> : null}
        {thread !== null && thread.rows.length === 0 ? <p className="v3-thread-note">No messages yet.</p> : null}
        {thread?.rows.map((row) => (
          <div key={row.id} className="v3-thread-msg" data-role={row.role} data-v3-thread-msg={row.role}>
            <p>
              <LinkedText text={row.text} />
            </p>
            <span className="v3-meta">{row.at ? formatClock(Date.parse(row.at)) : ""}</span>
          </div>
        ))}
        {problem !== null ? <p className="v3-problem" data-v3-thread-problem="">{problem}</p> : null}
      </div>
      {isBrain ? null : (
        <form className="v3-thread-send" onSubmit={(event) => void send(event)}>
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Message this agent"
            aria-label="Message this agent"
            data-v3-thread-input=""
          />
          <button type="submit" disabled={draft.trim() === "" || sending} aria-label="Send" title="Send" data-v3-thread-send="">
            <Icon name="arrow-up" />
          </button>
        </form>
      )}
    </section>
  );
}
