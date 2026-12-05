import {
  type DragEvent,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import type { ChatAttachmentRef } from "../../t3/contracts";
import type { BridgeState } from "../../t3/bridge";
import type { AgentRun } from "../agents/model";
import { isAudioPath } from "../audioTags";
import { StreamerText } from "../streamerMode";
import type { VoiceFileRef } from "../VoiceInput";
import { AudioList } from "./AudioPlayer";
import { type ChatEntry, chatEntries, formatClock } from "./chatModel";
import { useChatPending } from "./chatOutbox";
import { type AddFiles, Composer } from "./Composer";
import { Icon } from "./Icon";
import { chatThumbUrl, findLocalFallbackUrl, retainLocalImageUrl, warmImageUrl } from "./imageCache";
import Lightbox from "./Lightbox";
import { openTab, showAgent, showCard, useCalls, useFrameBridge, useSince } from "./stores";
import {
  buildOffsets,
  computeRange,
  OVERSCAN_PX,
  patchOffsetsFrom,
  rangeCoversViewport,
  type VirtualRange,
} from "./virtualList";

const SecretAskCard = lazy(() => import("./SecretAskCard"));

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
type VersionedRange = VirtualRange & { readonly version: number };
const EMPTY_RANGE: VersionedRange = { start: 0, end: 0, topPad: 0, bottomPad: 0, totalHeight: 0, version: -1 };

/**
 * v3's one chat with the brain thread: the brain's replies as bare text under its name, the user's
 * words on plates, a tappable line for each card and agent, the calls as lines, and the composer.
 * Virtualized with variable-height measurement + scroll anchoring so histories of any length keep
 * a small, constant DOM and scroll smoothly at 60fps.
 */
export const Chat = memo(function Chat({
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
  const runningAgents = useMemo(() => agents.filter((agent) => agent.status === "running"), [agents]);
  const liveAgent = runningAgents[0] ?? null;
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

  const listRef = useRef<HTMLDivElement>(null);
  const msgsRef = useRef<HTMLDivElement>(null);
  const topSpacerRef = useRef<HTMLDivElement>(null);
  const bottomSpacerRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const heightsRef = useRef(new Map<string, number>());
  const offsetsRef = useRef<Float64Array>(new Float64Array(1));
  const viewportRef = useRef({
    width: typeof window !== "undefined" ? window.innerWidth : 393,
    height: typeof window !== "undefined" ? Math.max(320, window.innerHeight - 180) : 670,
  });
  const scrollRafRef = useRef(0);
  const prevEntriesRef = useRef<ReadonlyArray<ChatEntry>>(entries);

  const offsetsVersionRef = useRef(0);
  const [range, setRange] = useState<VersionedRange>(EMPTY_RANGE);
  const rangeRef = useRef<VirtualRange>(EMPTY_RANGE);
  const [lightbox, setLightbox] = useState<ChatAttachmentRef | null>(null);
  const [dropping, setDropping] = useState(false);
  const addRef = useRef<AddFiles | null>(null);

  // Detect fast-path streaming update: only the last streaming assistant entry changed while pinned at bottom.
  const prevEntries = prevEntriesRef.current;
  const lastEntry = entries.length > 0 ? entries[entries.length - 1] : undefined;
  const prevLast = prevEntries.length > 0 ? prevEntries[prevEntries.length - 1] : undefined;
  const streamingTailOnly =
    entries !== prevEntries &&
    entries.length === prevEntries.length &&
    entries.length > 0 &&
    atBottomRef.current &&
    lastEntry !== undefined &&
    prevLast !== undefined &&
    lastEntry.id === prevLast.id &&
    lastEntry.kind === "assistant" &&
    lastEntry.streaming &&
    rangeRef.current.end === entries.length;

  // Rebuild cumulative height offsets only when entries change (skipped on tail-only streaming and scroll).
  useMemo(() => {
    const n = entries.length;
    if (n === 0) {
      offsetsRef.current = new Float64Array(1);
      offsetsVersionRef.current += 1;
      return;
    }
    if (streamingTailOnly) return;
    const vp = viewportRef.current;
    const gap = vp.width >= 900 ? 26 : 22;
    offsetsRef.current = buildOffsets(entries, heightsRef.current, vp.width, gap, offsetsRef.current);
    offsetsVersionRef.current += 1;
  }, [entries, streamingTailOnly]);

  const currentVersion = offsetsVersionRef.current;
  const sliceRange: VirtualRange =
    entries.length === 0
      ? EMPTY_RANGE
      : streamingTailOnly
        ? rangeRef.current
        : range.version === currentVersion && range.end <= entries.length
          ? range
          : computeRange(
              offsetsRef.current,
              atBottomRef.current
                ? Math.max(0, offsetsRef.current[entries.length]! - viewportRef.current.height)
                : (listRef.current?.scrollTop ?? 0),
              viewportRef.current.height,
              OVERSCAN_PX,
            );

  // Sync ref and measure mounted rows after commit (skipped on tail-only streaming frames to avoid forced reflow).
  useLayoutEffect(() => {
    prevEntriesRef.current = entries;
    rangeRef.current = sliceRange;
    const list = listRef.current;
    const msgs = msgsRef.current;
    if (!list || !msgs) return;

    if (streamingTailOnly) {
      // ResizeObserver on msgsRef pins scroll to bottom cleanly whenever text wraps onto a new line.
      return;
    }

    const n = entries.length;
    if (n === 0) return;

    const heights = heightsRef.current;
    const offsets = offsetsRef.current;
    const scrollTop = list.scrollTop;
    let firstChanged = n;
    let deltaAbove = 0;

    for (let node = msgs.firstElementChild; node !== null; node = node.nextElementSibling) {
      const idxAttr = (node as HTMLElement).dataset.v3Idx;
      if (idxAttr === undefined) continue;
      const idx = Number(idxAttr);
      const entry = entries[idx];
      if (!entry) continue;
      // Skip DOM layout read for static rows already measured at this viewport width.
      const prevMeasured = heights.get(entry.id);
      if (prevMeasured !== undefined && !(entry.kind === "assistant" && entry.streaming)) continue;
      const actual = (node as HTMLElement).offsetHeight;
      if (actual <= 0) continue;
      const prev = prevMeasured ?? (offsets[idx + 1]! - offsets[idx]!);
      const diff = actual - prev;
      if (Math.abs(diff) >= 0.5) {
        heights.set(entry.id, actual);
        if (idx < firstChanged) firstChanged = idx;
        if (!atBottomRef.current && offsets[idx]! < scrollTop) {
          deltaAbove += diff;
        }
      } else if (prevMeasured === undefined) {
        heights.set(entry.id, actual);
      }
    }

    if (firstChanged < n) {
      const vp = viewportRef.current;
      const gap = vp.width >= 900 ? 26 : 22;
      patchOffsetsFrom(offsets, entries, heights, vp.width, gap, firstChanged);
      const total = offsets[n]!;
      const nextTop = Math.round(offsets[sliceRange.start]!);
      const nextBottom = Math.round(Math.max(0, total - offsets[sliceRange.end]!));
      if (topSpacerRef.current) topSpacerRef.current.style.height = `${nextTop}px`;
      if (bottomSpacerRef.current) bottomSpacerRef.current.style.height = `${nextBottom}px`;
      rangeRef.current = {
        start: sliceRange.start,
        end: sliceRange.end,
        topPad: nextTop,
        bottomPad: nextBottom,
        totalHeight: Math.round(total),
      };
      if (atBottomRef.current) {
        list.scrollTop = list.scrollHeight;
      } else if (deltaAbove !== 0) {
        list.scrollTop = Math.max(0, scrollTop + deltaAbove);
      }
    } else if (atBottomRef.current) {
      const gapToEnd = list.scrollHeight - list.scrollTop - list.clientHeight;
      if (gapToEnd > 1) list.scrollTop = list.scrollHeight;
    }
  }, [entries, sliceRange.start, sliceRange.end, streamingTailOnly]);

  // Keep viewport metrics fresh, clear cached heights on width change, and follow bottom on composer/stream growth.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows list & content size via ResizeObserver (outside React)
  useEffect(() => {
    const list = listRef.current;
    const msgs = msgsRef.current;
    if (!list || !msgs) return;

    const updateViewport = () => {
      const w = list.clientWidth || window.innerWidth;
      const h = list.clientHeight || window.innerHeight - 180;
      const widthChanged = Math.abs(w - viewportRef.current.width) > 2;
      viewportRef.current = { width: w, height: h };
      if (widthChanged) heightsRef.current.clear();
      if (atBottomRef.current) {
        const gap = list.scrollHeight - list.scrollTop - list.clientHeight;
        if (gap > 1) list.scrollTop = list.scrollHeight;
      }
      if (widthChanged && offsetsRef.current.length > 1) {
        const next = computeRange(offsetsRef.current, list.scrollTop, h, OVERSCAN_PX);
        setRange({ ...next, version: offsetsVersionRef.current });
      }
    };

    const listObserver = new ResizeObserver(updateViewport);
    listObserver.observe(list);

    const msgsObserver = new ResizeObserver(() => {
      if (atBottomRef.current) {
        const gap = list.scrollHeight - list.scrollTop - list.clientHeight;
        if (gap > 1) list.scrollTop = list.scrollHeight;
      }
    });
    msgsObserver.observe(msgs);

    // Passive scroll listener: schedules at most one rAF check and skips re-renders while the
    // currently mounted overscan slice still has comfortable headroom above and below the viewport.
    const onScroll = () => {
      const distFromBottom = list.scrollHeight - list.scrollTop - list.clientHeight;
      atBottomRef.current = distFromBottom < STICK_PX;
      if (scrollRafRef.current !== 0) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = 0;
        const offsets = offsetsRef.current;
        if (offsets.length <= 1) return;
        const cur = rangeRef.current;
        const top = list.scrollTop;
        const vh = list.clientHeight;
        if (rangeCoversViewport(offsets, cur, top, vh)) return;
        const next = computeRange(offsets, top, vh, OVERSCAN_PX);
        if (next.start !== cur.start || next.end !== cur.end) {
          rangeRef.current = next;
          setRange({ ...next, version: offsetsVersionRef.current });
        }
      });
    };

    list.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      list.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = 0;
      listObserver.disconnect();
      msgsObserver.disconnect();
    };
  }, []);

  const hasFiles = (event: DragEvent) => [...event.dataTransfer.types].includes("Files");
  const bindAddRef = useCallback((add: AddFiles | null) => {
    addRef.current = add;
  }, []);
  const closeLightbox = useCallback(() => setLightbox(null), []);

  const visible = entries.slice(sliceRange.start, sliceRange.end);

  // Pre-warm nearby offscreen chat thumbnails just above the mounted window so scrolling up paints them instantly.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- warms browser image cache for offscreen thumbnails
  useEffect(() => {
    let warmed = 0;
    for (let i = sliceRange.start - 1; i >= 0 && i >= sliceRange.start - 18 && warmed < 6; i -= 1) {
      const entry = entries[i];
      if (!entry || entry.kind !== "user") continue;
      for (const att of entry.attachments) {
        if (att.type === "image" || att.mimeType.startsWith("image/")) {
          warmImageUrl(chatThumbUrl(att.url));
          warmed += 1;
          if (warmed >= 6) break;
        }
      }
    }
  }, [entries, sliceRange.start]);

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
      <div className="v3-list" ref={listRef} data-v3-list="">
        <div className="v3-col v3-msgs" ref={msgsRef}>
          {entries.length === 0 ? <Empty connected={brainThreadId !== null} /> : null}
          {sliceRange.topPad > 0 ? (
            <div
              ref={topSpacerRef}
              className="v3-spacer"
              style={{ height: sliceRange.topPad }}
              aria-hidden="true"
            />
          ) : null}
          {visible.map((entry, offset) => (
            <div key={entry.id} className="v3-row" data-v3-idx={sliceRange.start + offset}>
              <Entry entry={entry} onOpen={setLightbox} />
            </div>
          ))}
          {sliceRange.bottomPad > 0 ? (
            <div
              ref={bottomSpacerRef}
              className="v3-spacer"
              style={{ height: sliceRange.bottomPad }}
              aria-hidden="true"
            />
          ) : null}
          {asks.length > 0 ? (
            <Suspense fallback={null}>
              <div className="v3-asks">
                {asks.map((ask) => (
                  <SecretAskCard key={ask.turnItemId} ask={ask} />
                ))}
              </div>
            </Suspense>
          ) : null}
        </div>
      </div>
      <div className="v3-foot">
        {liveAgent !== null ? <LiveBar agent={liveAgent} extra={runningAgents.length - 1} /> : null}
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
      </div>
      {lightbox !== null ? <Lightbox attachment={lightbox} onClose={closeLightbox} /> : null}
    </section>
  );
});

function Empty({ connected }: { readonly connected: boolean }) {
  return (
    <div className="v3-empty" data-v3-empty="">
      <p>{connected ? "One chat. Ask for anything." : "Not connected to T3 Code yet. Settings, Connection."}</p>
    </div>
  );
}

function LiveBar({ agent, extra }: { readonly agent: AgentRun; readonly extra: number }) {
  const now = useSecondTick(true);
  const elapsed = formatElapsed(agent.startedAt, now);
  const label = agent.step ? `${agent.title} · ${agent.step}` : agent.title;
  return (
    <div className="v3-live-wrap">
      <button type="button" className="v3-col v3-live-line" data-v3-live="" onClick={() => showAgent(agent.id)}>
        <i className="v3-sq" aria-hidden="true" />
        <span className="v3-live-title">
          <StreamerText text={extra > 0 ? `${label} (+${extra})` : label} />
        </span>
        <time>{elapsed}</time>
        <Icon name="chevron-right" />
      </button>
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
        <div className="v3-m v3-res">
          <button
            type="button"
            className="v3-ref v3-ref-result"
            data-v3-ref="result"
            data-outcome={entry.outcome ?? undefined}
            onClick={() => (entry.threadId ? showAgent(entry.threadId) : openTab("agents"))}
          >
            <i className="v3-sq" aria-hidden="true" />
            <span>
              <StreamerText text={entry.text} />
            </span>
            <Icon name="chevron-right" />
          </button>
          {entry.audio && entry.audio.length > 0 ? <AudioList entryId={entry.id} clips={entry.audio} /> : null}
          <span className="v3-meta">{clock(entry.at)}</span>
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

/** One chat thumbnail: starts on the already-decoded local blob (zero black flash) and swaps once the remote thumbnail decodes. */
function ChatThumb({
  src,
  fullSrc,
  fallback,
  onOpen,
}: {
  readonly src: string;
  readonly fullSrc: string;
  readonly fallback: string | null;
  readonly onOpen: () => void;
}) {
  const [shown, setShown] = useState(() => fallback ?? src);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- upgrades local blob preview to remote thumbnail once decoded
  useEffect(() => {
    if (fallback === null || shown === src) return;
    let cancelled = false;
    const probe = new Image();
    probe.decoding = "async";
    probe.src = src;
    const swap = () => {
      if (!cancelled) setShown(src);
    };
    if (typeof probe.decode === "function") {
      probe.decode().then(swap, swap);
    } else {
      probe.onload = swap;
      probe.onerror = swap;
    }
    return () => {
      cancelled = true;
    };
  }, [src, fallback, shown]);

  return (
    <button
      type="button"
      className="v3-pic"
      data-v3-thumb=""
      onPointerDown={() => {
        if (fullSrc !== src) warmImageUrl(fullSrc);
      }}
      onClick={onOpen}
    >
      <img src={shown} alt="" loading="eager" decoding="async" fetchPriority="high" />
    </button>
  );
}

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
  const localUrls = useMemo(() => local.map((file) => retainLocalImageUrl(file)), [local]);
  const images = attachments.filter((attachment) => attachment.type === "image" || attachment.mimeType.startsWith("image/"));
  const audios = attachments.filter(
    (attachment) => !images.includes(attachment) && (attachment.mimeType.startsWith("audio/") || isAudioPath(attachment.name)),
  );
  const files = attachments.filter((attachment) => !images.includes(attachment) && !audios.includes(attachment));
  const pictures = [
    ...images.map((image) => ({
      key: image.id,
      url: chatThumbUrl(image.url),
      fullUrl: image.url,
      fallback: findLocalFallbackUrl(image.name, image.sizeBytes),
      open: () => onOpen(image),
    })),
    ...localUrls.map((url) => ({
      key: url,
      url,
      fullUrl: url,
      fallback: null as string | null,
      open: () => onOpen({ id: url, type: "image" as const, name: "picture", mimeType: "image/*", sizeBytes: 0, url }),
    })),
  ];
  return (
    <>
      {pictures.length > 0 ? (
        <div className="v3-pics" data-count={Math.min(pictures.length, 2)}>
          {pictures.map((picture) => (
            <ChatThumb
              key={picture.key}
              src={picture.url}
              fullSrc={picture.fullUrl}
              fallback={picture.fallback}
              onOpen={picture.open}
            />
          ))}
        </div>
      ) : null}
      {audios.length > 0 ? (
        <AudioList
          entryId="att"
          clips={audios.map((audio) => ({
            id: audio.id,
            src: audio.url,
            url: audio.url,
            label: audio.name.replace(/\.[a-z0-9]{1,5}$/i, ""),
          }))}
        />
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
      {entry.text !== "" ? (
        <p>
          <StreamerText text={entry.text} />
          {entry.streaming ? <span className="v3-caret" aria-hidden="true" /> : null}
        </p>
      ) : null}
      <AudioList entryId={entry.id} clips={entry.audio} />
      {entry.cards.map((card) => (
        <button
          key={card.id}
          type="button"
          className="v3-ref v3-ref-card"
          data-v3-ref="card"
          onClick={() => showCard(card.id)}
        >
          <i className="v3-sq" aria-hidden="true" />
          <span>{card.title}</span>
          <Icon name="chevron-right" />
        </button>
      ))}
      <span className="v3-meta">{clock(entry.at)}</span>
    </div>
  );
}

function AgentLine({ agent }: { readonly agent: AgentRun }) {
  const at = Date.parse(agent.completedAt ?? agent.updatedAt ?? agent.startedAt);
  return (
    <div className="v3-m v3-res">
      <button
        type="button"
        className="v3-ref v3-ref-agent"
        data-v3-ref="agent"
        data-status={agent.status}
        onClick={() => showAgent(agent.id)}
      >
        <i className="v3-sq" aria-hidden="true" />
        <span>
          <StreamerText text={agent.step ? `${agent.title} · ${agent.step}` : agent.title} />
        </span>
        <Icon name="chevron-right" />
      </button>
      <span className="v3-meta">{Number.isFinite(at) ? clock(at) : ""}</span>
    </div>
  );
}
