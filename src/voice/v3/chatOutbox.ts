// Lightweight synchronous outbox reader and typed-message holder for Chat's first load.
// Keeps voiceOutbox.ts (IndexedDB, journaling, coalescing) off the initial bundle until the first
// send or when stored words already exist in localStorage.
import { useSyncExternalStore } from "react";

import { newCommandId, newMessageId, randomUUID } from "~/lib/ids";
import type { VoiceFileRef } from "../VoiceInput";
import { ownHeld, pageSession, restoredHeld } from "../heldSession";
import { unheardResults } from "../results";
import type { PendingWords } from "./chatModel";

const KEY = "lalala:outbox";
const JOURNAL_KEY = "lalala:outbox:journal";
const HOLD_EVENT = "lalala:outbox-hold";
const UPDATED_EVENT = "lalala:outbox-updated";
const RELEASED_EVENT = "lalala:outbox-released";
/** How long delivered words stay on show waiting for T3's own copy of them (the chat drops them as it comes). */
const AWAIT_COPY_MS = 30_000;

type StoredWord = {
  readonly id: string;
  readonly messageId: string;
  readonly commandId: string;
  readonly text: string;
  readonly at: number;
  readonly files: ReadonlyArray<VoiceFileRef>;
  readonly unheard: ReadonlyArray<string>;
  readonly pictures: number;
  readonly recording: unknown;
  /** The page load that held them (heldSession); voiceOutbox's fields this page doesn't read ride along. */
  readonly session?: string;
  /** Said into the composer's mic and sent from there (HeldWords.spoken). */
  readonly spoken?: boolean;
};

type JournalShape = {
  readonly heard: ReadonlyArray<{
    readonly id: string;
    readonly text: string;
    readonly said: number;
    readonly messageId: string;
    readonly device: string;
  }>;
  readonly delivered: ReadonlyArray<string>;
};

declare global {
  /** Shared in-memory pictures for words held in this tab (shared between chatOutbox and voiceOutbox). */
  var __lalalaOutboxPictures: Map<string, ReadonlyArray<File>> | undefined;
}

const pendingPictures = () => (globalThis.__lalalaOutboxPictures ??= new Map());

const listeners = new Set<() => void>();
let listening = false;
let memoryOutbox: ReadonlyArray<StoredWord> | null = null;
let snapshot: ReadonlyArray<PendingWords> = [];
/** Delivered words still on show until T3's copy arrives (the chat hides them once it has that row). */
const awaiting = new Map<string, { readonly words: PendingWords; readonly until: number }>();
let awaitTimer = 0;

function parseStored(raw: string | null): ReadonlyArray<StoredWord> {
  if (!raw || raw === "[]") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: StoredWord[] = [];
    for (const entry of parsed as Partial<StoredWord>[]) {
      if (
        typeof entry?.id === "string" &&
        typeof entry.messageId === "string" &&
        typeof entry.text === "string"
      ) {
        out.push({
          // voiceOutbox's own fields (session, adoptedAt, merged) stay when this rewrites the outbox.
          ...entry,
          id: entry.id,
          messageId: entry.messageId,
          commandId: typeof entry.commandId === "string" ? entry.commandId : newCommandId(),
          text: entry.text,
          at: typeof entry.at === "number" ? entry.at : Date.now(),
          files: Array.isArray(entry.files) ? entry.files : [],
          unheard: Array.isArray(entry.unheard) ? entry.unheard : [],
          pictures: typeof entry.pictures === "number" ? entry.pictures : 0,
          recording: entry.recording ?? null,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

function readStored(): ReadonlyArray<StoredWord> {
  if (memoryOutbox !== null) return memoryOutbox;
  try {
    return parseStored(localStorage.getItem(KEY));
  } catch {
    return [];
  }
}

function rebuildSnapshot(): ReadonlyArray<PendingWords> {
  const stored = readStored();
  const now = Date.now();
  for (const [id, wait] of awaiting) if (wait.until <= now) awaiting.delete(id);
  if (stored.length === 0 && awaiting.size === 0) return snapshot.length === 0 ? snapshot : [];
  const pics = pendingPictures();
  const next: PendingWords[] = stored.map((words) => ({
    id: words.id,
    messageId: words.messageId,
    text: words.text,
    at: words.at,
    images: pics.get(words.id) ?? [],
    recording: words.recording,
    ...(restoredHeld(words) ? { restored: true } : {}),
  }));
  if (awaiting.size > 0) {
    const inOutbox = new Set(stored.map((words) => words.id));
    for (const [id, wait] of awaiting) if (!inOutbox.has(id)) next.push(wait.words);
    next.sort((a, b) => a.at - b.at);
  }
  return next;
}

/** Words just delivered: kept on show (as queued) until T3's copy is in the chat, or for 30 s at most. */
function onReleased(event: Event) {
  const id = (event as CustomEvent<unknown>).detail;
  const words = snapshot.find((entry) => entry.id === id);
  if (words === undefined || (words.text.trim() === "" && words.images.length === 0)) return;
  awaiting.set(words.id, { words: { ...words, recording: null, sent: true }, until: Date.now() + AWAIT_COPY_MS });
  window.clearTimeout(awaitTimer);
  awaitTimer = window.setTimeout(refresh, AWAIT_COPY_MS + 50);
}

function refresh() {
  const next = rebuildSnapshot();
  if (next === snapshot) return;
  snapshot = next;
  for (const listener of listeners) listener();
}

function ensureListening() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  snapshot = rebuildSnapshot();
  window.addEventListener(RELEASED_EVENT, onReleased);
  window.addEventListener(UPDATED_EVENT, refresh);
  window.addEventListener("storage", (event) => {
    if (event.key === KEY || event.key === null) refresh();
  });
}

if (typeof window !== "undefined") {
  snapshot = rebuildSnapshot();
}

export function hasStoredOutbox(): boolean {
  return readStored().length > 0;
}

/** This page's own held recordings (they load the call; a restored one is only transcribed to show its words). */
export function hasStoredRecordings(): boolean {
  return readStored().some((entry) => entry.recording !== null && ownHeld(entry));
}

/** Restored recordings with no words yet (restoredRecordings.ts turns them into words on show). */
export function hasRestoredRecordings(): boolean {
  return readStored().some((entry) => entry.recording !== null && restoredHeld(entry));
}

/**
 * A tap on Send under restored words: they become this page's own and go in their place in line.
 * Resolves whether they are a recording (it needs the call's speech-to-text before it can go).
 */
export async function sendRestored(id: string): Promise<{ readonly recording: boolean } | null> {
  const outbox = await import("../voiceOutbox");
  const words = outbox.adoptWords(id);
  return words === undefined ? null : { recording: words.recording !== null };
}

/** A tap on Drop under restored words: they leave the outbox unsent. */
export async function dropRestored(id: string): Promise<void> {
  (await import("../voiceOutbox")).dropWords(id);
}

const subscribe = (listener: () => void) => {
  ensureListening();
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const getSnapshot = () => snapshot;

export function useChatPending(): ReadonlyArray<PendingWords> {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Synchronously holds typed words in the durable outbox (same localStorage key & schema as
 * voiceOutbox.ts) so the user's message and local pictures render immediately on send without
 * waiting for the lazy send/outbox chunk to download.
 */
export function holdTypedWords(
  text: string,
  images: ReadonlyArray<File>,
  files: ReadonlyArray<VoiceFileRef>,
  spoken = false,
): void {
  const id = randomUUID();
  const messageId = newMessageId();
  const commandId = newCommandId();
  const at = Date.now();
  const entry: StoredWord = {
    id,
    messageId,
    commandId,
    text,
    at,
    files,
    // A call that ended can have left results unheard (results.ts).
    unheard: unheardResults(null),
    pictures: images.length,
    recording: null,
    session: pageSession(),
    ...(spoken ? { spoken: true } : {}),
  };
  if (images.length > 0) pendingPictures().set(id, images);

  const nextOutbox = [...readStored(), entry];
  if (memoryOutbox === null) {
    try {
      localStorage.setItem(KEY, JSON.stringify(nextOutbox));
      if (globalThis.__lalalaAdapters?.storage.shared !== false) {
        let journal: JournalShape = { heard: [], delivered: [] };
        try {
          const parsed = JSON.parse(localStorage.getItem(JOURNAL_KEY) ?? "{}") as Partial<JournalShape>;
          journal = {
            heard: Array.isArray(parsed.heard) ? parsed.heard : [],
            delivered: Array.isArray(parsed.delivered) ? parsed.delivered : [],
          };
        } catch {}
        const dev =
          typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches
            ? "phone"
            : "computer";
        localStorage.setItem(
          JOURNAL_KEY,
          JSON.stringify({
            heard: [...journal.heard, { id, text, said: at, messageId, device: dev }],
            delivered: journal.delivered,
          }),
        );
      }
    } catch {
      memoryOutbox = nextOutbox;
    }
  } else {
    memoryOutbox = nextOutbox;
  }

  refresh();
  if (typeof window !== "undefined") window.dispatchEvent(new Event(HOLD_EVENT));
}
