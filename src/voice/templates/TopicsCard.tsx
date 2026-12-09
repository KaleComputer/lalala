import { useEffect, useState } from "react";

import { useBridge } from "../../t3/bridge";
import { useCardState } from "../extras/cardState";
import { GROUP_LABEL, type Topic, type TopicGroup, groupOf, topicView } from "../topics/model";
import { changeTopics, useTopics } from "../topics/store";
import { dispatchTemplatePrompt, logTemplateEvent, type TemplateInstance } from "./registry";
import "./topicsCard.css";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "just now", "4m ago", "2h ago", "2d ago". */
function ago(iso: string, now: number): string {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < MINUTE) return "just now";
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m ago`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h ago`;
  return `${Math.floor(ms / DAY)}d ago`;
}
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const day = (iso: string) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
const pad = (n: number) => String(n).padStart(2, "0");

const SECTION: Readonly<Record<TopicGroup, string>> = {
  you: "Needs you",
  new: "New update",
  working: "Working",
  quiet: "Quiet · forgotten?",
  open: "Open",
};

/** The minute, so "4m ago" moves on while the card is open. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** A linked thread's title and where it opens in T3 Code. */
function useThreads(ids: ReadonlyArray<string>) {
  const agents = useBridge((state) => state.agents);
  const environmentId = useBridge((state) => state.shell?.environmentId ?? null);
  const origin = globalThis.__lalalaAdapters?.harness?.origin?.() ?? null;
  return ids.map((id) => {
    const agent = agents.find((entry) => entry.id === id);
    const link =
      agent?.link ?? (origin && environmentId ? `${origin}/${environmentId}/${encodeURIComponent(id)}` : null);
    return { id, title: agent?.title || `Thread ${id.slice(0, 8)}`, link };
  });
}

function Badge(props: { readonly topic: Topic; readonly group: TopicGroup; readonly now: number }) {
  const { topic, group, now } = props;
  if (topic.state === "done") return <span data-topic-badge="done">✓ Done</span>;
  if (topic.state === "dropped") return <span data-topic-badge="dropped">Dropped</span>;
  switch (group) {
    case "you":
      return <span data-topic-badge="you">◆ You</span>;
    case "new":
      return <span data-topic-badge="new">● New</span>;
    case "working":
      return <span data-topic-badge="working">⟳ {topic.state === "waiting" ? "Waiting" : "Worker"}</span>;
    case "quiet":
      return (
        <span data-topic-badge="quiet">! Quiet {Math.max(1, Math.floor((now - Date.parse(topic.mentionedAt)) / DAY))}d</span>
      );
    case "open":
      return <span data-topic-badge="open">Open</span>;
  }
}

function TopicRow(props: {
  readonly cardId: string;
  readonly topic: Topic;
  readonly group: TopicGroup;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly now: number;
}) {
  const { cardId, topic, group, open, onToggle, now } = props;
  const threads = useThreads(open ? topic.threads : []);
  const closed = topic.state === "done" || topic.state === "dropped";
  const [status, setStatus] = useState<string | null>(null);
  const ask = async () => {
    const result = await dispatchTemplatePrompt(`what about ${topic.n}`, {
      cardId,
      template: "topics",
      action: "ask",
      data: { topic: topic.id },
    });
    setStatus(result.ok ? null : result.message);
  };
  const close = (how: "done" | "drop") => {
    logTemplateEvent(cardId, `topics.${how}`, { topic: topic.id });
    void changeTopics(how === "done" ? { done: topic.id } : { drop: topic.id });
  };
  const sub = group === "new" && topic.history.at(-1)?.kind === "result" ? topic.history.at(-1)!.text.split(":")[0] : null;
  return (
    <li data-topic-row={group} data-open={open ? "" : undefined} data-closed={closed ? topic.state : undefined}>
      <button type="button" data-topic-head="" aria-expanded={open} onClick={onToggle}>
        <span data-topic-n="">{pad(topic.n)}</span>
        <span data-topic-main="">
          <span data-topic-title="">{topic.title}</span>
          {topic.summary ? <span data-topic-summary="">{topic.summary}</span> : null}
        </span>
        <span data-topic-side="">
          <Badge topic={topic} group={group} now={now} />
          <span data-topic-ago="">
            {sub ? `${sub} · ` : ""}
            {ago(topic.updatedAt, now)}
          </span>
        </span>
      </button>
      {open ? (
        <div data-topic-detail="">
          <dl>
            {topic.waitingOn ? (
              <>
                <dt>Waiting on</dt>
                <dd>{topic.waitingOn}</dd>
              </>
            ) : null}
            {threads.length > 0 ? (
              <>
                <dt>Threads</dt>
                <dd data-topic-threads="">
                  {threads.map((thread, index) => (
                    <span key={thread.id}>
                      {index > 0 ? " · " : ""}
                      {thread.link ? (
                        <a href={thread.link} target="_blank" rel="noreferrer">
                          {thread.title}
                        </a>
                      ) : (
                        thread.title
                      )}
                    </span>
                  ))}
                </dd>
              </>
            ) : null}
            {topic.context ? (
              <>
                <dt>Context</dt>
                <dd>{topic.context}</dd>
              </>
            ) : null}
            {topic.history.length > 0 ? (
              <>
                <dt>Changes</dt>
                <dd data-topic-changes="">
                  {topic.history
                    .slice(-4)
                    .toReversed()
                    .map((entry, index) => (
                      <span key={`${entry.at}-${index}`}>
                        {clock(entry.at)} {entry.text}
                      </span>
                    ))}
                </dd>
              </>
            ) : null}
          </dl>
          <div data-topic-actions="">
            <button type="button" data-topic-btn="ask" onClick={() => void ask()}>
              Ask
            </button>
            {closed ? null : (
              <>
                <button type="button" data-topic-btn="done" onClick={() => close("done")}>
                  Done
                </button>
                <button type="button" data-topic-btn="drop" onClick={() => close("drop")}>
                  Drop
                </button>
              </>
            )}
          </div>
          {status ? <div data-topic-status="">{status}</div> : null}
        </div>
      ) : null}
    </li>
  );
}

const isString = (value: unknown): value is string | null => value === null || typeof value === "string";
const isBool = (value: unknown): value is boolean => typeof value === "boolean";

/** The Topics card (mockup 2, docs/topics/topics-card.png): fed straight from the topics store, no data file. */
export function TopicsTemplateCard(props: { readonly instance: TemplateInstance }) {
  const { id: cardId } = props.instance;
  const store = useTopics();
  const now = useNow();
  const [expanded, setExpanded] = useCardState<string | null>(cardId, "open", null, isString);
  const [foldOpen, setFoldOpen] = useCardState<boolean>(cardId, "fold", false, isBool);
  const view = topicView(store, new Date(now));
  const counts: ReadonlyArray<[TopicGroup, string]> = [
    ["you", "needs you"],
    ["new", "new"],
    ["working", "working"],
    ["quiet", "quiet"],
  ];
  return (
    <div data-lalala-tpl="topics" data-topics="">
      <div data-topics-meta="">
        <span data-topics-counts="">
          {counts
            .filter(([group]) => view.counts[group] > 0)
            .map(([group, label]) => (
              <span key={group} data-topics-count={group}>
                {view.counts[group]} {label}
              </span>
            ))}
        </span>
        <span data-topics-updated="">
          {view.open} open{view.updatedAt ? ` · updated ${clock(view.updatedAt)}` : ""}
        </span>
      </div>
      {view.groups.length === 0 ? (
        <p data-topics-empty="">
          Nothing in play. Everything you bring up in a call shows here with a number: say “what about 3”.
        </p>
      ) : (
        view.groups.map(({ group, topics }) => (
          <section key={group} data-topics-group={group} aria-label={GROUP_LABEL[group]}>
            <h3 data-topics-label="">{SECTION[group]}</h3>
            <ul>
              {topics.map((topic) => (
                <TopicRow
                  key={topic.id}
                  cardId={cardId}
                  topic={topic}
                  group={groupOf(topic, new Date(now))}
                  open={expanded === topic.id}
                  onToggle={() => setExpanded(expanded === topic.id ? null : topic.id)}
                  now={now}
                />
              ))}
            </ul>
          </section>
        ))
      )}
      <div data-topics-fold="" data-open={foldOpen ? "" : undefined}>
        <button type="button" data-topics-fold-head="" aria-expanded={foldOpen} onClick={() => setFoldOpen(!foldOpen)}>
          <span>✓ Done · {view.fold.length}</span>
          <span aria-hidden="true">{foldOpen ? "▴" : "▾"}</span>
        </button>
        {foldOpen && view.fold.length > 0 ? (
          <ul>
            {view.fold.map((topic) => (
              <li key={topic.id} data-closed={topic.state}>
                <span data-topic-title="">{topic.title}</span>
                <span data-topic-ago="">
                  {topic.state === "dropped" ? "dropped" : "done"} {day(topic.closedAt ?? topic.archivedAt!)}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
