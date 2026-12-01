import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { stateDir } from "./stateDir.mjs";

/**
 * Every transcript, the moment speech-to-text returns it, so no words are lost to a dead link or a closed tab (1 Dec:
 * the phone's login ran out, and the words sat only in that tab). One JSON line per event in transcripts.jsonl, beside
 * the session log:
 *   {kind: "stt", text}: this computer's speech service returned it (/__lalala/local/stt);
 *   {kind: "heard", id, text, said}: a page holds the words for the brain (its outbox, voiceOutbox.ts); with
 *     `pending`, only the partial: the recording waits on the device to be transcribed, its words follow;
 *   {kind: "delivered", id}: the brain's thread took them.
 * `npm run transcripts` (or GET /__lalala/transcripts) lists the heard words never delivered.
 */
export const transcriptsFile = () =>
  NodePath.join(process.env.LALALA_LOG_DIR?.trim() || NodePath.join(stateDir(), "logs"), "transcripts.jsonl");

const MAX_TEXT = 20_000;
const text = (value) => (typeof value === "string" ? value.slice(0, MAX_TEXT) : null);
const id = (value) => (typeof value === "string" && value.length > 0 && value.length <= 100 ? value : null);

function append(entries) {
  if (entries.length === 0) return 0;
  const file = transcriptsFile();
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  const at = new Date().toISOString();
  NodeFS.appendFileSync(file, entries.map((entry) => JSON.stringify({ at, ...entry })).join("\n") + "\n");
  return entries.length;
}

/** What the computer's speech service just returned (empty text is not words). */
export function journalStt(heard, port) {
  const words = text(heard)?.trim();
  if (!words) return;
  try {
    append([{ kind: "stt", port, text: words }]);
  } catch {
    // The journal never breaks speech.
  }
}

/** A page's batch: `{heard: [{id, text, said, messageId?, device?}], delivered: [id]}`. Returns how many it wrote. */
export function journalPage(body, port) {
  const heard = Array.isArray(body?.heard) ? body.heard.slice(0, 200) : [];
  const delivered = Array.isArray(body?.delivered) ? body.delivered.slice(0, 200) : [];
  return append([
    ...heard.flatMap((entry) => {
      const entryId = id(entry?.id);
      const words = text(entry?.text);
      if (entryId === null || words === null) return [];
      return [
        {
          kind: "heard",
          port,
          id: entryId,
          text: words,
          said: typeof entry.said === "number" ? new Date(entry.said).toISOString() : null,
          messageId: id(entry.messageId),
          device: typeof entry.device === "string" ? entry.device.slice(0, 40) : null,
          // Only the partial: the sound waits on the device until speech is back.
          ...(entry.pending === true ? { pending: true } : {}),
        },
      ];
    }),
    ...delivered.flatMap((entryId) => (id(entryId) === null ? [] : [{ kind: "delivered", port, id: entryId }])),
  ]);
}

function readAll(file = transcriptsFile()) {
  let raw = "";
  try {
    raw = NodeFS.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  return raw.split("\n").flatMap((line) => {
    if (line.trim() === "") return [];
    try {
      const entry = JSON.parse(line);
      return typeof entry === "object" && entry !== null ? [entry] : [];
    } catch {
      return [];
    }
  });
}

/**
 * The journal since `sinceMs` (epoch ms): `open` is every word a page held that its thread never took, oldest first
 * (each page says so the moment it does, so a word still open is either on its way or lost); `stt` is what the computer's
 * speech service heard.
 */
export function readTranscripts(sinceMs = 0, file = transcriptsFile()) {
  const entries = readAll(file).filter((entry) => Date.parse(entry.at) >= sinceMs);
  const delivered = new Set(entries.filter((entry) => entry.kind === "delivered").map((entry) => entry.id));
  // The latest of each: a held recording's words replace its partial.
  const latest = new Map();
  for (const entry of entries) {
    if (entry.kind === "heard" && !delivered.has(entry.id)) latest.set(entry.id, entry);
  }
  const open = [...latest.values()];
  return { open, stt: entries.filter((entry) => entry.kind === "stt") };
}
