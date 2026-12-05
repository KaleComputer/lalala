import { type DragEvent, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { ChatAttachmentRef } from "../../t3/contracts";
import type { BridgeState, SecretAsk } from "../../t3/bridge";
import { useAnswerVoiceSecret } from "../../state/voiceSecretRequests";
import { formatElapsed, type AgentRun } from "../agents/model";
import { StreamerText } from "../streamerMode";
import type { VoiceEngine } from "../voiceEngine";
import { useHeldWords } from "../voiceOutbox";
import { type ChatEntry, chatEntries, WINDOW, WINDOW_STEP } from "./chatModel";
import { type AddFiles, Composer } from "./Composer";
import { Icon } from "./Icon";
import { showAgent, showCard, useCalls, useFrameBridge, useSince } from "./stores";

const selectRows = (state: BridgeState) => state.rows;
const selectAgents = (state: BridgeState) => state.agents;
const selectAsks = (state: BridgeState) => state.asks;

const clock = (at: number) =>
  at > 0 ? new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) : "";
// Near the bottom (px): new messages keep the list at its end; further up, the user is reading.
const STICK_PX = 120;
// Near the top (px): the list draws older messages.
const OLDER_PX = 400;

/**
 * v3's one chat with the brain thread: the brain's replies as bare text under its name, the user's
 * words on plates, a tappable line for each card and agent, the calls as lines, and the composer.
 * The list draws about 60 entries at once; scrolling up draws older ones.
 */
export function Chat({ engine }: { readonly engine: VoiceEngine | null }) {
  const rows = useFrameBridge(selectRows);
  const agents = useFrameBridge(selectAgents);
  const asks = useFrameBridge(selectAsks);
  const held = useHeldWords();
  const calls = useCalls();
  const since = useSince();
  const heldLong = engine !== null && engine.bar.held !== null && engine.bar.message !== null;
  const entries = useMemo(
    () =>
      chatEntries({
        rows,
        held,
        heldLong,
        agents,
        calls,
        compacting: engine?.compacting ?? false,
        lastSeenAt: since,
        now: Date.now(),
      }),
    [rows, held, heldLong, agents, calls, engine?.compacting, since],
  );

  const [shown, setShown] = useState(WINDOW);
  const visible = entries.length > shown ? entries.slice(entries.length - shown) : entries;
  const listRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  // Before drawing older entries, where the list was, so the view stays on what the user read.
  const anchorRef = useRef<{ readonly height: number; readonly top: number } | null>(null);
  const [lightbox, setLightbox] = useState<ChatAttachmentRef | null>(null);
  const [dropping, setDropping] = useState(false);
  const addRef = useRef<AddFiles | null>(null);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const anchor = anchorRef.current;
    if (anchor !== null) {
      anchorRef.current = null;
      list.scrollTop = anchor.top + (list.scrollHeight - anchor.height);
      return;
    }
    if (atBottomRef.current) list.scrollTop = list.scrollHeight;
  }, [visible]);

  // The keyboard or a growing composer shrinks the list: its end stays in view if it was.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the list's own size (a ResizeObserver), which the browser sets
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const observer = new ResizeObserver(() => {
      if (atBottomRef.current) list.scrollTop = list.scrollHeight;
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  const onScroll = () => {
    const list = listRef.current;
    if (!list) return;
    atBottomRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < STICK_PX;
    if (list.scrollTop < OLDER_PX && shown < entries.length && anchorRef.current === null) {
      anchorRef.current = { height: list.scrollHeight, top: list.scrollTop };
      setShown((current) => Math.min(entries.length, current + WINDOW_STEP));
    } else if (atBottomRef.current && shown > WINDOW) {
      // Back at the end: the list draws only its last window again.
      setShown(WINDOW);
    }
  };

  const hasFiles = (event: DragEvent) => [...event.dataTransfer.types].includes("Files");

  return (
    <section
      className="v3-chat"
      data-v3-chat=""
      data-dropping={dropping ? "" : undefined}
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDropping(false);
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setDropping(false);
        addRef.current?.([...event.dataTransfer.files]);
      }}
    >
      <div className="v3-list" ref={listRef} onScroll={onScroll} data-v3-list="">
        <div className="v3-col v3-msgs">
          {entries.length === 0 ? <Empty connected={engine?.brainThreadId != null} /> : null}
          {visible.map((entry) => (
            <Entry key={entry.id} entry={entry} onOpen={setLightbox} />
          ))}
          {asks.map((ask) => (
            <SecretAskCard key={ask.turnItemId} ask={ask} />
          ))}
        </div>
      </div>
      <div className="v3-col v3-bottom">
        {engine !== null && engine.bar.held !== null && engine.bar.message !== null ? (
          <div className="v3-held" role="status" data-v3-held="" data-cut="">
            <Icon name="triangle-alert" />
            <span>{engine.bar.message}</span>
            <button type="button" onClick={engine.retryHeld}>
              Retry
            </button>
          </div>
        ) : null}
        <Composer
          onSend={(text, images, files) => engine?.sendWords(text, images, files) ?? false}
          canUpload
          addRef={(add) => {
            addRef.current = add;
          }}
        />
      </div>
      {lightbox !== null ? <Lightbox attachment={lightbox} onClose={() => setLightbox(null)} /> : null}
    </section>
  );
}

function Empty({ connected }: { readonly connected: boolean }) {
  return (
    <div className="v3-empty" data-v3-empty="">
      <b>LALALA</b>
      <p>{connected ? "One chat. Ask for anything." : "Not connected to T3 Code yet. Settings, Connection."}</p>
    </div>
  );
}

const Entry = memo(function Entry({
  entry,
  onOpen,
}: {
  readonly entry: ChatEntry;
  readonly onOpen: (attachment: ChatAttachmentRef) => void;
}) {
  switch (entry.kind) {
    case "user":
      return <UserMessage entry={entry} onOpen={onOpen} />;
    case "assistant":
      return <AssistantMessage entry={entry} />;
    case "agent":
      return <AgentLine agent={entry.agent} />;
    case "result":
      return (
        <div className="v3-ref v3-ref-result" data-cut="" data-v3-ref="result" data-outcome={entry.outcome ?? undefined}>
          <i className="v3-dot" />
          <b>{entry.label}</b>
          <span>
            <StreamerText text={entry.text} />
          </span>
          <time>{clock(entry.at)}</time>
        </div>
      );
    case "call":
      return (
        <div className="v3-divider v3-callrec" data-v3-divider="call">
          <span>
            <Icon name="phone" /> Call · {clock(entry.at)} · {entry.minutes} min · {entry.turns}{" "}
            {entry.turns === 1 ? "turn" : "turns"}
          </span>
        </div>
      );
    case "compaction":
      return (
        <div className="v3-divider v3-compaction" data-v3-divider="compaction" data-running={entry.running ? "" : undefined}>
          <span>{entry.running ? "Compacting chat" : "Chat compacted · keeps a summary"}</span>
        </div>
      );
    case "since":
      return (
        <div className="v3-divider v3-since" data-v3-divider="since">
          <span>New since you left</span>
        </div>
      );
    case "day":
      return (
        <div className="v3-divider" data-v3-divider="day">
          <span>{entry.label}</span>
        </div>
      );
  }
});

/** Pictures in boxes of known size, so nothing jumps; files as named lines. */
function Attachments({
  attachments,
  local,
  onOpen,
}: {
  readonly attachments: ReadonlyArray<ChatAttachmentRef>;
  readonly local: ReadonlyArray<File>;
  readonly onOpen: (attachment: ChatAttachmentRef) => void;
}) {
  const [localUrls, setLocalUrls] = useState<ReadonlyArray<string>>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- object URLs for the outbox's pictures (browser resources), freed when they go
  useEffect(() => {
    const urls = local.map((file) => URL.createObjectURL(file));
    setLocalUrls(urls);
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [local]);
  const images = attachments.filter((attachment) => attachment.type === "image" || attachment.mimeType.startsWith("image/"));
  const files = attachments.filter((attachment) => !images.includes(attachment));
  const pictures = [
    ...images.map((image) => ({ key: image.id, url: image.url, open: () => onOpen(image) })),
    ...localUrls.map((url) => ({
      key: url,
      url,
      open: () => onOpen({ id: url, type: "image" as const, name: "picture", mimeType: "image/*", sizeBytes: 0, url }),
    })),
  ];
  return (
    <>
      {pictures.length > 0 ? (
        <div className="v3-pics" data-count={Math.min(pictures.length, 2)}>
          {pictures.map((picture) => (
            <button key={picture.key} type="button" className="v3-pic" data-v3-thumb="" onClick={picture.open}>
              <img src={picture.url} alt="" loading="lazy" decoding="async" />
            </button>
          ))}
        </div>
      ) : null}
      {files.map((file) => (
        <a key={file.id} className="v3-file" href={file.url} target="_blank" rel="noreferrer" data-v3-file="">
          <Icon name="file-text" />
          <span>{file.name}</span>
        </a>
      ))}
    </>
  );
}

function UserMessage({
  entry,
  onOpen,
}: {
  readonly entry: Extract<ChatEntry, { kind: "user" }>;
  readonly onOpen: (attachment: ChatAttachmentRef) => void;
}) {
  const pictures = entry.attachments.length > 0 || (entry.localImages?.length ?? 0) > 0;
  return (
    <div className="v3-m v3-me" data-v3-message="user" data-pending={entry.pending ?? undefined}>
      <div className="v3-plate" data-cut="" data-pics={pictures ? "" : undefined}>
        {pictures ? <Attachments attachments={entry.attachments} local={entry.localImages ?? []} onOpen={onOpen} /> : null}
        {entry.text !== "" ? (
          <p>
            <StreamerText text={entry.text} />
          </p>
        ) : null}
      </div>
      <span className="v3-meta">
        {entry.pending === "sending" ? "Sending" : entry.pending === "held" ? "Not sent yet" : clock(entry.at)}
      </span>
    </div>
  );
}

function AssistantMessage({ entry }: { readonly entry: Extract<ChatEntry, { kind: "assistant" }> }) {
  return (
    <div className="v3-m v3-ai" data-v3-message="assistant" data-streaming={entry.streaming ? "" : undefined}>
      <div className="v3-who">
        LALALA <span className="v3-meta">{clock(entry.at)}</span>
      </div>
      {entry.text !== "" ? (
        <p>
          <StreamerText text={entry.text} />
          {entry.streaming ? <span className="v3-caret" aria-hidden="true" /> : null}
        </p>
      ) : null}
      {entry.cards.map((card) => (
        <button
          key={card.id}
          type="button"
          className="v3-ref v3-ref-card"
          data-cut=""
          data-v3-ref="card"
          onClick={() => showCard(card.id)}
        >
          <i className="v3-dot" />
          <b>Card</b>
          <span>{card.title}</span>
          <i className="v3-go">
            Open<em> on canvas</em>
          </i>
          <Icon name="arrow-up-right" />
        </button>
      ))}
    </div>
  );
}

function AgentLine({ agent }: { readonly agent: AgentRun }) {
  const [now, setNow] = useState(Date.now);
  const running = agent.status === "running" || agent.status === "waiting";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a running agent's clock ticks once a second (a browser timer)
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [running]);
  const time = running ? formatElapsed(agent.startedAt, now) : agent.status === "completed" ? "done" : agent.status;
  return (
    <button
      type="button"
      className="v3-ref v3-ref-agent"
      data-cut=""
      data-v3-ref="agent"
      data-status={agent.status}
      onClick={() => showAgent(agent.id)}
    >
      <i className="v3-dot" />
      <b>Agent</b>
      <span>
        <StreamerText text={agent.step ? `${agent.title} · ${agent.step}` : agent.title} />
      </span>
      <time>{time}</time>
      <Icon name="chevron-right" />
    </button>
  );
}

/** A secret an agent asks for: the one yellow "needs you" in the chat. The value goes to T3 only. */
function SecretAskCard({ ask }: { readonly ask: SecretAsk }) {
  const answer = useAnswerVoiceSecret();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const thread = { key: ask.turnItemId, environmentId: "standalone", threadId: ask.threadId, title: ask.thread };
  const send = async (decline: boolean) => {
    setBusy(true);
    setProblem(null);
    const failed = await answer(thread, ask, decline ? { type: "decline" } : { type: "save", secret: value });
    setBusy(false);
    if (failed !== null) setProblem(failed);
    else setValue("");
  };
  return (
    <form
      className="v3-ask"
      data-cut=""
      data-v3-ask=""
      onSubmit={(event) => {
        event.preventDefault();
        if (value !== "") void send(false);
      }}
    >
      <div className="v3-ask-head">
        <Icon name="key-round" />
        <b>Needs you</b>
        <span>{ask.thread}</span>
      </div>
      <p className="v3-ask-label">{ask.label}</p>
      {ask.reason ? <p className="v3-ask-reason">{ask.reason}</p> : null}
      <div className="v3-ask-row">
        <input
          type="password"
          autoComplete="off"
          value={value}
          placeholder={ask.placeholder ?? "Paste it here"}
          aria-label={ask.label}
          onChange={(event) => setValue(event.target.value)}
        />
        <button type="submit" disabled={busy || value === ""}>
          Save
        </button>
        <button type="button" className="v3-ask-decline" disabled={busy} onClick={() => void send(true)}>
          Decline
        </button>
      </div>
      {problem !== null ? <p className="v3-problem">{problem}</p> : null}
    </form>
  );
}

function Lightbox({ attachment, onClose }: { readonly attachment: ChatAttachmentRef; readonly onClose: () => void }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape closes it (a document listener)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="v3-lightbox" role="dialog" aria-label="Picture" data-v3-lightbox="" onClick={onClose}>
      <img src={attachment.url} alt="" />
      <button type="button" aria-label="Close" data-cut="" onClick={onClose}>
        <Icon name="x" />
      </button>
    </div>
  );
}
