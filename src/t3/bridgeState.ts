import type { AgentRun } from "../voice/agents/model";
import type { VoiceBrainContext } from "../voice/brainCompaction";
import type { Inbox } from "../voice/inbox/capture";
import type { Topics } from "../voice/topics/model";
import type { BrainQueue } from "../voice/adapters/harness/queue";
import type { OrchestrationV2ProjectedTurnItem } from "./contracts";

export type BridgeShell = {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly createdAt: string;
  readonly runtimeMode: string;
  readonly interactionMode: string;
  readonly active: boolean;
  /** When the brain's running turn began its work (ms); null when idle or not known. */
  readonly activeSince?: number | null;
  /** This T3's environment (null until known): agent threads elsewhere can't be opened here. */
  readonly environmentId?: string | null;
};

/** A secret card (T3's `request_secret`) waiting in some thread. Never the value. */
export type SecretAsk = {
  readonly threadId: string;
  readonly turnItemId: string;
  readonly thread: string;
  readonly label: string;
  readonly reason: string;
  readonly placeholder: string | null;
  readonly file: boolean;
};

export type BridgeState = {
  readonly connected: boolean;
  readonly error: string | null;
  readonly workspaceRoot: string | null;
  readonly shell: BridgeShell | null;
  readonly rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  /** The thread goes back further than `rows`: the chat can load an older page (harness `olderHistory`). */
  readonly older: boolean;
  /** Only a live row event can issue a navigation command. Snapshots and older pages seed history. */
  readonly liveRowId?: string | null;
  readonly context: VoiceBrainContext | null;
  /** The user's messages waiting behind the running turn (T3 gives them no row until they go). */
  readonly queue: BrainQueue;
  readonly asks: ReadonlyArray<SecretAsk>;
  /** Live and recently completed delegate runs of the brain thread. */
  readonly agents: ReadonlyArray<AgentRun>;
  /** The away inbox (Labs), as the harness keeps it; `digest`: the app can send its digest. */
  readonly inbox: Inbox & { readonly digest?: boolean };
  /** The topics, when the tab's harness keeps them (lalala.talk; the app's server keeps its own). */
  readonly topics?: Topics;
};

export type BridgeEvent = {
  readonly type: string;
  readonly connected?: boolean;
  readonly error?: string | null;
  readonly workspaceRoot?: string | null;
  readonly shell?: BridgeShell | null;
  readonly rows?: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly row?: OrchestrationV2ProjectedTurnItem;
  /** `hello`: there is more before `rows`; `older`: more before the page it brings. */
  readonly older?: boolean;
  readonly asks?: ReadonlyArray<SecretAsk>;
  readonly agents?: ReadonlyArray<AgentRun>;
  readonly value?: boolean;
  /** `active`: when the running turn began its work (ms). */
  readonly since?: number | null;
  /** A turn can finish while another is still pending. */
  readonly endedRunId?: string;
  readonly context?: VoiceBrainContext | null;
  readonly queue?: BrainQueue;
  readonly inbox?: BridgeState["inbox"];
  readonly topics?: Topics;
};

const EMPTY_QUEUE: BrainQueue = { messages: [], turn: null };

export const INITIAL_BRIDGE_STATE: BridgeState = {
  connected: false,
  error: null,
  workspaceRoot: null,
  shell: null,
  rows: [],
  older: false,
  context: null,
  queue: EMPTY_QUEUE,
  asks: [],
  agents: [],
  inbox: { items: [], digestAt: null },
};

type Rows = BridgeState["rows"];

/**
 * Recovery can leave an earlier stream open until long after its replacement. Close its cursor as
 * soon as the same run moves on, or the thread goes idle. Keep the words and the real run status.
 * Compare start times because late updates move an older row to the end of the list.
 */
function settleStreams(rows: Rows, idle: boolean, endedRunId?: string): Rows {
  let next: OrchestrationV2ProjectedTurnItem[] | undefined;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const { item } = row;
    if (!item.streaming || item.type !== "assistant_message" || item.parentItemId !== null || row.visibility !== "local") continue;
    if (!idle && !(endedRunId && item.runId === endedRunId)) {
      if (!item.runId) continue;
      const at = Date.parse(item.startedAt ?? item.updatedAt);
      const later = rows.some(({ item: other, visibility }) =>
        visibility === "local" && other.runId === item.runId && other.parentItemId === null &&
        (other.type === "assistant_message" || (other.type === "user_message" && other.trigger == null)) &&
        Date.parse(other.startedAt ?? other.updatedAt) > at,
      );
      if (!later) continue;
    }
    next ??= rows.slice();
    next[i] = { ...row, item: { ...item, streaming: false, cut: true, retired: true } };
  }
  return next ?? rows;
}

/** Pure reducer for SSE events (`hello`, `agents`, `row`, `asks`, `context`, `queue`, `inbox`, `active`). */
export function reduceBridgeState(current: BridgeState, event: BridgeEvent): BridgeState {
  if (event.type === "hello") {
    return {
      connected: event.connected ?? false,
      error: event.error ?? null,
      workspaceRoot: event.workspaceRoot ?? null,
      shell: event.shell ?? null,
      rows: settleStreams(event.rows ?? [], event.shell?.active === false),
      liveRowId: null,
      older: event.older ?? false,
      context: event.context ?? null,
      queue: event.queue ?? EMPTY_QUEUE,
      asks: event.asks ?? [],
      agents: event.agents ?? [],
      inbox: event.inbox ?? current.inbox,
      ...((event.topics ?? current.topics) ? { topics: event.topics ?? current.topics } : {}),
    };
  }
  if (event.type === "older") {
    // An older page of the thread: before every row here (any it repeats stays where it is).
    const rows = event.rows ?? [];
    const older = event.older ?? false;
    if (rows.length === 0) return older === current.older ? current : { ...current, older };
    const have = new Set(current.rows.map((row) => row.item.id));
    const before = rows.filter((row) => !have.has(row.item.id));
    return { ...current, liveRowId: null, rows: before.length > 0 ? [...before, ...current.rows] : current.rows, older };
  }
  if (event.type === "agents") {
    return { ...current, agents: event.agents ?? [] };
  }
  if (event.type === "topics" && event.topics) {
    return { ...current, topics: event.topics };
  }
  if (event.type === "inbox") {
    return { ...current, inbox: event.inbox ?? current.inbox };
  }
  if (event.type === "row" && event.row) {
    const id = event.row.item.id;
    const prev = current.rows;
    const len = prev.length;
    // Streaming rows are almost always at the tail; scan backwards for O(1) hit and single copy.
    let idx = -1;
    for (let i = len - 1; i >= 0; i -= 1) {
      if (prev[i]!.item.id === id) {
        idx = i;
        break;
      }
    }
    const prior = prev[idx]?.item;
    // A replayed delta must not restart a closed cursor or overwrite a newer answer.
    if (prior && event.row.item.type === "assistant_message" && event.row.item.streaming) {
      if (prior.cut || Date.parse(prior.updatedAt) > Date.parse(event.row.item.updatedAt)) return current;
    }
    const next = prev.slice();
    if (idx === len - 1 && len > 0) next[idx] = event.row;
    else {
      if (idx >= 0) next.splice(idx, 1);
      next.push(event.row);
    }
    const rows = idx < 0 ? settleStreams(next, false) : next;
    return { ...current, liveRowId: id, rows };
  }
  if (event.type === "asks") {
    return { ...current, asks: event.asks ?? [] };
  }
  if (event.type === "queue") {
    return { ...current, queue: event.queue ?? EMPTY_QUEUE };
  }
  if (event.type === "context") {
    return { ...current, context: event.context ?? null };
  }
  if (event.type === "active" && current.shell !== null && typeof event.value === "boolean") {
    const rows = event.value && !event.endedRunId
      ? current.rows
      : settleStreams(current.rows, !event.value, event.endedRunId);
    return { ...current, rows, shell: { ...current.shell, active: event.value, activeSince: event.since ?? null } };
  }
  return current;
}
