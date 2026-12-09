// The composer's unsent draft: words, pictures and files that survive a reload, a tab switch
// (Chat unmounts for Canvas and Agents), a call starting or ending, and a crashed or killed tab.
// Only a successful send clears it.
//
// - Words: kept in memory on every input (one string reference, nothing else on the key path) and
//   written to localStorage at most every SAVE_MS, plus at once on pagehide / hidden / unmount.
//   localStorage, not sessionStorage: iOS Safari drops sessionStorage when it kills a tab.
// - Pictures and files: kept in a module store (so uploads keep running while Chat is unmounted)
//   and in IndexedDB as raw bytes (ArrayBuffer, not Blob: older WebKit fails to read stored Blobs
//   back). A file restored after a reload is uploaded again, as T3 sweeps stale pending uploads.

import { randomUUID } from "~/lib/ids";
import type { VoiceFileRef } from "../VoiceInput";
import { releaseUnsentImageUrl, retainLocalImageUrl } from "./imageCache";

export type DraftItem =
  | {
      readonly id: string;
      readonly kind: "image";
      /** What is sent: the dropped picture made small, once `preparing` is over. */
      readonly file: File;
      readonly url: string;
      /** The picture as dropped: the tile draws it at once, before it is made small. */
      readonly source: File;
      readonly preparing: boolean;
    }
  | {
      readonly id: string;
      readonly kind: "file";
      readonly name: string;
      readonly progress: number;
      readonly ref: VoiceFileRef | null;
      readonly error: string | null;
    };

export const DRAFT_TEXT_KEY = "lalala:v3:draft:text";
export const DRAFT_DB = "lalala-v3-draft";
const STORE = "items";
const SAVE_MS = 250;

type Stored = {
  readonly id: string;
  readonly order: number;
  readonly kind: "image" | "file";
  readonly name: string;
  readonly type: string;
  readonly lastModified: number;
  readonly bytes: ArrayBuffer;
};

// ── words ──────────────────────────────────────────────────────────────────────────────────────

const storage = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

let text: string | null = null;
let savedText: string | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

/** The draft's words: what was typed last, here or before a reload. */
export function draftText(): string {
  if (text === null) {
    try {
      text = storage()?.getItem(DRAFT_TEXT_KEY) ?? "";
    } catch {
      text = "";
    }
    savedText = text;
  }
  return text;
}

/** Writes the words now if they changed (on pagehide, hidden, unmount, and from the timer). */
export function flushDraftText() {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (text === null || text === savedText) return;
  const store = storage();
  if (!store) return;
  try {
    if (text === "") store.removeItem(DRAFT_TEXT_KEY);
    else store.setItem(DRAFT_TEXT_KEY, text);
    savedText = text;
  } catch {
    // Full or blocked storage: the words stay in memory for tab switches.
  }
}

/** Called on every input: keeps the words and arms one trailing save (no work per key beyond that). */
export function noteDraftText(value: string) {
  text = value;
  if (saveTimer === null) saveTimer = setTimeout(flushDraftText, SAVE_MS);
}

// ── pictures and files ─────────────────────────────────────────────────────────────────────────

let items: ReadonlyArray<DraftItem> = [];
const listeners = new Set<() => void>();
const aborts = new Map<string, () => void>();
const bytesById = new Map<string, File>();
let order = 0;
/** Bumped by a send, so a restore or save still in flight never brings sent things back. */
let generation = 0;

const emit = () => {
  for (const listener of listeners) listener();
};
const setItems = (next: ReadonlyArray<DraftItem>) => {
  items = next;
  emit();
};

export const draftItems = () => items;
export function subscribeDraft(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const open = indexedDB.open(DRAFT_DB, 1);
      open.onupgradeneeded = () => {
        if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE, { keyPath: "id" });
      };
      open.onsuccess = () => {
        const opened = open.result;
        opened.onversionchange = () => opened.close();
        resolve(opened);
      };
      open.onerror = () => resolve(null);
      open.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function request<T>(make: (store: IDBObjectStore) => IDBRequest<T>, mode: IDBTransactionMode): Promise<T | null> {
  return db().then(
    (opened) =>
      new Promise<T | null>((resolve) => {
        if (!opened) return resolve(null);
        try {
          const tx = opened.transaction(STORE, mode);
          const req = make(tx.objectStore(STORE));
          tx.oncomplete = () => resolve(req.result);
          tx.onerror = () => resolve(null);
          tx.onabort = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
}

// Every write runs in order, so a remove never lands before the save it undoes.
let queue: Promise<unknown> = Promise.resolve();
const enqueue = (op: () => Promise<unknown>) => {
  queue = queue.then(op, op);
  return queue;
};

function persist(id: string, kind: "image" | "file", file: File) {
  bytesById.set(id, file);
  const at = (order += 1);
  const gen = generation;
  void enqueue(async () => {
    if (gen !== generation || !bytesById.has(id)) return;
    const bytes = await file.arrayBuffer().catch(() => null);
    if (!bytes || gen !== generation || !bytesById.has(id)) return;
    const record: Stored = {
      id,
      order: at,
      kind,
      name: file.name,
      type: file.type,
      lastModified: file.lastModified,
      bytes,
    };
    await request((store) => store.put(record), "readwrite");
  });
}

function forget(id: string) {
  bytesById.delete(id);
  void enqueue(() => request((store) => store.delete(id), "readwrite"));
}

const updateFile = (id: string, change: (item: DraftItem & { kind: "file" }) => DraftItem) =>
  setItems(items.map((item) => (item.id === id && item.kind === "file" ? change(item) : item)));

/** Uploads one file to T3 for the draft; keeps running while Chat is unmounted. */
function upload(id: string, file: File, onError: (message: string) => void) {
  let step = -1;
  let cancelled = false;
  aborts.set(id, () => {
    cancelled = true;
  });
  void import("../../state/voiceUpload").then(({ uploadVoiceFile }) => {
    if (cancelled) return;
    const handle = uploadVoiceFile("standalone", file, (fraction) => {
      const next = Math.floor(fraction * 20);
      if (next === step) return;
      step = next;
      updateFile(id, (item) => ({ ...item, progress: next / 20 }));
    });
    aborts.set(id, handle.abort);
    handle.done.then(
      (ref) => {
        aborts.delete(id);
        updateFile(id, (item) => ({ ...item, ref, progress: 1 }));
      },
      (cause: unknown) => {
        if (!aborts.delete(id)) return;
        const reason = cause instanceof Error && cause.message ? cause.message : "upload failed";
        onError(`${file.name || "file"} didn't upload (${reason})`);
        updateFile(id, (item) => ({ ...item, error: reason }));
      },
    );
  });
}

let reportProblem: (message: string) => void = () => {};
/** The mounted composer shows upload problems; none while Chat is away. */
export function setDraftProblemSink(sink: ((message: string) => void) | null) {
  reportProblem = sink ?? (() => {});
}

// One picture made small at a time: a few big screenshots dropped together don't all decode at once.
let preparing: Promise<unknown> = Promise.resolve();

/**
 * Adds a picture. With `prepare`, its tile shows the picture as dropped at once (Tim, 9 Dec: a
 * dropped screenshot took up to 2 s to show while it was decoded, resized and re-encoded first),
 * and the made-small file replaces it when ready; the send waits for that. Resolves false when
 * `prepare` fails (the picture is gone again), true otherwise.
 */
export function addDraftImage(source: File, prepare?: (file: File) => Promise<File | null>): Promise<boolean> {
  const id = randomUUID();
  const url = retainLocalImageUrl(source);
  setItems([...items, { id, kind: "image", file: source, url, source, preparing: prepare !== undefined }]);
  if (!prepare) {
    persist(id, "image", source);
    return Promise.resolve(true);
  }
  const gen = generation;
  const done = preparing.then(() => {
    const here = () => gen === generation && items.some((item) => item.id === id);
    if (!here()) return true;
    return prepare(source)
      .catch(() => null)
      .then((file) => {
        if (!here()) return true;
        if (file === null) {
          removeDraftItem(id);
          return false;
        }
        const ready = file === source ? url : retainLocalImageUrl(file);
        setItems(
          items.map((item) =>
            item.id === id && item.kind === "image" ? { ...item, file, url: ready, preparing: false } : item,
          ),
        );
        if (ready !== url) releaseUnsentImageUrl(source, url);
        persist(id, "image", file);
        return true;
      });
  });
  preparing = done;
  return done;
}

export function addDraftFile(file: File) {
  const id = randomUUID();
  setItems([...items, { id, kind: "file", name: file.name || "file", progress: 0, ref: null, error: null }]);
  persist(id, "file", file);
  upload(id, file, (message) => reportProblem(message));
}

export function removeDraftItem(id: string) {
  const item = items.find((other) => other.id === id);
  if (!item) return;
  // A picture still being made small: its url is the dropped one's (the made-small one never comes).
  if (item.kind === "image") releaseUnsentImageUrl(item.file, item.url);
  aborts.get(id)?.();
  aborts.delete(id);
  forget(id);
  setItems(items.filter((other) => other.id !== id));
}

/** After a successful send: the words, pictures and files are gone here and on disk. */
export function clearDraft() {
  generation += 1;
  text = "";
  flushDraftText();
  for (const abort of aborts.values()) abort();
  aborts.clear();
  bytesById.clear();
  if (items.length > 0) setItems([]);
  void enqueue(() => request((store) => store.clear(), "readwrite"));
}

let restoring: Promise<void> | null = null;
/** Brings back pictures and files from before a reload or crash (once per page). */
export function restoreDraftItems(): Promise<void> {
  if (restoring) return restoring;
  const gen = generation;
  restoring = request((store) => store.getAll() as IDBRequest<Stored[]>, "readonly").then((records) => {
    if (!records || records.length === 0 || gen !== generation) return;
    const sorted = [...records].sort((a, b) => a.order - b.order);
    const back: DraftItem[] = [];
    const reupload: Array<[string, File]> = [];
    for (const record of sorted) {
      if (items.some((item) => item.id === record.id)) continue;
      const file = new File([record.bytes], record.name, {
        type: record.type,
        lastModified: record.lastModified,
      });
      bytesById.set(record.id, file);
      order = Math.max(order, record.order);
      if (record.kind === "image") {
        back.push({ id: record.id, kind: "image", file, url: retainLocalImageUrl(file), source: file, preparing: false });
      } else {
        back.push({ id: record.id, kind: "file", name: file.name || "file", progress: 0, ref: null, error: null });
        reupload.push([record.id, file]);
      }
    }
    if (back.length === 0) return;
    setItems([...back, ...items]);
    for (const [id, file] of reupload) upload(id, file, (message) => reportProblem(message));
  });
  return restoring;
}

// The words are written when the page goes away (iOS fires pagehide, not beforeunload).
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushDraftText);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushDraftText();
  });
}
