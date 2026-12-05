// Lightweight synchronous outbox reader and typed-message holder for Chat's first load.
// Keeps voiceOutbox.ts (IndexedDB, journaling, coalescing) off the initial bundle until the first
// send or when stored words already exist in localStorage.
import { useSyncExternalStore } from "react";

import { newCommandId, newMessageId, randomUUID } from "~/lib/ids";
import type { VoiceFileRef } from "../VoiceInput";
import type { PendingWords } from "./chatModel";

const KEY = "lalala:outbox";
const JOURNAL_KEY = "lalala:outbox:journal";
const HOLD_EVENT = "lalala:outbox-hold";
const UPDATED_EVENT = "lalala:outbox-updated";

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
  if (stored.length === 0) return snapshot.length === 0 ? snapshot : [];
  const pics = pendingPictures();
  return stored.map((words) => ({
    id: words.id,
    messageId: words.messageId,
    text: words.text,
    at: words.at,
    images: pics.get(words.id) ?? [],
    recording: words.recording,
  }));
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

export function hasStoredRecordings(): boolean {
  return readStored().some((entry) => entry.recording !== null);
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
    unheard: [],
    pictures: images.length,
    recording: null,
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
