// The user's messages that wait in T3's queue behind a running turn, and T3's own way to put one of
// them into that turn now (`queued-message.promote-to-steer`, what its app's "Send now" and its MCP's
// `t3_queue` promote_to_steer send). T3 gives a waiting message no row, only a queued run and its
// message, so the chat reads them from here. Pure: the harness hands in its state and its link.
import { chatUserText } from "../../chatText";
import { type RowAttachment, slimAttachments } from "./rows";

/** Runs that are the thread's turn now; a "queued" one waits behind them. */
const TURN = new Set(["preparing", "starting", "running", "waiting"]);

export type QueueRun = {
  readonly id: string;
  readonly status: string;
  readonly userMessageId: string;
  readonly ordinal?: number;
  readonly queuePosition?: number | null;
};

export type RawQueueMessage = {
  readonly id: string;
  readonly role?: string;
  readonly text?: unknown;
  readonly attachments?: unknown;
  readonly createdAt?: string | null;
  readonly createdBy?: string;
  readonly senderThreadId?: string | null;
  readonly scheduledTaskId?: string | null;
  readonly delegatedCompletion?: unknown;
  readonly notification?: unknown;
};

/** One waiting message, as the chat shows it. */
export type QueuedMessage = {
  readonly messageId: string;
  readonly text: string;
  readonly at: number;
  readonly attachments: ReadonlyArray<RowAttachment>;
};

/** `turn`: the message the running turn answers ("" when T3 has not said which); null: no turn runs. */
export type BrainQueue = { readonly messages: ReadonlyArray<QueuedMessage>; readonly turn: string | null };
export const EMPTY_QUEUE: BrainQueue = { messages: [], turn: null };

/** The user's own words: not an agent's message, a result, a schedule or the page's `/compact`. */
const own = (message: RawQueueMessage) =>
  (message.role === undefined || message.role === "user") &&
  (message.createdBy === undefined || message.createdBy === "user") &&
  message.senderThreadId == null &&
  message.scheduledTaskId == null &&
  message.delegatedCompletion == null &&
  message.notification == null;

/** The thread's turn now: the newest run that is not waiting in the queue. */
export function runningTurn(runs: Iterable<QueueRun>): QueueRun | null {
  let turn: QueueRun | null = null;
  for (const run of runs) if (TURN.has(run.status)) turn = run;
  return turn;
}

export function queueOf(
  runs: ReadonlyMap<string, QueueRun>,
  messages: ReadonlyMap<string, RawQueueMessage>,
  urlOf: (id: string) => string,
): BrainQueue {
  const turn = runningTurn(runs.values());
  const waiting = [...runs.values()]
    .filter((run) => run.status === "queued")
    // T3's delivery order (its queuedRunsInDeliveryOrder).
    .sort(
      (a, b) =>
        (a.queuePosition ?? a.ordinal ?? 0) - (b.queuePosition ?? b.ordinal ?? 0) ||
        (a.ordinal ?? 0) - (b.ordinal ?? 0),
    );
  const out: QueuedMessage[] = [];
  for (const run of waiting) {
    const message = messages.get(run.userMessageId);
    if (message === undefined || !own(message)) continue;
    const text = chatUserText(typeof message.text === "string" ? message.text : "");
    const attachments = slimAttachments(message.attachments, urlOf);
    if (/^\/compact\b/i.test(text) || (text === "" && attachments.length === 0)) continue;
    const at = Date.parse(message.createdAt ?? "");
    out.push({ messageId: message.id, text, at: Number.isFinite(at) ? at : 0, attachments });
  }
  if (out.length === 0 && turn === null) return EMPTY_QUEUE;
  return { messages: out, turn: turn === null ? null : (turn.userMessageId ?? "") };
}

/** How long a tap on Steer waits for its moment: the message on its way to T3, or a turn just starting. */
export const STEER_WAIT_MS = 15_000;
const STEP_MS = 100;
/** Refused by T3 this many times with nothing changed: it says no, so the user hears it. */
const MAX_REFUSALS = 3;
const REFUSED_PAUSE_MS = 400;

type SteerCommand = { readonly commandId: string; readonly queuedRunId: string; readonly targetRunId: string };
export type SteerDeps = {
  /** The thread's runs as the page has them now. */
  readonly runs: () => Iterable<QueueRun>;
  /** The message has its own row in the thread: T3 took it. */
  readonly onThread: (messageId: string) => boolean;
  readonly promote: (command: SteerCommand) => Promise<unknown>;
  /** The link dropped under the command: whether T3 ran it is not known. */
  readonly linkLost: (error: unknown) => boolean;
  readonly newId: () => string;
  /** How long to wait for the moment, when not STEER_WAIT_MS. */
  readonly waitMs?: number;
  /** True while the running turn is not to be touched (it compacts): the message keeps its place. */
  readonly hold?: () => boolean;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
};

/**
 * Puts one waiting message into the running turn, once. Resolves when it is in it, or went on by
 * itself meanwhile (its own turn started, another device steered it). Rejects when it still waits:
 * nothing is lost then, T3 keeps it in its place. T3 itself refuses a message that has left the
 * queue, and answers a command id it knows with what it did then, so no way through here sends twice.
 */
export async function steerQueued(messageId: string, deps: SteerDeps): Promise<"steered" | "started"> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const until = now() + (deps.waitMs ?? STEER_WAIT_MS);
  let refusals = 0;
  let refusal: unknown = null;
  // The command whose answer the link swallowed: asked again under the same id.
  let open = null as SteerCommand | null;
  for (;;) {
    const runs = [...deps.runs()];
    const mine = runs.findLast((run) => run.userMessageId === messageId);
    if (mine?.status !== "queued") {
      if (deps.onThread(messageId)) return "started";
      if (mine !== undefined && mine.status !== "cancelled") return "started";
    }
    const turn = runningTurn(runs);
    if (mine?.status === "queued" && turn?.status === "running" && deps.hold?.() !== true) {
      const command: SteerCommand =
        open !== null && open.queuedRunId === mine.id && open.targetRunId === turn.id
          ? open
          : { commandId: deps.newId(), queuedRunId: mine.id, targetRunId: turn.id };
      try {
        await deps.promote(command);
        return "steered";
      } catch (error) {
        if (deps.linkLost(error)) open = command;
        else {
          // The turn may have just ended or be stopping: look again, under a new command.
          open = null;
          refusal = error;
          refusals += 1;
          if (refusals >= MAX_REFUSALS) throw error;
        }
        await sleep(REFUSED_PAUSE_MS);
      }
    } else await sleep(STEP_MS);
    if (now() >= until) throw refusal ?? new Error("Still waiting for the running turn");
  }
}
