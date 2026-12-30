import { useSyncExternalStore } from "react";

import { newCommandId, newMessageId, randomUUID } from "~/lib/ids";
import type { HeldAudioInfo } from "./speech";
import type { VoiceFileRef } from "./VoiceInput";
import { joinedText } from "./coalesce";
import { ownHeld, pageSession, restoredHeld } from "./heldSession";
import { REQUEST_TIMEOUT_MS } from "./voiceErrors";
import { voiceLog } from "./voiceLog";

type MessageId = ReturnType<typeof newMessageId>;
type CommandId = ReturnType<typeof newCommandId>;

/**
 * the user's words on their way to the brain, oldest first. Each keeps its message and command id through
 * retries, so a resend of words T3 already took (the answer was lost) is a no-op there.
 * They live in localStorage (their pictures in IndexedDB) until the thread takes them, so a reload or a
 * closed tab never loses them (1 Dec: the phone's login ran out with words held in sessionStorage only),
 * and each is journaled on the computer (vite/transcripts.mjs) as soon as the link lets it.
 * Words whose transcript failed wait here as their recording (in IndexedDB) and keep their place in line: nothing
 * after them goes first while speech is down.
 */
export type HeldWords = {
  readonly id: string;
  readonly messageId: MessageId;
  readonly commandId: CommandId;
  readonly text: string;
  readonly at: number;
  readonly images: ReadonlyArray<File>;
  readonly files: ReadonlyArray<VoiceFileRef>;
  /** What the brain wrote that he hadn't heard when he said this (topicHold's unheardLines). */
  readonly unheard: ReadonlyArray<string>;
  /** How many pictures came with the words; after a reload `images` fills in from IndexedDB. */
  readonly pictures: number;
  /** Still sound: the transcript failed, the audio waits in IndexedDB for speech to come back. */
  readonly recording: HeldRecording | null;
  /** Words joined into these (mergeWords): the journal hears they arrived when these do. */
  readonly merged?: ReadonlyArray<string>;
  /**
   * The page load that held them (heldSession). Only that page sends them on its own; words another
   * page left (a reload, a restored tab) wait for a tap on Send or Drop, whatever their age.
   */
  readonly session?: string;
  /** When a tap on Send made restored words this page's own (they keep `at`, when they were said). */
  readonly adoptedAt?: number;
  /** Said, not typed: T3 puts it into the running turn (a typed one waits for its end). */
  readonly spoken?: boolean;
};

export type HeldRecording = {
  readonly ms: number;
  readonly info: HeldAudioInfo;
  /** Transcripts tried and failed since it was held. */
  readonly tries: number;
};

type Stored = Omit<HeldWords, "images">;
type HeardEntry = {
  readonly id: string;
  readonly text: string;
  readonly said: number;
  readonly messageId: string;
  readonly device: string;
  /** Only the partial so far: the recording waits on this device to be transcribed. */
  readonly pending?: true;
};
type Journal = { readonly heard: ReadonlyArray<HeardEntry>; readonly delivered: ReadonlyArray<string> };

const KEY = "lalala:outbox";
const JOURNAL_KEY = "lalala:outbox:journal";
/** Words were delivered (chatOutbox listens: it keeps them on show until T3's copy arrives). */
const RELEASED_EVENT = "lalala:outbox-released";
const JOURNAL_ROUTE = "/__lalala/transcripts";
const JOURNAL_RETRY_MS = 5_000;
const JOURNAL_RETRY_MAX_MS = 60_000;
// IndexedDB that never answers (Safari right after a crash) can't hold the held words back longer than this.
const PICTURES_WAIT_MS = 3_000;
const listeners = new Set<() => void>();

// Set when localStorage refused (private mode, quota): from then on this page's memory holds them.
let memory: { outbox: ReadonlyArray<Stored>; journal: Journal } | null = null;
declare global {
  var __lalalaOutboxPictures: Map<string, ReadonlyArray<File>> | undefined;
}

// This page's pictures by words id (a File doesn't fit localStorage); shared with v3's chatOutbox.
const pictures = (globalThis.__lalalaOutboxPictures ??= new Map<string, ReadonlyArray<File>>());
const persistedPictures = new Set<string>();
let held: ReadonlyArray<HeldWords> = [];

const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((line): line is string => typeof line === "string") : [];

function parseRecording(value: unknown): HeldRecording | null {
  if (typeof value !== "object" || value === null) return null;
  const { ms, info, tries } = value as Partial<HeldRecording>;
  return {
    ms: typeof ms === "number" ? ms : 0,
    info: {
      partial: typeof info?.partial === "string" ? info.partial : "",
      speechMs: typeof info?.speechMs === "number" ? info.speechMs : 0,
      duringReply: info?.duringReply === true,
      spoken: strings(info?.spoken),
    },
    tries: typeof tries === "number" ? tries : 0,
  };
}

function parseOutbox(raw: string | null): ReadonlyArray<Stored> {
  try {
    const saved: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(saved)) return [];
    return saved.flatMap((entry: Partial<Stored>) =>
      typeof entry?.id === "string" &&
      typeof entry.messageId === "string" &&
      typeof entry.text === "string"
        ? [
            {
              id: entry.id,
              messageId: entry.messageId as MessageId,
              commandId:
                typeof entry.commandId === "string"
                  ? (entry.commandId as CommandId)
                  : newCommandId(),
              text: entry.text,
              at: typeof entry.at === "number" ? entry.at : Date.now(),
              files: Array.isArray(entry.files) ? entry.files : [],
              unheard: strings(entry.unheard),
              pictures: typeof entry.pictures === "number" ? entry.pictures : 0,
              recording: parseRecording(entry.recording),
              merged: strings(entry.merged),
              ...(typeof entry.session === "string" ? { session: entry.session } : {}),
              ...(typeof entry.adoptedAt === "number" ? { adoptedAt: entry.adoptedAt } : {}),
              ...(entry.spoken === true ? { spoken: true } : {}),
            },
          ]
        : [],
    );
  } catch {
    return [];
  }
}

function readOutbox(): ReadonlyArray<Stored> {
  if (memory !== null) return memory.outbox;
  try {
    return parseOutbox(localStorage.getItem(KEY));
  } catch {
    return [];
  }
}

function readJournal(): Journal {
  if (memory !== null) return memory.journal;
  try {
    const saved = JSON.parse(localStorage.getItem(JOURNAL_KEY) ?? "{}") as Partial<Journal>;
    return {
      heard: Array.isArray(saved.heard) ? saved.heard : [],
      delivered: strings(saved.delivered),
    };
  } catch {
    return { heard: [], delivered: [] };
  }
}

/** Writes both; when localStorage refuses, this page's memory keeps them from then on (never dropped). */
function write(outbox: ReadonlyArray<Stored>, journal: Journal): void {
  if (memory === null) {
    try {
      if (outbox.length === 0) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, JSON.stringify(outbox));
      if (journal.heard.length === 0 && journal.delivered.length === 0) localStorage.removeItem(JOURNAL_KEY);
      else localStorage.setItem(JOURNAL_KEY, JSON.stringify(journal));
      return;
    } catch (error) {
      voiceLog("system", "outbox.storage-failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  memory = { outbox, journal };
}

/** Rebuilds the snapshot from storage (another tab or chatOutbox may have held words) and tells the listeners. */
function refresh(): void {
  const outbox = readOutbox();
  const ids = new Set(outbox.map((words) => words.id));
  for (const id of pictures.keys()) {
    if (!ids.has(id)) {
      pictures.delete(id);
      persistedPictures.delete(id);
    }
  }
  // Persist any pictures queued by chatOutbox before voiceOutbox loaded.
  for (const words of outbox) {
    const files = pictures.get(words.id);
    if (files && files.length > 0 && !persistedPictures.has(words.id)) {
      persistedPictures.add(words.id);
      void savePictures(words.id, files);
    }
  }
  held = outbox.map((words) => ({ ...words, images: pictures.get(words.id) ?? [] }));
  for (const listener of listeners) listener();
  if (typeof window !== "undefined") window.dispatchEvent(new Event("lalala:outbox-updated"));
}

/** Re-reads localStorage into voiceOutbox's snapshot (after chatOutbox writes synchronously). */
export function syncOutboxFromStorage(): void {
  refresh();
}

// Pictures and recordings, in IndexedDB (localStorage holds text only). Best effort: without it they stay in this page.
type Store = "pictures" | "audio";
let opening: Promise<IDBDatabase> | null = null;
function outboxDb(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("lalala-outbox", 2);
    request.onupgradeneeded = () => {
      for (const store of ["pictures", "audio"] as const) {
        if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((error: unknown) => {
    opening = null;
    throw error;
  });
  return opening;
}

async function outboxStore<T>(
  name: Store,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await outboxDb();
  return new Promise<T>((resolve, reject) => {
    const request = run(db.transaction(name, mode).objectStore(name));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const savePictures = (id: string, files: ReadonlyArray<File>) =>
  outboxStore("pictures", "readwrite", (store) => store.put([...files], id)).catch((error: unknown) =>
    voiceLog("system", "outbox.pictures-unsaved", { id, message: String(error) }),
  );

const dropStored = (name: Store, id: string) =>
  outboxStore(name, "readwrite", (store) => store.delete(id)).catch(() => undefined);

// This page's recordings by words id, so a retry never waits on IndexedDB.
const sounds = new Map<string, Int16Array>();

/** Fills in the pictures of words a reload left (they were in IndexedDB); words go on without any that are gone. */
async function restorePictures(): Promise<void> {
  const missing = readOutbox().filter((words) => words.pictures > 0 && !pictures.has(words.id));
  if (missing.length === 0) return;
  for (const words of missing) {
    try {
      const files = await outboxStore<unknown>("pictures", "readonly", (store) => store.get(words.id));
      if (Array.isArray(files) && files.every((file) => file instanceof File)) {
        pictures.set(words.id, files as ReadonlyArray<File>);
      } else {
        voiceLog("system", "outbox.pictures-lost", { id: words.id, text: words.text });
      }
    } catch (error) {
      voiceLog("system", "outbox.pictures-lost", { id: words.id, message: String(error) });
    }
  }
  refresh();
}

// lalala.talk keeps no server behind the page, so nothing to journal there.
const journaling = () => globalThis.__lalalaAdapters?.storage.shared !== false;
let journalTimer = 0;
let journalFailures = 0;
let journalSending = false;

/** Posts what the computer's journal hasn't got yet; on failure it tries again with backoff until it has. */
async function flushJournal(): Promise<void> {
  window.clearTimeout(journalTimer);
  if (!journaling() || journalSending) return;
  const batch = readJournal();
  if (batch.heard.length === 0 && batch.delivered.length === 0) return;
  journalSending = true;
  try {
    const body = JSON.stringify(batch);
    const response = await fetch(JOURNAL_ROUTE, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body,
      cache: "no-store",
      keepalive: body.length < 60_000,
      // The front door's login page answers 200 after a redirect: that is not the journal.
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`journal ${response.status}`);
    const key = (entry: HeardEntry) => `${entry.id}:${entry.pending ? "pending" : "words"}`;
    const posted = new Set(batch.heard.map(key));
    const postedDelivered = new Set(batch.delivered);
    const now = readJournal();
    write(readOutbox(), {
      heard: now.heard.filter((entry) => !posted.has(key(entry))),
      delivered: now.delivered.filter((id) => !postedDelivered.has(id)),
    });
    journalFailures = 0;
  } catch {
    journalFailures += 1;
  } finally {
    journalSending = false;
  }
  const left = readJournal();
  if (left.heard.length > 0 || left.delivered.length > 0) {
    const wait =
      journalFailures === 0
        ? 0
        : Math.min(JOURNAL_RETRY_MAX_MS, JOURNAL_RETRY_MS * 2 ** (journalFailures - 1));
    journalTimer = window.setTimeout(() => void flushJournal(), wait);
  }
}

/** Tries the journal now (the link just came back). */
export function retryJournal(): void {
  journalFailures = 0;
  void flushJournal();
}

const device = () =>
  typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches ? "phone" : "computer";

export const heldWords = () => held;

export function holdWords(
  text: string,
  images: ReadonlyArray<File>,
  files: ReadonlyArray<VoiceFileRef>,
  unheard: ReadonlyArray<string>,
  spoken = false,
): HeldWords {
  const words: HeldWords = {
    id: randomUUID(),
    messageId: newMessageId(),
    commandId: newCommandId(),
    text,
    at: Date.now(),
    images,
    files,
    unheard,
    pictures: images.length,
    recording: null,
    session: pageSession(),
    ...(spoken ? { spoken: true } : {}),
  };
  if (images.length > 0) {
    pictures.set(words.id, images);
    persistedPictures.add(words.id);
    void savePictures(words.id, images);
  }
  const { images: _images, ...stored } = words;
  const journal = readJournal();
  write([...readOutbox(), stored], {
    heard: journaling()
      ? [
          ...journal.heard,
          { id: words.id, text, said: words.at, messageId: words.messageId, device: device() },
        ]
      : journal.heard,
    delivered: journal.delivered,
  });
  refresh();
  void flushJournal();
  return words;
}

/** The thread took the words: out of the outbox, and the journal hears they arrived (with any joined into them). */
export function releaseWords(id: string, delivered = true): void {
  // The chat keeps showing delivered words until T3's own copy of them arrives (chatOutbox), so a
  // sent message never blinks out of the chat in between.
  if (delivered && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(RELEASED_EVENT, { detail: id }));
  }
  const journal = readJournal();
  const outbox = readOutbox();
  const merged = outbox.find((words) => words.id === id)?.merged ?? [];
  write(
    outbox.filter((words) => words.id !== id),
    {
      heard: journal.heard,
      delivered: journaling() ? [...journal.delivered, id, ...merged] : journal.delivered,
    },
  );
  if (pictures.has(id)) void dropStored("pictures", id);
  if (sounds.has(id) || held.some((words) => words.id === id && words.recording !== null)) {
    void dropStored("audio", id);
  }
  sounds.delete(id);
  refresh();
  void flushJournal();
}

/**
 * Utterances that came close together become one message (coalesce.ts): the first keeps its place
 * and ids and takes the others' words and unheard lines; the others leave the outbox, and the journal
 * hears they arrived when the first does. Only for words never tried yet. Returns the joined words.
 */
export function mergeWords(ids: ReadonlyArray<string>): HeldWords | undefined {
  const outbox = readOutbox();
  const parts = ids.flatMap((id) => outbox.filter((words) => words.id === id));
  const [first, ...rest] = parts;
  if (first === undefined) return undefined;
  if (rest.length > 0) {
    const gone = new Set(rest.map((words) => words.id));
    const joined: Stored = {
      ...first,
      text: joinedText(parts.map((words) => words.text)),
      unheard: [...new Set(parts.flatMap((words) => words.unheard))],
      merged: [...(first.merged ?? []), ...rest.flatMap((words) => [words.id, ...(words.merged ?? [])])],
    };
    write(
      outbox.flatMap((words) => (gone.has(words.id) ? [] : words.id === first.id ? [joined] : [words])),
      readJournal(),
    );
    refresh();
  }
  return held.find((words) => words.id === first.id);
}

/**
 * Words whose transcript failed, as their sound: they take their place in line now, and fillRecording turns them
 * into words once speech is back (the journal gets the partial now, the words then).
 */
export function holdRecording(audio: Int16Array, info: HeldAudioInfo, sampleRate: number): HeldWords {
  const words: HeldWords = {
    id: randomUUID(),
    messageId: newMessageId(),
    commandId: newCommandId(),
    text: "",
    at: Date.now(),
    images: [],
    files: [],
    unheard: [],
    pictures: 0,
    recording: { ms: Math.round((audio.length / sampleRate) * 1000), info, tries: 0 },
    session: pageSession(),
    spoken: true,
  };
  // A copy of just this utterance: the view's buffer is the whole growing recording buffer.
  const sound = audio.slice();
  sounds.set(words.id, sound);
  void outboxStore("audio", "readwrite", (store) => store.put(sound, words.id)).catch((error: unknown) =>
    voiceLog("system", "outbox.audio-unsaved", { id: words.id, message: String(error) }),
  );
  const { images: _images, ...stored } = words;
  const journal = readJournal();
  write([...readOutbox(), stored], {
    heard: journaling()
      ? [
          ...journal.heard,
          {
            id: words.id,
            text: info.partial,
            said: words.at,
            messageId: words.messageId,
            device: device(),
            pending: true,
          },
        ]
      : journal.heard,
    delivered: journal.delivered,
  });
  refresh();
  void flushJournal();
  return words;
}

/** A held recording's sound: this page's copy, or IndexedDB's after a reload; null when it is gone. */
export async function recordingAudio(id: string): Promise<Int16Array | null> {
  const here = sounds.get(id);
  if (here !== undefined) return here;
  try {
    const saved = await outboxStore<unknown>("audio", "readonly", (store) => store.get(id));
    if (!(saved instanceof Int16Array)) return null;
    sounds.set(id, saved);
    return saved;
  } catch {
    return null;
  }
}

/** The recording became words (it keeps its place and ids); null: it had none of his, and it goes. */
export function fillRecording(id: string, text: string | null): void {
  if (text === null) return releaseWords(id, false);
  const journal = readJournal();
  const outbox = readOutbox();
  const words = outbox.find((entry) => entry.id === id);
  // Already words (a restored recording shown as text, then sent): nothing to fill twice.
  if (words === undefined || words.recording === null) return;
  write(
    outbox.map((entry) => (entry.id === id ? { ...entry, text, recording: null } : entry)),
    {
      heard: journaling()
        ? [
            ...journal.heard,
            { id, text, said: words.at, messageId: words.messageId, device: device() },
          ]
        : journal.heard,
      delivered: journal.delivered,
    },
  );
  sounds.delete(id);
  void dropStored("audio", id);
  refresh();
  void flushJournal();
}

let fillingRestored = false;
/** Restored recordings whose transcript had no words: they stay a recording, and this page doesn't try them again. */
const wordlessRestored = new Set<string>();

/** Restored recordings this page can still turn into words on show. */
export const restoredRecordingsToShow = (): ReadonlyArray<HeldWords> =>
  held.filter((words) => words.recording !== null && restoredHeld(words) && !wordlessRestored.has(words.id));

/**
 * Restored recordings (an earlier page held them as sound when speech-to-text failed) become their words on
 * show, so the chat never shows just "A recording" (17 Dec: two held during the NetBird outage stayed sound
 * until a tap on Send). They stay restored: still only Send or Drop sends them. `hear` transcribes one;
 * null or empty: no words of his, and it stays a recording. A failure stops here; the next try starts over.
 */
export async function transcribeRestored(
  hear: (audio: Int16Array, info: HeldAudioInfo) => Promise<string | null>,
): Promise<void> {
  if (fillingRestored) return;
  fillingRestored = true;
  try {
    await outboxReady;
    for (const words of restoredRecordingsToShow()) {
      const recording = words.recording;
      if (recording === null) continue;
      const audio = await recordingAudio(words.id);
      if (audio === null) {
        wordlessRestored.add(words.id);
        continue;
      }
      let text: string | null;
      try {
        text = await hear(audio, recording.info);
      } catch (error) {
        voiceLog("system", "transcript.restored-failed", {
          id: words.id,
          message: error instanceof Error ? error.message.slice(0, 200) : String(error),
        });
        break;
      }
      // A tap on Send (the call transcribes it) or Drop while this ran: that decides.
      const now = held.find((entry) => entry.id === words.id);
      if (now === undefined || now.recording === null || !restoredHeld(now)) continue;
      if (text === null || text.trim() === "") {
        wordlessRestored.add(words.id);
        voiceLog("system", "transcript.restored-wordless", { id: words.id, audioMs: recording.ms });
        continue;
      }
      voiceLog("user", "transcript.restored", {
        id: words.id,
        text,
        audioMs: recording.ms,
        heldMs: Date.now() - words.at,
      });
      fillRecording(words.id, text);
    }
  } finally {
    fillingRestored = false;
  }
}

/** One more transcript of the recording failed. */
export function recordingFailed(id: string): void {
  write(
    readOutbox().map((entry) =>
      entry.id === id && entry.recording !== null
        ? { ...entry, recording: { ...entry.recording, tries: entry.recording.tries + 1 } }
        : entry,
    ),
    readJournal(),
  );
  refresh();
}

/**
 * Restored words (left by an earlier page or another tab) become this page's own on a tap on Send: they go
 * now, in their place in line. They keep when they were said; adoptedAt times the bar's held notice.
 */
export function adoptWords(id: string): HeldWords | undefined {
  const outbox = readOutbox();
  const words = outbox.find((entry) => entry.id === id);
  if (words === undefined) return undefined;
  if (!ownHeld(words)) {
    write(
      outbox.map((entry) => (entry.id === id ? { ...entry, session: pageSession(), adoptedAt: Date.now() } : entry)),
      readJournal(),
    );
    voiceLog("user", "outbox.sent-restored", {
      id,
      text: words.text,
      recording: words.recording !== null,
      heldMs: Date.now() - words.at,
    });
    refresh();
  }
  return held.find((entry) => entry.id === id);
}

/** A tap on Drop: the words (and their pictures or recording) leave the outbox unsent. */
export function dropWords(id: string): void {
  const words = readOutbox().find((entry) => entry.id === id);
  if (words === undefined) return;
  voiceLog("user", "outbox.dropped", {
    id,
    text: words.text,
    recording: words.recording !== null,
    heldMs: Date.now() - words.at,
  });
  if (words.pictures > 0) void dropStored("pictures", id);
  releaseWords(id, false);
}

/** Resolves once the pictures of words a reload left are back (or gave up), so they go with their words. */
export let outboxReady: Promise<void> = Promise.resolve();

if (typeof window !== "undefined") {
  // Words an older page kept in sessionStorage (before 1 Dec) move over once.
  try {
    const old = parseOutbox(sessionStorage.getItem(KEY));
    if (old.length > 0) {
      const now = readOutbox();
      const ids = new Set(now.map((words) => words.id));
      write([...now, ...old.filter((words) => !ids.has(words.id))], readJournal());
    }
    sessionStorage.removeItem(KEY);
  } catch {
    // No sessionStorage: nothing to move.
  }
  refresh();
  // Everything here now was left by an earlier page: it waits for Send or Drop, never goes on its own.
  if (held.length > 0) {
    voiceLog("system", "outbox.restored", {
      held: held.length,
      waiting: held.filter(restoredHeld).length,
      oldestMs: Date.now() - Math.min(...held.map((words) => words.at)),
    });
  }
  outboxReady = Promise.race([
    restorePictures(),
    new Promise<void>((resolve) => window.setTimeout(resolve, PICTURES_WAIT_MS)),
  ]);
  // Another tab of this page (or chatOutbox) held or sent words.
  window.addEventListener("storage", (event) => {
    if (event.key === KEY || event.key === null) refresh();
  });
  window.addEventListener("lalala:outbox-hold", refresh);
  void flushJournal();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useHeldCount(): number {
  return useSyncExternalStore(subscribe, () => held.length);
}

export function useHeldWords(): ReadonlyArray<HeldWords> {
  return useSyncExternalStore(subscribe, heldWords);
}
