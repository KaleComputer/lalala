// Lazy typed-message delivery & compaction for v3 Chat when no call engine is mounted.
// Loaded only on the first send, retry, compact, or when stored outbox entries exist on load.
// Never imports speech, STT, TTS, Canvas or Settings code.
import { newMessageId, randomUUID } from "~/lib/ids";
import { bridgeState } from "../../t3/bridge";
import { compactionDue } from "../brainCompaction";
import { markBriefed, needsBrief, withBrief, withCanvas } from "../brief";
import { followCommand, isFollowLabEnabled, setFollowing } from "../follow";
import {
  HELD_TEXT,
  NOT_SENT_TEXT,
  OFFLINE_TEXT,
  REQUEST_TIMEOUT_MS,
  SIGNED_OUT_TEXT,
  voiceErrorText,
} from "../voiceErrors";
import { checkLink, linkIsDown, markLinkDown, onLinkUp } from "../voiceLink";
import { voiceLog } from "../voiceLog";
import {
  type HeldWords,
  heldWords,
  outboxReady,
  releaseWords,
  retryJournal,
  syncOutboxFromStorage,
} from "../voiceOutbox";

const SEND_WITH_IMAGES_TIMEOUT_MS = 30_000;
const SEND_TRIES = 6;
const sendBackoffMs = (tries: number) => Math.min(16_000, 1_000 * 2 ** (tries - 1));
const HELD_RETRY_MS = 15_000;
const HELD_SHOWS_MS = 10_000;
const COMPACT_SHOWS_MS = 10_000;

export type ChatSendStatus = {
  readonly heldMessage: string | null;
  readonly compacting: boolean;
};

let callRuntimeOwnsOutbox = false;
let draining = false;
let notSent = false;
let heldLong = false;
let heldTimer = 0;
let retryTimer = 0;
let compactSentAt: number | null = null;
let compactedFor: number | null = null;
let compactSending: Promise<boolean> | null = null;
let cachedStatus: ChatSendStatus = { heldMessage: null, compacting: false };
const statusListeners = new Set<() => void>();

export function setCallRuntimeOwnsOutbox(active: boolean) {
  callRuntimeOwnsOutbox = active;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error("Could not read image"));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read image"));
    reader.readAsDataURL(file);
  });
}

function computeStatus(): ChatSendStatus {
  const state = bridgeState();
  const ctx = state.context;
  const compacting =
    ctx?.compacting === true || (compactSentAt !== null && (ctx?.compactedAt ?? 0) < compactSentAt);
  const held = heldWords();
  const heldCount = held.length;
  const hasRecording = held.some((w) => w.recording !== null);
  const heldMessage =
    heldCount === 0
      ? null
      : linkIsDown()
        ? OFFLINE_TEXT
        : notSent
          ? NOT_SENT_TEXT
          : hasRecording || (heldLong && !compacting)
            ? HELD_TEXT
            : null;
  return { heldMessage, compacting };
}

function notifyStatus() {
  const next = computeStatus();
  if (
    next.heldMessage === cachedStatus.heldMessage &&
    next.compacting === cachedStatus.compacting
  ) {
    return;
  }
  cachedStatus = next;
  for (const listener of statusListeners) listener();
}

export function getChatSendStatus(): ChatSendStatus {
  return cachedStatus;
}

export function subscribeChatSendStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

function scheduleHeldTimer() {
  window.clearTimeout(heldTimer);
  const oldest = heldWords()[0]?.at ?? null;
  if (oldest === null) {
    heldLong = false;
    notifyStatus();
    return;
  }
  const wait = Math.max(0, oldest + HELD_SHOWS_MS - Date.now());
  if (wait === 0) {
    heldLong = true;
    notifyStatus();
  } else {
    heldLong = false;
    notifyStatus();
    heldTimer = window.setTimeout(() => {
      heldLong = true;
      notifyStatus();
    }, wait);
  }
}

function scheduleRetryLoop() {
  if (heldWords().length === 0) {
    window.clearInterval(retryTimer);
    retryTimer = 0;
    return;
  }
  if (retryTimer !== 0) return;
  retryTimer = window.setInterval(() => {
    if (callRuntimeOwnsOutbox || heldWords().length === 0) {
      window.clearInterval(retryTimer);
      retryTimer = 0;
      return;
    }
    void drainTypedOutbox();
  }, HELD_RETRY_MS);
}

async function dispatchTurn(input: unknown, hasImages: boolean): Promise<{ ok: true } | { ok: false; error: unknown; timedOut?: boolean }> {
  const harness = globalThis.__lalalaAdapters?.harness;
  if (harness) {
    try {
      await harness.send(input);
      return { ok: true };
    } catch (error) {
      return { ok: false, error };
    }
  }
  try {
    const body = JSON.stringify(input);
    const timeoutMs = hasImages || body.length > 100_000 ? SEND_WITH_IMAGES_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
    const response = await fetch("/__lalala/t3/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const answer = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) {
      return { ok: false, error: new Error(answer.error ?? `send answered ${response.status}`) };
    }
    return { ok: true };
  } catch (error) {
    const timedOut = error instanceof DOMException && error.name === "TimeoutError";
    return { ok: false, error, timedOut };
  }
}

export async function compactChatNow(why = "menu", force = true): Promise<boolean> {
  const state = bridgeState();
  const shell = state.shell;
  const ctx = state.context;
  if (compactSending !== null) return compactSending;
  if (shell === null || shell.active) return false;
  if (!force) {
    if (ctx === null || !compactionDue(ctx, Date.now())) return false;
    if (compactedFor === ctx.reportedAt) return false;
  }
  if (ctx !== null) compactedFor = ctx.reportedAt;
  const run = (async () => {
    const sentAt = Date.now();
    voiceLog("system", "compact", { why, tokens: ctx?.usedTokens ?? null });
    const res = await dispatchTurn(
      {
        threadId: shell.id,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: "/compact",
          attachments: [],
          ...(force ? {} : { idleCompaction: "onReturn" as const }),
        },
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        createdAt: new Date(sentAt).toISOString(),
      },
      false,
    );
    if (!res.ok) {
      voiceLog("system", "error", { where: "compact", message: String(res.error) });
      return false;
    }
    compactSentAt = sentAt;
    notifyStatus();
    window.setTimeout(() => {
      if (compactSentAt === sentAt) {
        compactSentAt = null;
        notifyStatus();
      }
    }, COMPACT_SHOWS_MS);
    return true;
  })();
  compactSending = run;
  return run.finally(() => {
    compactSending = null;
  });
}

async function sendOne(words: HeldWords): Promise<{ sent: true } | { sent: false; retry: boolean; message: string; timedOut?: boolean }> {
  const state = bridgeState();
  const shell = state.shell;
  if (shell === null) {
    return { sent: false, retry: false, message: "no brain thread" };
  }
  await globalThis.__lalalaLoadUserRules?.();
  const createdAt = new Date().toISOString();
  const attachments = await Promise.all(
    words.images.map(async (file) => ({
      type: "image" as const,
      id: randomUUID(),
      name: file.name || "image",
      mimeType: file.type,
      sizeBytes: file.size,
      dataUrl: await readFileAsDataUrl(file),
    })),
  );
  const follow = followCommand(words.text);
  if (follow === false || (follow === true && isFollowLabEnabled())) setFollowing(follow);
  const briefed = needsBrief(shell.id, state.rows, state.context?.compactedAt ?? null);
  const tagged = withCanvas(words.text, words.unheard, [], 0);
  const turnMessage = briefed ? withBrief(tagged) : { text: tagged };
  const result = await dispatchTurn(
    {
      commandId: words.commandId,
      threadId: shell.id,
      message: {
        messageId: words.messageId,
        role: "user" as const,
        attachments: [...attachments, ...words.files],
        ...turnMessage,
      },
      runtimeMode: shell.runtimeMode ?? "full-access",
      interactionMode: shell.interactionMode ?? "default",
      createdAt,
    },
    words.images.length > 0,
  );
  if (!result.ok) {
    return {
      sent: false,
      retry: true,
      message: result.timedOut ? "send timed out" : voiceErrorText(result.error),
      timedOut: result.timedOut,
    };
  }
  if (briefed) markBriefed(shell.id);
  voiceLog("user", "send", {
    text: words.text,
    unheard: words.unheard.length,
    unanswered: 0,
    briefed,
    threadId: shell.id,
    images: words.images.length,
    files: words.files.length,
  });
  return { sent: true };
}

let linkBound = false;
function bindLinkListener() {
  if (linkBound) return;
  linkBound = true;
  onLinkUp(() => {
    if (callRuntimeOwnsOutbox) return;
    retryJournal();
    void drainTypedOutbox();
  });
}

export async function drainTypedOutbox(): Promise<void> {
  syncOutboxFromStorage();
  retryJournal();
  bindLinkListener();
  scheduleHeldTimer();
  scheduleRetryLoop();
  if (callRuntimeOwnsOutbox || draining) return;
  draining = true;
  try {
    await outboxReady;
    let tries = 0;
    while (!callRuntimeOwnsOutbox) {
      const next = heldWords().find((w) => w.recording === null);
      if (next === undefined) break;
      if (linkIsDown()) break;
      await compactChatNow("send", false);
      const outcome = await sendOne(next);
      if (outcome.sent) {
        releaseWords(next.id);
        tries = 0;
        notSent = false;
        scheduleHeldTimer();
        scheduleRetryLoop();
        continue;
      }
      tries += 1;
      voiceLog("system", "send.failed", {
        text: next.text,
        tries,
        message: outcome.message,
        heldMs: Date.now() - next.at,
        held: heldWords().length,
      });
      if (!outcome.retry) break;
      if (outcome.timedOut) {
        markLinkDown("send timed out");
        notifyStatus();
        break;
      }
      if (!(await checkLink("send failed"))) {
        notifyStatus();
        break;
      }
      if (tries === SEND_TRIES) {
        voiceLog("system", "send.still-failing", { text: next.text, tries, held: heldWords().length });
        notSent = true;
        notifyStatus();
      }
      await new Promise((resolve) => window.setTimeout(resolve, sendBackoffMs(tries)));
    }
  } finally {
    draining = false;
    notifyStatus();
  }
}

export function retryChatHeld(): void {
  if (cachedStatus.heldMessage === SIGNED_OUT_TEXT) {
    window.open(`${window.location.origin}/`, "_blank", "noopener");
    return;
  }
  notSent = false;
  notifyStatus();
  void drainTypedOutbox();
}
