import {
  type CSSProperties,
  type DragEvent,
  type MouseEvent,
  lazy,
  memo,
  Suspense,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import type { AgentThreadRef, ChatAttachmentRef } from "../../t3/contracts";
import type { BridgeState } from "../../t3/bridge";
import { useBrainVersion } from "../adapters/harness/paired";
import { EMPTY_QUEUE } from "../adapters/harness/queue";
import { isAudioPath } from "../audioTags";
import { saidWhen } from "../heldSession";
import { openVoiceSettings } from "../settingsOpen";
import { StreamerText } from "../streamerMode";
import { type OpenThread, useOpenThreadLive } from "../subThread";
import { readAgentThread } from "../t3Api";
import type { VoiceFileRef } from "../VoiceInput";
import { AudioList } from "./AudioPlayer";
import { ChatPicture, OpenPicturesContext } from "./ChatPicture";
import { type ChatEntry, chatEntries, formatClock } from "./chatModel";
import { useChatPending } from "./chatOutbox";
import { type AddFiles, Composer } from "./Composer";
import { Icon } from "./Icon";
import { LinkedText } from "./LinkedText";
import { Markdown } from "./Markdown";
import {
  chatThumbUrl,
  findLocalFallbackUrl,
  imagePixelWidth,
  imageRatio,
  imageWidth,
  needsOriginal,
  rememberImageRatio,
  retainLocalImageUrl,
  warmImageUrl,
} from "./imageCache";
import Lightbox, { type LightboxPictures } from "./Lightbox";
import { askForUpdate, readOutdated, readResult, resultsLive, subscribeResults, unreadKind, waitingPart } from "../results";
import { steerNow, useSteer } from "./steer";
import { setReplyTo, showAgent, showCard, splitReply, useCalls, useFrameBridge, useSince } from "./stores";
import {
  buildOffsets,
  computeRange,
  OVERSCAN_PX,
  patchOffsetsFrom,
  rangeCoversViewport,
  type VirtualRange,
} from "./virtualList";

const SecretAskCard = lazy(() => import("./SecretAskCard"));

/** Send and Drop under restored words (left by an earlier page: they never go on their own). */
type RestoredActions = { readonly send: (id: string) => void; readonly drop: (id: string) => void };
const NO_RESTORED_ACTIONS: RestoredActions = { send: () => undefined, drop: () => undefined };
const RestoredActionsContext = createContext<RestoredActions>(NO_RESTORED_ACTIONS);

/** The message menu from a message's own button (touch): which message's is open, and open or close it. */
type MessageMenuActions = { readonly openId: string | null; readonly toggle: (entry: ChatEntry, button: HTMLElement) => void };
const MessageMenuContext = createContext<MessageMenuActions>({ openId: null, toggle: () => undefined });

const selectRows = (state: BridgeState) => state.rows;
const selectOlder = (state: BridgeState) => state.older;
const selectAgents = (state: BridgeState) => state.agents;
const selectEnvironment = (state: BridgeState) => state.shell?.environmentId ?? null;
const selectQueue = (state: BridgeState) => state.queue;
const selectAsks = (state: BridgeState) => state.asks;
const selectActive = (state: BridgeState) => state.shell?.active === true;
const selectActiveSince = (state: BridgeState) => state.shell?.activeSince ?? null;

const clock = formatClock;
// Near the bottom (px): new messages keep the list at its end; further up, the user is reading and
// the list stays where it is however long the chat gets (the jump button takes them to the end).
const STICK_PX = 48;
// Within this many screens of the top, the chat loads the thread's next older page.
const OLDER_SCREENS = 1.5;
// After a page that did not come, the next try waits this long.
const OLDER_RETRY_MS = 5_000;
type VersionedRange = VirtualRange & { readonly version: number };
const EMPTY_RANGE: VersionedRange = { start: 0, end: 0, topPad: 0, bottomPad: 0, totalHeight: 0, version: -1 };

/**
 * v3's one chat with the brain thread: the brain's replies as bare text under its name, the user's
 * words on plates, a tappable line for each card, the calls as lines, and the composer. Agents are
 * the Agents tab's, not the chat's.
 * Virtualized with variable-height measurement + scroll anchoring so histories of any length keep
 * a small, constant DOM and scroll smoothly at 60fps.
 */
export const Chat = memo(function Chat({
  brainThreadId,
  thread = null,
  compacting,
  heldMessage,
  onSendWords,
  onRetryHeld,
  onSendRestored,
  onDropRestored,
}: {
  readonly brainThreadId: string | null;
  /**
   * A thread open instead of the brain (src/voice/subThread.ts): its messages in this same layout,
   * without the brain's held words, calls or older pages. V3App mounts a fresh chat for each.
   */
  readonly thread?: OpenThread | null;
  readonly compacting: boolean;
  readonly heldMessage: string | null;
  readonly onSendWords: (
    text: string,
    images: ReadonlyArray<File>,
    files: ReadonlyArray<VoiceFileRef>,
    spoken?: boolean,
  ) => boolean;
  readonly onRetryHeld: () => void;
  /** A tap on Send under restored words (outbox id): they go now. */
  readonly onSendRestored?: (id: string) => void;
  /** A tap on Drop under restored words (outbox id): they leave unsent. */
  readonly onDropRestored?: (id: string) => void;
}) {
  const brainRows = useFrameBridge(selectRows);
  const brainOlder = useFrameBridge(selectOlder);
  const localEnvironmentId = useFrameBridge(selectEnvironment);
  const everyAsk = useFrameBridge(selectAsks);
  const brainHeld = useChatPending();
  const brainQueue = useFrameBridge(selectQueue);
  const brainCalls = useCalls();
  const live = useOpenThreadLive();
  const inThread = thread !== null;
  const rows = inThread ? (live?.rows ?? NO_ROWS) : brainRows;
  const older = inThread ? false : brainOlder;
  const held = inThread ? NO_HELD : brainHeld;
  const queue = inThread ? EMPTY_QUEUE : brainQueue;
  const calls = inThread ? NO_CALLS : brainCalls;
  // In a thread, only its own secret asks; the brain's chat has them all.
  const asks = useMemo(
    () => (thread === null ? everyAsk : everyAsk.filter((ask) => ask.threadId === thread.id)),
    [everyAsk, thread],
  );
  const since = useSince();
  // Also outside a call: what the brain calls outdated isn't marked any more.
  useEffect(() => readOutdated(brainRows), [brainRows]);
  const heldLong = heldMessage !== null && held.some((words) => !words.sent && !words.restored);
  const restoredActions = useMemo<RestoredActions>(
    () =>
      onSendRestored === undefined || onDropRestored === undefined
        ? NO_RESTORED_ACTIONS
        : { send: onSendRestored, drop: onDropRestored },
    [onSendRestored, onDropRestored],
  );
  const entries = useMemo(
    () =>
      chatEntries({
        rows,
        held,
        heldLong,
        queue,
        calls,
        older,
        compacting,
        localEnvironmentId,
        lastSeenAt: since,
        now: Date.now(),
      }),
    [rows, held, heldLong, queue, calls, older, compacting, localEnvironmentId, since],
  );

  const listRef = useRef<HTMLDivElement>(null);
  const msgsRef = useRef<HTMLDivElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  const topSpacerRef = useRef<HTMLDivElement>(null);
  const bottomSpacerRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  // Keeps the list at its end when something new comes at the end (see the ResizeObserver effect).
  const toEndRef = useRef<() => void>(() => {});
  const heightsRef = useRef(new Map<string, number>());
  const offsetsRef = useRef<Float64Array>(new Float64Array(1));
  const viewportRef = useRef({
    width: typeof window !== "undefined" ? window.innerWidth : 393,
    height: typeof window !== "undefined" ? Math.max(320, window.innerHeight - 180) : 670,
  });
  const scrollRafRef = useRef(0);
  const prevEntriesRef = useRef<ReadonlyArray<ChatEntry>>(entries);

  // Tim, 10 Dec ("when i scroll up in the chat, why do i see this and not the chat history?"):
  // T3 sends only the thread's newest part; near the top the chat asks for the page before it.
  const olderRef = useRef(older);
  olderRef.current = older;
  const olderLoadRef = useRef<{ busy: boolean; failedAt: number }>({ busy: false, failedAt: 0 });
  const loadOlderIfNearTop = useCallback(() => {
    const list = listRef.current;
    const load = olderLoadRef.current;
    if (!list || !olderRef.current || load.busy || Date.now() - load.failedAt < OLDER_RETRY_MS) return;
    if (list.scrollTop > list.clientHeight * OLDER_SCREENS) return;
    const harness = globalThis.__lalalaAdapters?.harness;
    if (!harness?.olderHistory) return;
    load.busy = true;
    void harness
      .olderHistory()
      .catch(() => false)
      .then((ok) => {
        load.busy = false;
        // A page that came goes on (if the top is still in reach) from the effect its rows rerun.
        if (!ok) load.failedAt = Date.now();
      });
  }, []);
  // Rows that came in above what the user is reading (an older page, a call line) keep the
  // reading in place: the row at the top of the view stays where it was on screen.
  const pendingTopRef = useRef<number | null>(null);
  const anchoredForRef = useRef<ReadonlyArray<ChatEntry> | null>(null);

  const offsetsVersionRef = useRef(0);
  const [range, setRange] = useState<VersionedRange>(EMPTY_RANGE);
  const rangeRef = useRef<VirtualRange>(EMPTY_RANGE);
  const [lightbox, setLightbox] = useState<LightboxPictures | null>(null);
  // A picture took its own shape: its row is measured again (and the list kept where it was).
  const [remeasured, setRemeasured] = useState(0);
  const measureAllRef = useRef(false);
  // Reading further up: the jump-to-the-end button shows.
  const [away, setAway] = useState(false);
  // The message menu: where, and for which message. A right click opens it at the pointer; on touch the
  // message's own button does, and a long press stays the phone's (it selects text). Tim, 29 Dec: a long
  // press opened the iPhone's Copy menu and this one, one over the other.
  const [menu, setMenu] = useState<MessageMenuAt | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const pointerRef = useRef("mouse");
  const menuFor = (target: EventTarget | null, x: number, y: number): boolean => {
    const row = (target as Element | null)?.closest?.<HTMLElement>(".v3-row");
    const idx = row?.dataset.v3Idx;
    if (idx === undefined) return false;
    const entry = prevEntriesRef.current[Number(idx)];
    const of = entry ? menuEntry(entry) : null;
    if (of === null) return false;
    setMenu({ x, y, button: null, ...of });
    return true;
  };
  const openId = menu !== null && menu.button !== null ? menu.id : null;
  const menuActions = useMemo<MessageMenuActions>(
    () => ({
      openId,
      toggle: (entry, button) => {
        const of = menuEntry(entry);
        setMenu(of === null || openId === entry.id ? null : { x: 0, y: 0, button, ...of });
      },
    }),
    [openId],
  );
  // Tim, 11 Dec ("If I'm clicking to bottom, then I want to jump to the bottom and not wait until
  // stuff is loaded"): one tap puts the newest message on screen at once, however far up the reading
  // is. No smooth scroll: crawling through a long history mounted row after row, came back by the top
  // (and asked for older pages) and fell short of an end that kept moving as rows were measured.
  const jumpToEnd = () => {
    const list = listRef.current;
    if (!list) return;
    atBottomRef.current = true;
    pendingTopRef.current = null;
    setAway(false);
    const offsets = offsetsRef.current;
    const n = offsets.length - 1;
    if (n > 0) {
      const vh = list.clientHeight || viewportRef.current.height;
      const next = computeRange(offsets, Math.max(0, offsets[n]! - vh), vh, OVERSCAN_PX);
      rangeRef.current = next;
      setRange({ ...next, version: offsetsVersionRef.current });
    }
    list.scrollTop = list.scrollHeight;
  };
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
    const list = listRef.current;
    const prev = prevEntriesRef.current;
    let anchor: { readonly id: string; readonly delta: number; readonly top: number } | null = null;
    if (list && !atBottomRef.current && prev.length > 0 && prev !== entries && anchoredForRef.current !== entries) {
      const old = offsetsRef.current;
      const top = pendingTopRef.current ?? list.scrollTop;
      if (old.length === prev.length + 1) {
        let lo = 0;
        let hi = prev.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (old[mid]! <= top) lo = mid;
          else hi = mid - 1;
        }
        anchor = { id: prev[lo]!.id, delta: top - old[lo]!, top };
      }
    }
    offsetsRef.current = buildOffsets(entries, heightsRef.current, vp.width, gap, offsetsRef.current);
    offsetsVersionRef.current += 1;
    if (anchor !== null) {
      anchoredForRef.current = entries;
      const at = entries.findIndex((entry) => entry.id === anchor.id);
      if (at >= 0) {
        const next = Math.max(0, offsetsRef.current[at]! + anchor.delta);
        if (Math.abs(next - anchor.top) >= 0.5) pendingTopRef.current = next;
      }
    }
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
                : (pendingTopRef.current ?? listRef.current?.scrollTop ?? 0),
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
    if (pendingTopRef.current !== null) {
      const top = pendingTopRef.current;
      pendingTopRef.current = null;
      if (!atBottomRef.current) list.scrollTop = top;
    }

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
      if (prevMeasured !== undefined && !measureAllRef.current && !(entry.kind === "assistant" && entry.streaming)) continue;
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

    measureAllRef.current = false;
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
        toEndRef.current();
      } else if (deltaAbove !== 0) {
        list.scrollTop = Math.max(0, scrollTop + deltaAbove);
      }
    } else if (atBottomRef.current) {
      toEndRef.current();
    }
  }, [entries, sliceRange.start, sliceRange.end, streamingTailOnly, remeasured]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an older page that showed nothing new (only tool rows), or a chat shorter than its view, still needs the next page
  useEffect(() => {
    loadOlderIfNearTop();
  }, [entries, older, loadOlderIfNearTop]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a picture that loads at its own shape changes its row's height (DOM load events)
  useEffect(() => {
    const msgs = msgsRef.current;
    if (!msgs) return;
    const onLoad = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (target?.tagName !== "IMG") return;
      const row = target.closest<HTMLElement>(".v3-row");
      const idx = row?.dataset.v3Idx;
      if (idx === undefined) return;
      const entry = prevEntriesRef.current[Number(idx)];
      if (!entry || heightsRef.current.get(entry.id) === row!.offsetHeight) return;
      measureAllRef.current = true;
      setRemeasured((n) => n + 1);
    };
    msgs.addEventListener("load", onLoad, true);
    return () => msgs.removeEventListener("load", onLoad, true);
  }, []);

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
      if (atBottomRef.current) toEnd();
      if (widthChanged && offsetsRef.current.length > 1) {
        const next = computeRange(offsetsRef.current, list.scrollTop, h, OVERSCAN_PX);
        setRange({ ...next, version: offsetsVersionRef.current });
      }
    };

    const listObserver = new ResizeObserver(updateViewport);
    listObserver.observe(list);

    const msgsObserver = new ResizeObserver(() => {
      if (atBottomRef.current) toEnd();
    });
    msgsObserver.observe(msgs);

    // The composer (and a held banner over it) lies over the list's end and grows upward over it as
    // the user types. The chat never moves for it (Tim, 8 Dec: "when u click and start writing the
    // whole chat history jumps... when u send the message, everything jumps back down"): the list's
    // room at its end (--v3-foot-h) grows with the composer, so whatever it covers can be scrolled
    // to, but the list doesn't follow it up; when the composer shrinks, the room shrinks only as far
    // as nothing on screen moves, and what's left is used up by the next message at the end.
    const foot = footRef.current;
    const chat = foot?.parentElement ?? null;
    let footH = -1;
    let pad = -1;
    const setPad = (next: number) => {
      if (next === pad || !chat) return;
      pad = next;
      chat.style.setProperty("--v3-foot-h", `${next}px`);
    };
    // The room under the end's view that a smaller room gives up without moving anything on screen.
    const below = () => Math.max(0, list.scrollHeight - list.clientHeight - list.scrollTop);
    const trim = () => {
      if (pad > footH && footH >= 0) setPad(Math.max(footH, Math.round(pad - below())));
    };
    // At the end and something new came at the end (a message, a reply growing): the list lifts to
    // its end over the composer as it is now (a send clears it in the same frame), only up; were that
    // a move down, it keeps the room it has and nothing moves.
    const toEnd = () => {
      const room = foot ? Math.round(foot.offsetHeight) : footH;
      if (room < 0 || pad < 0) {
        if (below() > 1) list.scrollTop = list.scrollHeight;
        return;
      }
      const endAtRoom = list.scrollHeight - (pad - room) - list.clientHeight;
      if (endAtRoom >= list.scrollTop - 0.5) {
        setPad(room);
        if (below() > 1) list.scrollTop = list.scrollHeight;
      } else trim();
    };
    toEndRef.current = toEnd;
    const footObserver = new ResizeObserver(() => {
      if (!foot || !chat) return;
      const next = Math.round(foot.offsetHeight);
      if (next === footH) return;
      footH = next;
      if (pad < 0 || next > pad) setPad(next);
      else trim();
    });
    if (foot) footObserver.observe(foot);

    // Passive scroll listener: schedules at most one rAF check and skips re-renders while the
    // currently mounted overscan slice still has comfortable headroom above and below the viewport.
    const onScroll = () => {
      trim();
      const distFromBottom = list.scrollHeight - list.scrollTop - list.clientHeight;
      atBottomRef.current = distFromBottom < STICK_PX;
      setAway(!atBottomRef.current);
      loadOlderIfNearTop();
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
      footObserver.disconnect();
      toEndRef.current = () => {};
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
      <div
        className="v3-list"
        ref={listRef}
        data-v3-list=""
        onPointerDown={(event) => {
          pointerRef.current = event.pointerType;
        }}
        onContextMenu={(event) => {
          // A long press on touch comes as a context menu too (Android): that one is the phone's.
          if (pointerRef.current === "touch") return;
          if (window.getSelection()?.toString()) return;
          if (menuFor(event.target, event.clientX, event.clientY)) event.preventDefault();
        }}
      >
        <div className="v3-col v3-msgs" ref={msgsRef}>
          {entries.length === 0 ? (
            inThread ? (
              <ThreadEmpty loading={live === null} error={live?.error ?? null} />
            ) : (
              <Empty connected={brainThreadId !== null} />
            )
          ) : null}
          {sliceRange.topPad > 0 ? (
            <div
              ref={topSpacerRef}
              className="v3-spacer"
              style={{ height: sliceRange.topPad }}
              aria-hidden="true"
            />
          ) : null}
          <OpenPicturesContext.Provider value={setLightbox}>
            <RestoredActionsContext.Provider value={restoredActions}>
              <MessageMenuContext.Provider value={menuActions}>
                {visible.map((entry, offset) => (
                  <div
                    key={entry.id}
                    className="v3-row"
                    data-v3-idx={sliceRange.start + offset}
                    // A hand's last 3 px lie on the next plate's empty edge on a phone: over it, not under.
                    style={entry.kind === "user" && entry.steer !== undefined ? { zIndex: visible.length - offset } : undefined}
                  >
                    <Entry entry={entry} onOpen={setLightbox} />
                  </div>
                ))}
              </MessageMenuContext.Provider>
            </RestoredActionsContext.Provider>
          </OpenPicturesContext.Provider>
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
      <div className="v3-foot" ref={footRef}>
        <div className="v3-col v3-bottom">
          {inThread ? <ThreadWorking /> : <Working />}
          {heldLong ? (
            <div className="v3-held" role="status" data-v3-held="" data-cut="">
              <Icon name="triangle-alert" />
              <span>{heldMessage}</span>
              <button type="button" onClick={onRetryHeld} aria-label="Retry" title="Retry">
                <Icon name="rotate-cw" />
              </button>
            </div>
          ) : null}
          {away ? (
            <button
              type="button"
              className="v3-jump"
              data-cut=""
              data-v3-jump=""
              aria-label="Jump to the latest"
              title="Jump to the latest"
              onClick={jumpToEnd}
            >
              <Icon name="arrow-down" />
            </button>
          ) : null}
          <Composer onSend={onSendWords} canUpload addRef={bindAddRef} onOpenPictures={setLightbox} />
        </div>
      </div>
      {lightbox !== null ? <Lightbox pictures={lightbox.pictures} index={lightbox.index} onClose={closeLightbox} /> : null}
      {menu !== null ? <MessageMenu at={menu} onClose={closeMenu} /> : null}
    </section>
  );
});

const NO_ROWS: BridgeState["rows"] = [];
const NO_HELD: ReturnType<typeof useChatPending> = [];
const NO_CALLS: ReturnType<typeof useCalls> = [];

/** An open thread with nothing to show yet: loading, its link's problem, or no messages. */
function ThreadEmpty({ loading, error }: { readonly loading: boolean; readonly error: string | null }) {
  return (
    <div className="v3-empty" data-v3-empty="" data-v3-thread-empty={loading ? "loading" : error ? "error" : "none"}>
      <p>{loading ? "Opening the thread…" : (error ?? "No messages yet. Say something to this thread.")}</p>
    </div>
  );
}

/** The open thread's turn running: the same spinner and clock as the brain's. */
function ThreadWorking() {
  const active = useOpenThreadLive()?.active === true;
  const [since, setSince] = useState<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- times the open thread's turn from when this page saw it start
  useEffect(() => setSince(active ? Date.now() : null), [active]);
  return active ? <WorkingClock since={since} /> : null;
}

const selectLinkError = (state: BridgeState) => state.error;

function Empty({ connected }: { readonly connected: boolean }) {
  // A pairing or thread pick re-reads whether this browser is paired.
  useBrainVersion();
  const error = useFrameBridge(selectLinkError);
  if (connected) {
    return (
      <div className="v3-empty" data-v3-empty="">
        <p>One chat. Ask for anything.</p>
      </div>
    );
  }
  return <Unlinked error={error} />;
}

/**
 * How long a paired tab waits on T3 before it says so. A page load (a dev update reloads the tab) or
 * a dropped socket links again in well under a second; until then the chat's place stays empty
 * instead of flashing the Connection card (Tim, 16 Dec: "flash the 't3 connect' dialog over and over").
 */
export const UNLINKED_GRACE_MS = 4000;

function Unlinked({ error }: { readonly error: string | null }) {
  const paired = globalThis.__lalalaAdapters?.harness?.paired?.() !== false;
  const [waited, setWaited] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer: the card shows only once T3 stays away past the grace
  useEffect(() => {
    if (!paired) return;
    const timer = window.setTimeout(() => setWaited(true), UNLINKED_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [paired]);
  if (paired && !waited) return <div className="v3-empty" data-v3-empty="" data-v3-unlinked="waiting" />;
  // Not paired yet, or paired and T3 not answering: one button, straight to Settings' Connection page.
  return (
    <div className="v3-empty v3-unlinked" data-v3-empty="" data-v3-unlinked={paired ? "reconnecting" : "unpaired"}>
      <div className="v3-unlinked-card" data-cut="">
        <span className="v3-unlinked-mark" aria-hidden="true">
          <Icon name="plug" />
        </span>
        <h2>{paired ? "Reaching T3 Code" : "Connect T3 Code"}</h2>
        <p>
          {paired
            ? (error ?? "Connecting to your T3 Code…")
            : "lalala talks to your agents through your own T3 Code. Pair this browser once: your words go from here straight to it."}
        </p>
        <button
          type="button"
          className="v3-unlinked-go"
          data-cut=""
          data-v3-connect=""
          onClick={() => openVoiceSettings("Connection")}
        >
          <Icon name="plug" />
          <span>{paired ? "Connection" : "Connect"}</span>
        </button>
      </div>
    </div>
  );
}

const Entry = memo(function Entry({
  entry,
  onOpen,
}: {
  readonly entry: ChatEntry;
  readonly onOpen: (pictures: LightboxPictures) => void;
}) {
  switch (entry.kind) {
    case "user":
      return <UserMessage entry={entry} onOpen={onOpen} />;
    case "assistant":
      return <AssistantMessage entry={entry} />;
    case "sent":
      return <SentMessage entry={entry} />;
    case "call":
      return (
        <div className="v3-divider v3-callrec" data-v3-divider="call" data-edge={entry.edge}>
          <span>
            <Icon name="phone" />{" "}
            {entry.edge === "start"
              ? `Call started · ${clock(entry.at)}`
              : `Call ended · ${entry.minutes} min · ${entry.turns} ${entry.turns === 1 ? "turn" : "turns"}`}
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
  // The thumbnail is too small for the box this screen draws it in (a 2x screen): the original instead.
  const [sharp, setSharp] = useState(false);
  // The picture at its own size and shape, uncropped and never blown up past its own pixels (the
  // column caps a big one): the column's width at 4:3 until it has loaded once here.
  const [ratio, setRatio] = useState(() => imageRatio(fullSrc));
  const [width, setWidth] = useState(() => imageWidth(fullSrc));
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
      data-cut=""
      data-v3-thumb=""
      data-native={width === undefined ? undefined : ""}
      style={
        ratio === undefined
          ? undefined
          : ({ aspectRatio: String(ratio), "--v3-pic-w": `${width}px` } as CSSProperties)
      }
      aria-label="Open the picture"
      title="Open the picture"
      onPointerDown={() => {
        if (fullSrc !== src) warmImageUrl(fullSrc);
      }}
      onClick={onOpen}
    >
      <img
        src={sharp ? fullSrc : shown}
        alt=""
        loading="lazy"
        decoding="async"
        onLoad={(event) => {
          const img = event.currentTarget;
          const drawn = sharp ? fullSrc : shown;
          // A thumbnail only fills in the shape; the original's own size wins (the harness knows it).
          rememberImageRatio(fullSrc, img.naturalWidth, img.naturalHeight, { original: drawn === fullSrc });
          const next = imageRatio(fullSrc);
          if (next !== undefined && next !== ratio) setRatio(next);
          const nextWidth = imageWidth(fullSrc);
          if (nextWidth !== undefined && nextWidth !== width) setWidth(nextWidth);
          // The box it ends up in: its own CSS width, capped by the column.
          const column = img.parentElement?.parentElement?.clientWidth ?? img.clientWidth;
          const drawnCssPx = Math.min(column, nextWidth ?? column);
          if (
            drawn !== fullSrc &&
            needsOriginal({
              shownPx: img.naturalWidth,
              drawnCssPx,
              devicePixelRatio: window.devicePixelRatio || 1,
              originalPx: imagePixelWidth(fullSrc),
            })
          ) {
            // Decoded off screen first, so the swap never flashes.
            const probe = new Image();
            probe.decoding = "async";
            probe.src = fullSrc;
            const swap = () => setSharp(true);
            if (typeof probe.decode === "function") probe.decode().then(swap, swap);
            else probe.onload = swap;
          }
        }}
      />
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
  readonly onOpen: (pictures: LightboxPictures) => void;
}) {
  const localUrls = useMemo(() => local.map((file) => retainLocalImageUrl(file)), [local]);
  const images = attachments.filter((attachment) => attachment.type === "image" || attachment.mimeType.startsWith("image/"));
  const audios = attachments.filter(
    (attachment) => !images.includes(attachment) && (attachment.mimeType.startsWith("audio/") || isAudioPath(attachment.name)),
  );
  const files = attachments.filter((attachment) => !images.includes(attachment) && !audios.includes(attachment));
  const refs: ReadonlyArray<ChatAttachmentRef> = [
    ...images,
    ...localUrls.map((url) => ({ id: url, type: "image" as const, name: "picture", mimeType: "image/*", sizeBytes: 0, url })),
  ];
  const pictures = refs.map((ref, index) => {
    const isLocal = index >= images.length;
    return {
      key: ref.id,
      url: isLocal ? ref.url : chatThumbUrl(ref.url),
      fullUrl: ref.url,
      fallback: isLocal ? null : findLocalFallbackUrl(ref.name, ref.sizeBytes),
      open: () => onOpen({ pictures: refs, index }),
    };
  });
  return (
    <>
      {pictures.length > 0 ? (
        <div className="v3-pics">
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
  readonly onOpen: (pictures: LightboxPictures) => void;
}) {
  const pictures = entry.attachments.length > 0 || (entry.localImages?.length ?? 0) > 0;
  const { quote, words } = splitReply(entry.text);
  return (
    <div className="v3-m v3-me" data-v3-message="user" data-pending={entry.pending ?? undefined}>
      <div className="v3-plate" data-cut="" data-pics={pictures ? "" : undefined}>
        {pictures ? <Attachments attachments={entry.attachments} local={entry.localImages ?? []} onOpen={onOpen} /> : null}
        {quote !== null ? (
          <blockquote className="v3-quote" data-v3-quote="">
            <LinkedText text={quote} />
          </blockquote>
        ) : null}
        {words !== "" ? (
          <p>
            <LinkedText text={words} />
          </p>
        ) : null}
      </div>
      <span className="v3-meta">
        {entry.via === "telegram" ? (
          <span className="v3-via" aria-label="From Telegram" title="From Telegram">
            <Icon name="send" />
          </span>
        ) : null}
        {entry.pending === "restored"
          ? `${saidWhen(entry.at, Date.now())} · not sent`
          : entry.pending === "queued"
            ? <Queued steer={entry.steer ?? null} />
            : entry.pending === "held"
              ? "Not sent yet"
              : clock(entry.at)}
        <MessageActions entry={entry} />
      </span>
      {entry.pending === "restored" ? <RestoredButtons id={entry.id.replace(/^held:/, "")} /> : null}
    </div>
  );
}

/**
 * Under words that wait: "Queued", and behind a running turn the hand that puts them into it now
 * (Tim, 29 Dec). The first tap wins; it stays a button while it works, so the keyboard keeps its place.
 */
function Queued({ steer }: { readonly steer: string | null }) {
  const state = useSteer(steer);
  const busy = state === "steering";
  return (
    <>
      <span aria-live="polite" data-v3-queued="">
        {steer === null || state === null ? "Queued" : busy ? "Steering" : "Not steered, still queued"}
      </span>
      {steer !== null ? (
        <button
          type="button"
          className="v3-steer"
          data-v3-steer={steer}
          aria-disabled={busy}
          title="Put this into the running turn now"
          onClick={() => {
            if (!busy) void steerNow(steer);
          }}
        >
          <Icon name="hand" />
          Steer
        </button>
      ) : null}
    </>
  );
}

/**
 * Restored words never go on their own (heldSession): Send makes them go now, Drop lets them go unsent.
 * The first tap wins: both buttons stop answering until the words leave the chat or turn into a send.
 */
function RestoredButtons({ id }: { readonly id: string }) {
  const actions = useContext(RestoredActionsContext);
  const [chosen, setChosen] = useState(false);
  return (
    <span className="v3-restored" data-v3-restored="">
      <button
        type="button"
        disabled={chosen}
        onClick={() => {
          setChosen(true);
          actions.send(id);
        }}
      >
        Send
      </button>
      <button
        type="button"
        disabled={chosen}
        onClick={() => {
          setChosen(true);
          actions.drop(id);
        }}
      >
        Drop
      </button>
    </span>
  );
}

/** What the brain sent out with the user's send command (Telegram): shown here, never spoken. */
function SentMessage({ entry }: { readonly entry: Extract<ChatEntry, { kind: "sent" }> }) {
  return (
    <div className="v3-m v3-ai v3-sent" data-v3-message="sent">
      <div className="v3-sent-body">
        <span className="v3-via" aria-label="Sent to Telegram" title="Sent to Telegram">
          <Icon name="send" />
        </span>
        {entry.file ? (
          <span className="v3-via" aria-label="With a file" title="With a file">
            <Icon name="file-text" />
          </span>
        ) : null}
        {entry.text !== "" ? (
          <p>
            <LinkedText text={entry.text} />
          </p>
        ) : null}
      </div>
      {entry.picture ? (
        <div className="v3-md">
          <ChatPicture src={entry.picture} alt={entry.text || "picture"} />
        </div>
      ) : null}
      <span className="v3-meta">
        {clock(entry.at)}
        <MessageActions entry={entry} />
      </span>
    </div>
  );
}

/** How long the brain has been working: "12s", "3m 05s", "1h 02m". */
function workingFor(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/**
 * While the brain's turn runs: a spinner and how long it has been at it (nothing when idle). It sits
 * over the composer in the gap under the last message, so coming and going moves no message.
 */
const Working = memo(function Working() {
  const active = useFrameBridge(selectActive);
  const since = useFrameBridge(selectActiveSince);
  return active ? <WorkingClock since={since} /> : null;
});

/** Mounted only while a turn runs, so its once-a-second tick costs nothing when idle. */
function WorkingClock({ since }: { readonly since: number | null }) {
  const [seenAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the working clock ticks once a second while a turn runs (a browser timer)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  // A start in the future (clock skew) or unknown: from when this page saw the turn start.
  const from = since !== null && since <= now ? since : seenAt;
  const elapsed = workingFor(now - from);
  return (
    <div className="v3-working" role="status" aria-label={`Working for ${elapsed}`} data-v3-working="">
      <Icon name="loader-circle" />
      <span>{elapsed}</span>
    </div>
  );
}

function AssistantMessage({ entry }: { readonly entry: Extract<ChatEntry, { kind: "assistant" }> }) {
  // A reply that started or messaged one agent opens it on a tap (not on its own links or buttons).
  const only = entry.agents.length === 1 ? entry.agents[0]! : null;
  const openOnly =
    only === null
      ? undefined
      : (event: MouseEvent<HTMLElement>) => {
          if ((event.target as Element).closest("a, button, audio, input")) return;
          if (window.getSelection()?.toString()) return;
          showAgent(only.id);
        };
  return (
    <div
      className="v3-m v3-ai"
      data-v3-message="assistant"
      data-streaming={entry.streaming ? "" : undefined}
      data-agent-link={only !== null ? "" : undefined}
      onClick={openOnly}
    >
      {entry.text !== "" ? <Markdown text={entry.text} streaming={entry.streaming} /> : null}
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
      {entry.agents.length > 0 ? <AgentLinks agents={entry.agents} /> : null}
      <span className="v3-meta">
        {clock(entry.at)}
        <Unread reply={entry.id} />
        <MessageActions entry={entry} />
      </span>
    </div>
  );
}

/** Reading takes at least this long, once the user is there (moves, scrolls, types). */
const READ_MS = 3_000;
const PRESENT_EVENTS = ["pointermove", "pointerdown", "touchmove", "wheel", "keydown"] as const;

/**
 * Under a result the call hasn't said to its end (results.ts). While it waits in the call a tap plays it;
 * otherwise a tap marks it as read, and after the call also reading it does: on screen, with the user there.
 */
function Unread({ reply }: { readonly reply: string }) {
  const unread = useSyncExternalStore(subscribeResults, () => unreadKind(reply));
  const live = useSyncExternalStore(subscribeResults, resultsLive);
  // It waits in the call: a tap plays it (Tim, 1 Jan: never by itself).
  const part = useSyncExternalStore(subscribeResults, () => waitingPart(reply));
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const mark = ref.current;
    if (unread === null || live || mark === null) return;
    let timer: number | null = null;
    let seen = false;
    const stop = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
    };
    const watch = new IntersectionObserver(([hit]) => {
      seen = hit?.isIntersecting === true;
      if (!seen) stop();
    });
    const present = () => {
      if (!seen || timer !== null || document.visibilityState !== "visible") return;
      timer = window.setTimeout(() => {
        timer = null;
        if (seen && document.visibilityState === "visible") readResult(reply);
      }, READ_MS);
    };
    watch.observe(mark);
    for (const type of PRESENT_EVENTS) document.addEventListener(type, present, { passive: true });
    return () => {
      stop();
      watch.disconnect();
      for (const type of PRESENT_EVENTS) document.removeEventListener(type, present);
    };
  }, [unread, live, reply]);
  if (unread === null) return null;
  return (
    <button
      ref={ref}
      type="button"
      className="v3-unread"
      data-v3-unread=""
      data-play={part === null ? undefined : ""}
      title={part === null ? "Mark as read" : "Play it now"}
      onClick={() => (part === null ? readResult(reply) : askForUpdate(part))}
    >
      {part !== null ? "Update · tap to hear" : unread === "cut" ? "Cut off" : "Not heard yet"}
    </button>
  );
}

// Agent thread titles read once per page (a delegate's title isn't in the brain's tool call).
const threadTitles = new Map<string, Promise<string | null>>();
const threadTitle = (id: string) => {
  let title = threadTitles.get(id);
  if (title === undefined) {
    title = readAgentThread(id, { titleOnly: true })
      .then((body) => body.title ?? null)
      .catch(() => null);
    threadTitles.set(id, title);
  }
  return title;
};

/** The agents a reply started or messaged: one small line each, each opening that agent's thread. */
function AgentLinks({ agents }: { readonly agents: ReadonlyArray<AgentThreadRef> }) {
  const known = useFrameBridge(selectAgents);
  const [read, setRead] = useState<Readonly<Record<string, string>>>({});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the titles the list and the tool call don't have from the dev server (network)
  useEffect(() => {
    let live = true;
    for (const agent of agents) {
      if (agent.title !== null || known.some((run) => run.id === agent.id)) continue;
      void threadTitle(agent.id).then((title) => {
        if (live && title) setRead((current) => ({ ...current, [agent.id]: title }));
      });
    }
    return () => {
      live = false;
    };
  }, [agents, known]);
  return (
    <div className="v3-agent-links" data-v3-agent-links="">
      {agents.map((agent) => {
        const title = known.find((run) => run.id === agent.id)?.title ?? agent.title ?? read[agent.id] ?? "the agent";
        return (
          <button
            key={agent.id}
            type="button"
            className="v3-agent-link"
            data-v3-agent-link={agent.id}
            onClick={() => showAgent(agent.id)}
          >
            <Icon name="arrow-up-right" />
            <span>
              <StreamerText text={title} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** `button`: the message's own button that opened it (the menu hangs on it); null: at x, y (a right click). */
type MessageMenuAt = {
  readonly x: number;
  readonly y: number;
  readonly button: HTMLElement | null;
  readonly who: "me" | "lalala";
  readonly id: string;
  readonly text: string;
};

/** What the message menu acts on: the user's words, a reply, what the brain sent; null for the rest. */
function menuEntry(entry: ChatEntry): { readonly who: "me" | "lalala"; readonly id: string; readonly text: string } | null {
  if (entry.kind === "user") {
    const text = splitReply(entry.text).words.trim();
    return text === "" ? null : { who: "me", id: entry.id, text };
  }
  if ((entry.kind === "assistant" && !entry.streaming) || entry.kind === "sent") {
    return entry.text.trim() === "" ? null : { who: "lalala", id: entry.id, text: entry.text.trim() };
  }
  return null;
}

/** The message's own button for its menu, by its time: shown on touch only (v3.css), where nothing right-clicks. */
function MessageActions({ entry }: { readonly entry: ChatEntry }) {
  const { openId, toggle } = useContext(MessageMenuContext);
  if (menuEntry(entry) === null) return null;
  return (
    <button
      type="button"
      className="v3-m-actions"
      data-v3-message-actions=""
      aria-label="Message actions"
      aria-haspopup="menu"
      aria-expanded={openId === entry.id}
      onClick={(event) => toggle(entry, event.currentTarget)}
    >
      <Icon name="ellipsis" />
    </button>
  );
}

/** A message's menu, where it was right-clicked or at its button: Reply (a quote over the composer), Copy. */
function MessageMenu({ at, onClose }: { readonly at: MessageMenuAt; readonly onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: at.x, top: at.y });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the menu on screen (reads its size) and closes it on a press outside, Escape, scroll or resize
  useLayoutEffect(() => {
    const { button } = at;
    const place = () => {
      const el = ref.current;
      if (!el) return;
      const { width, height } = el.getBoundingClientRect();
      // What the keyboard leaves free, not the whole window.
      const view = window.visualViewport;
      const bottom = view ? view.offsetTop + view.height : window.innerHeight;
      const by = button?.getBoundingClientRect();
      const x = by ? by.left : at.x;
      // Under the button, or over it where there is no room.
      const y = by ? (by.bottom + height + 8 > bottom ? by.top - height : by.bottom) : at.y;
      setPos({
        left: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
        top: Math.max(8, Math.min(y, bottom - height - 8)),
      });
    };
    place();
    // Words being typed keep the cursor (and the phone its keyboard); else the menu's first item has it.
    if (button === null || !(document.activeElement instanceof HTMLTextAreaElement)) {
      ref.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    }
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      // (Its own button closes it by itself, on the tap.)
      if (!ref.current?.contains(target) && !button?.contains(target)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (ref.current?.contains(document.activeElement)) button?.focus({ preventScroll: true });
        onClose();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
        const now = items.indexOf(document.activeElement as HTMLButtonElement);
        if (now < 0) return;
        event.preventDefault();
        items[(now + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      }
    };
    // At its button, a chat that moves by itself (a reply growing) takes the menu along; the user's own
    // scroll starts with a press outside, which closes it.
    const onScroll = () => (button?.isConnected ? place() : onClose());
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onClose);
    document.addEventListener("wheel", onClose, { capture: true, passive: true });
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onClose);
      document.removeEventListener("wheel", onClose, true);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [at, onClose]);
  return (
    <div ref={ref} className="v3-menu" data-cut="" role="menu" data-v3-message-menu="" style={pos}>
      <button
        type="button"
        role="menuitem"
        data-v3-menu-item="reply"
        onClick={() => {
          setReplyTo({ id: at.id, who: at.who, text: at.text });
          onClose();
        }}
      >
        <Icon name="reply" />
        <span>Reply</span>
      </button>
      <button
        type="button"
        role="menuitem"
        data-v3-menu-item="copy"
        onClick={() => {
          void navigator.clipboard?.writeText(at.text).catch(() => {});
          if (ref.current?.contains(document.activeElement)) at.button?.focus({ preventScroll: true });
          onClose();
        }}
      >
        <Icon name="copy" />
        <span>Copy</span>
      </button>
    </div>
  );
}
