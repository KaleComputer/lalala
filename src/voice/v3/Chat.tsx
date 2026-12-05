import { type DragEvent, lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { ChatAttachmentRef } from "../../t3/contracts";
import type { BridgeState } from "../../t3/bridge";
import type { AgentRun } from "../agents/model";
import { StreamerText } from "../streamerMode";
import type { VoiceFileRef } from "../VoiceInput";
import { type ChatEntry, chatEntries, formatClock, WINDOW, WINDOW_STEP } from "./chatModel";
import { useChatPending } from "./chatOutbox";
import { type AddFiles, Composer } from "./Composer";
import { Icon } from "./Icon";
import { showAgent, showCard, useCalls, useFrameBridge, useSince } from "./stores";

const SecretAskCard = lazy(() => import("./SecretAskCard"));
const Lightbox = lazy(() => import("./Lightbox"));

const selectRows = (state: BridgeState) => state.rows;
const selectAgents = (state: BridgeState) => state.agents;
const selectAsks = (state: BridgeState) => state.asks;

// One shared 1-second timer across all running AgentLine rows (0 timers when idle).
let tickNow = Date.now();
let tickTimer = 0;
const tickListeners = new Set<() => void>();
const subscribeTick = (listener: () => void) => {
  tickListeners.add(listener);
  if (tickTimer === 0) {
    tickNow = Date.now();
    tickTimer = window.setInterval(() => {
      tickNow = Date.now();
      for (const fn of tickListeners) fn();
    }, 1_000);
  }
  return () => {
    tickListeners.delete(listener);
    if (tickListeners.size === 0 && tickTimer !== 0) {
      window.clearInterval(tickTimer);
      tickTimer = 0;
    }
  };
};
const noopSubscribe = () => () => {};
const getTickNow = () => tickNow;
const useSecondTick = (enabled: boolean) =>
  useSyncExternalStore(enabled ? subscribeTick : noopSubscribe, getTickNow, getTickNow);

const formatElapsed = (startedAt: string, endMs: number): string => {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start) || !Number.isFinite(endMs)) return "0s";
  const totalSec = Math.max(0, Math.floor((endMs - start) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return `${mins}m ${String(secs).padStart(2, "0")}s`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${String(mins % 60).padStart(2, "0")}m`;
};

const clock = formatClock;
// Near the bottom (px): new messages keep the list at its end; further up, the user is reading.
const STICK_PX = 120;
// Near the top (px): the list draws older messages.
const OLDER_PX = 400;

/**
 * v3's one chat with the brain thread: the brain's replies as bare text under its name, the user's
 * words on plates, a tappable line for each card and agent, the calls as lines, and the composer.
 * The list draws about 60 entries at once; scrolling up draws older ones.
 */
export function Chat({
  brainThreadId,
  compacting,
  heldMessage,
  onSendWords,
  onRetryHeld,
}: {
  readonly brainThreadId: string | null;
  readonly compacting: boolean;
  readonly heldMessage: string | null;
  readonly onSendWords: (
    text: string,
    images: ReadonlyArray<File>,
    files: ReadonlyArray<VoiceFileRef>,
  ) => boolean;
  readonly onRetryHeld: () => void;
}) {
  const rows = useFrameBridge(selectRows);
  const agents = useFrameBridge(selectAgents);
  const asks = useFrameBridge(selectAsks);
  const held = useChatPending();
  const calls = useCalls();
  const since = useSince();
  const heldLong = held.length > 0 && heldMessage !== null;
  const entries = useMemo(
    () =>
      chatEntries({
        rows,
        held,
        heldLong,
        agents,
        calls,
        compacting,
        lastSeenAt: since,
        now: Date.now(),
      }),
    [rows, held, heldLong, agents, calls, compacting, since],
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

  const bindAddRef = useCallback((add: AddFiles | null) => {
    addRef.current = add;
  }, []);
  const closeLightbox = useCallback(() => setLightbox(null), []);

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
          {entries.length === 0 ? <Empty connected={brainThreadId !== null} /> : null}
          {visible.map((entry) => (
            <Entry key={entry.id} entry={entry} onOpen={setLightbox} />
          ))}
          {asks.length > 0 ? (
            <Suspense fallback={null}>
              {asks.map((ask) => (
                <SecretAskCard key={ask.turnItemId} ask={ask} />
              ))}
            </Suspense>
          ) : null}
        </div>
      </div>
      <div className="v3-col v3-bottom">
        {heldLong ? (
          <div className="v3-held" role="status" data-v3-held="" data-cut="">
            <Icon name="triangle-alert" />
            <span>{heldMessage}</span>
            <button type="button" onClick={onRetryHeld}>
              Retry
            </button>
          </div>
        ) : null}
        <Composer onSend={onSendWords} canUpload addRef={bindAddRef} />
      </div>
      {lightbox !== null ? (
        <Suspense fallback={null}>
          <Lightbox attachment={lightbox} onClose={closeLightbox} />
        </Suspense>
      ) : null}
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
  const running = agent.status === "running" || agent.status === "waiting";
  const now = useSecondTick(running);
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
